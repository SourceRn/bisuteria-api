import crypto from "node:crypto";
import { registrarMovimiento, generarPedidoPushSiAplica } from "../controllers/movimientosController.js";
import { cotizar } from "./preciosService.js";
import { moverSaldo } from "./monederoService.js";
import { ApiError } from "../middleware/errorHandler.js";

export const formatearFolio = (n) => `OR-${String(n).padStart(3, "0")}`;

const PREFIJOS_PAGO = { tarjeta: "TRJ", paypal: "PPL", transferencia: "TRF", monedero: "MON" };

async function registrarPaso(client, orden_id, paso, descripcion, usuario_id) {
  const { rows } = await client.query(
    `insert into procesos_internos (orden_id, paso, descripcion, usuario_id)
     values ($1, $2, $3, $4)
     returning paso, descripcion, estado, fecha`,
    [orden_id, paso, descripcion || null, usuario_id || null]
  );
  return rows[0];
}

// Crea la orden en "pendiente". No toca inventario ni cobra.
// Precios, descuentos e IVA salen de la base de datos (cotizar), nunca del navegador.
export async function crearOrden(
  client,
  { cliente_id, usuario_id, origen, items, metodo_pago, direccion_envio, clave_idempotencia },
  pasos = []
) {
  const clienteRes = await client.query("select id from clientes where id = $1", [cliente_id]);
  if (clienteRes.rows.length === 0) throw new ApiError(404, "El cliente indicado no existe");

  const cot = await cotizar(client, items);

  const ordenRes = await client.query(
    `insert into ordenes
       (cliente_id, usuario_id, origen, estado, subtotal, descuento, impuestos, impuestos_detalle,
        total, metodo_pago, direccion_envio, clave_idempotencia)
     values ($1, $2, $3, 'pendiente', $4, $5, $6, $7, $8, $9, $10, $11)
     returning *`,
    [
      cliente_id,
      usuario_id || null,
      origen,
      cot.subtotal,
      cot.descuento,
      cot.total_impuestos,
      JSON.stringify(cot.impuestos),
      cot.total,
      metodo_pago || null,
      direccion_envio ? JSON.stringify(direccion_envio) : null,
      clave_idempotencia || null,
    ]
  );
  const orden = ordenRes.rows[0];

  for (const l of cot.lineas) {
    await client.query(
      `insert into orden_items (orden_id, producto_id, cantidad, precio_unitario, descuento, promocion_nombre, subtotal)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [orden.id, l.producto_id, l.cantidad, l.precio_unitario, l.descuento, l.promocion?.nombre || null, l.subtotal]
    );
  }

  pasos.push(
    await registrarPaso(client, orden.id, "Creando orden", `Orden con ${cot.lineas.length} producto(s), total $${cot.total}`, usuario_id)
  );

  return { ...orden, total: Number(orden.total), folio_texto: formatearFolio(orden.folio) };
}

// Registra el pago de la orden. Con monedero, descuenta el saldo (falla si no alcanza).
// tarjeta / paypal / transferencia son simulados: se aprueban y guardan una referencia.
async function registrarPago(client, orden, usuario_id) {
  const folio = formatearFolio(orden.folio);
  const monto = Number(orden.total);
  let saldo = null;

  if (orden.metodo_pago === "monedero" && monto > 0) {
    const r = await moverSaldo(client, orden.cliente_id, {
      tipo: "pago",
      monto: -monto,
      descripcion: `Pago de la orden ${folio}`,
      orden_id: orden.id,
      usuario_id,
    });
    saldo = r.saldo;
  }

  const referencia = `${PREFIJOS_PAGO[orden.metodo_pago]}-${folio.slice(3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  const { rows } = await client.query(
    `insert into pagos (orden_id, metodo, monto, estado, referencia)
     values ($1, $2, $3, 'aprobado', $4)
     returning metodo, monto::float as monto, estado, referencia, fecha`,
    [orden.id, orden.metodo_pago, monto, referencia]
  );

  return { pago: rows[0], saldo };
}

// Procesa una orden pendiente: valida stock, cobra, descuenta inventario (con regla PUSH),
// guarda el historial en el CRM y la marca como procesada. Todo dentro de la transaccion
// que abre quien la llama: si algo falla, no queda nada a medias.
export async function procesarOrden(client, { orden_id, usuario_id }, pasos = []) {
  const ordenRes = await client.query("select * from ordenes where id = $1 for update", [orden_id]);
  if (ordenRes.rows.length === 0) throw new ApiError(404, "Orden no encontrada");
  const orden = ordenRes.rows[0];
  if (orden.estado !== "pendiente") throw new ApiError(400, `La orden ya esta ${orden.estado}`);

  const itemsRes = await client.query(
    `select oi.producto_id, oi.cantidad, p.nombre
     from orden_items oi
     join productos p on p.id = oi.producto_id
     where oi.orden_id = $1
     order by oi.producto_id`,
    [orden_id]
  );
  const items = itemsRes.rows;
  const folio = formatearFolio(orden.folio);

  // 1. Validar stock (bloquea las filas de producto hasta el final de la transaccion)
  const stockRes = await client.query(
    `select id, stock_actual from productos where id = any($1::uuid[]) order by id for update`,
    [items.map((i) => i.producto_id)]
  );
  const stockPorId = new Map(stockRes.rows.map((p) => [p.id, p.stock_actual]));

  const problemas = items
    .filter((i) => i.cantidad > stockPorId.get(i.producto_id))
    .map((i) => `"${i.nombre}" (disponibles ${stockPorId.get(i.producto_id)}, solicitados ${i.cantidad})`);
  if (problemas.length > 0) {
    throw new ApiError(400, `Stock insuficiente en: ${problemas.join("; ")}`);
  }
  pasos.push(await registrarPaso(client, orden_id, "Validando stock", "Existencias suficientes para todos los productos", usuario_id));

  // 2. Cobro (solo si la orden trae metodo de pago)
  let pago = null;
  let saldoMonedero = null;
  if (orden.metodo_pago) {
    const r = await registrarPago(client, orden, usuario_id);
    pago = r.pago;
    saldoMonedero = r.saldo;
    pasos.push(
      await registrarPaso(client, orden_id, "Registrando pago", `Pago aprobado con ${orden.metodo_pago} (ref. ${pago.referencia})`, usuario_id)
    );
  }

  // 3. Inventario: una salida por producto; si deja un PUSH en su minimo, se genera la reposicion
  const reposiciones = [];
  for (const item of items) {
    const { producto, stockNuevo } = await registrarMovimiento(client, {
      producto_id: item.producto_id,
      usuario_id,
      tipo: "salida",
      cantidad: item.cantidad,
      motivo: "venta",
    });
    const pedido = await generarPedidoPushSiAplica(client, producto, stockNuevo);
    if (pedido) reposiciones.push({ ...pedido, producto_nombre: item.nombre });
  }
  pasos.push(
    await registrarPaso(
      client,
      orden_id,
      "Actualizando inventario y registrando movimientos",
      `Salidas registradas para ${items.length} producto(s)` +
        (reposiciones.length > 0 ? `; reposicion automatica PUSH para ${reposiciones.length}` : ""),
      usuario_id
    )
  );

  // 4. Historial en el CRM
  const descripcion =
    `${items.map((i) => `${i.cantidad}x ${i.nombre}`).join(", ")} — Total: $${Number(orden.total)} (${folio})` +
    (orden.metodo_pago ? ` · Pago: ${orden.metodo_pago}` : "");
  await client.query(
    `insert into interacciones (cliente_id, usuario_id, tipo, descripcion)
     values ($1, $2, 'Pedido', $3)`,
    [orden.cliente_id, usuario_id || null, descripcion]
  );
  pasos.push(await registrarPaso(client, orden_id, "Guardando historial", "Interaccion registrada en el historial del cliente (CRM)", usuario_id));

  // 5. Cierre
  const finalRes = await client.query("update ordenes set estado = 'procesada' where id = $1 returning *", [orden_id]);
  pasos.push(await registrarPaso(client, orden_id, "Finalizando operación", `Orden ${folio} procesada`, usuario_id));

  return {
    orden: { ...finalRes.rows[0], total: Number(finalRes.rows[0].total), folio_texto: folio },
    pasos,
    reposiciones_generadas: reposiciones,
    pago,
    saldo_monedero: saldoMonedero,
  };
}

// Crea y procesa en un solo paso (lo usan el asistente del ERP y el checkout del storefront)
export async function crearYProcesarOrden(client, datos) {
  const pasos = [];
  const orden = await crearOrden(client, datos, pasos);
  return procesarOrden(client, { orden_id: orden.id, usuario_id: datos.usuario_id }, pasos);
}

// procesada -> en_envio -> entregada
export async function avanzarEnvio(client, orden, estado, usuario_id) {
  const folio = formatearFolio(orden.folio);
  const { rows } = await client.query("update ordenes set estado = $1 where id = $2 returning *", [estado, orden.id]);

  const paso =
    estado === "en_envio"
      ? await registrarPaso(client, orden.id, "Orden en envío", `Orden ${folio} enviada al cliente`, usuario_id)
      : await registrarPaso(client, orden.id, "Orden entregada", `Orden ${folio} entregada al cliente`, usuario_id);

  return { orden: { ...rows[0], total: Number(rows[0].total), folio_texto: folio }, pasos: [paso] };
}

// Cancela una orden. Si ya estaba cobrada (procesada o en envio): devuelve las existencias
// con entradas de "ajuste", cancela las reposiciones PUSH que dejaron de hacer falta y reembolsa el pago.
export async function cancelarOrden(client, orden, usuario_id) {
  if (orden.estado === "cancelada") throw new ApiError(400, "La orden ya esta cancelada");
  if (orden.estado === "entregada") throw new ApiError(400, "No se puede cancelar una orden ya entregada");

  const pasos = [];
  const folio = formatearFolio(orden.folio);
  let reposicionesCanceladas = [];
  let reposicionesEnProceso = [];
  let reembolso = null;

  if (orden.estado === "procesada" || orden.estado === "en_envio") {
    const itemsRes = await client.query(
      "select producto_id, cantidad from orden_items where orden_id = $1 order by producto_id",
      [orden.id]
    );
    for (const item of itemsRes.rows) {
      await registrarMovimiento(client, {
        producto_id: item.producto_id,
        usuario_id,
        tipo: "entrada",
        cantidad: item.cantidad,
        motivo: "ajuste",
      });
    }
    pasos.push(await registrarPaso(client, orden.id, "Restituyendo inventario", "Entradas por ajuste para devolver las existencias", usuario_id));

    const productoIds = itemsRes.rows.map((i) => i.producto_id);

    // Con el stock restituido, las reposiciones automaticas pendientes que quedaron por encima del minimo sobran
    const canceladas = await client.query(
      `update pedidos_scm p
       set estado = 'cancelada',
           notas = coalesce(p.notas || ' | ', '') || $2
       from productos pr
       where pr.id = p.producto_id
         and p.producto_id = any($1::uuid[])
         and p.usuario_id is null
         and p.tipo = 'reposicion'
         and p.estado = 'pendiente'
         and pr.stock_actual > pr.stock_minimo
       returning p.id, p.cantidad, pr.nombre as producto_nombre`,
      [productoIds, `Cancelado automaticamente: la orden ${folio} se cancelo y el stock se restituyo`]
    );
    reposicionesCanceladas = canceladas.rows;

    const enProceso = await client.query(
      `select p.id, p.cantidad, pr.nombre as producto_nombre
       from pedidos_scm p
       join productos pr on pr.id = p.producto_id
       where p.producto_id = any($1::uuid[])
         and p.usuario_id is null
         and p.tipo = 'reposicion'
         and p.estado = 'en_proceso'
         and pr.stock_actual > pr.stock_minimo`,
      [productoIds]
    );
    reposicionesEnProceso = enProceso.rows;

    if (reposicionesCanceladas.length > 0) {
      pasos.push(
        await registrarPaso(
          client,
          orden.id,
          "Cancelando reposición automática",
          `Reposición PUSH ya innecesaria para: ${reposicionesCanceladas.map((r) => r.producto_nombre).join(", ")}`,
          usuario_id
        )
      );
    }

    // Reembolso del pago
    const pagoRes = await client.query(
      "select id, metodo, monto from pagos where orden_id = $1 and estado = 'aprobado' for update",
      [orden.id]
    );
    if (pagoRes.rows.length > 0) {
      const pago = pagoRes.rows[0];
      const monto = Number(pago.monto);
      let saldo = null;

      if (pago.metodo === "monedero" && monto > 0) {
        const r = await moverSaldo(client, orden.cliente_id, {
          tipo: "reembolso",
          monto,
          descripcion: `Reembolso de la orden ${folio}`,
          orden_id: orden.id,
          usuario_id,
        });
        saldo = r.saldo;
      }

      await client.query("update pagos set estado = 'reembolsado' where id = $1", [pago.id]);
      reembolso = { metodo: pago.metodo, monto, saldo_monedero: saldo };
      pasos.push(await registrarPaso(client, orden.id, "Reembolsando pago", `Pago de $${monto} reembolsado (${pago.metodo})`, usuario_id));
    }

    await client.query(
      `insert into interacciones (cliente_id, usuario_id, tipo, descripcion)
       values ($1, $2, 'Otro', $3)`,
      [orden.cliente_id, usuario_id || null, `Orden ${folio} cancelada`]
    );
  }

  const { rows } = await client.query("update ordenes set estado = 'cancelada' where id = $1 returning *", [orden.id]);
  pasos.push(await registrarPaso(client, orden.id, "Orden cancelada", `Orden ${folio} cancelada`, usuario_id));

  return {
    orden: { ...rows[0], total: Number(rows[0].total), folio_texto: folio },
    pasos,
    reposiciones_canceladas: reposicionesCanceladas,
    reposiciones_en_proceso: reposicionesEnProceso,
    reembolso,
  };
}