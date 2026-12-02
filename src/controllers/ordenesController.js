import { pool } from "../config/db.js";
import { enTransaccion } from "../utils/transaccion.js";
import { cotizar, normalizarItems } from "../services/preciosService.js";
import {
  crearOrden,
  procesarOrden,
  crearYProcesarOrden,
  cancelarOrden,
  avanzarEnvio,
} from "../services/ordenesService.js";
import {
  crearOrdenSchema,
  cotizarSchema,
  ordenPublicaSchema,
  procesarOrdenSchema,
  actualizarEstadoOrdenSchema,
} from "../validators/ordenSchema.js";
import { ApiError, asyncHandler } from "../middleware/errorHandler.js";

// lpad con greatest() para que el folio nunca se trunque pasando de 999 ordenes
const FOLIO_SQL = "('OR-' || lpad(o.folio::text, greatest(3, length(o.folio::text)), '0'))";

const SELECT_ORDENES = `
  select o.id, o.folio, ${FOLIO_SQL} as folio_texto,
         o.estado, o.origen, o.metodo_pago,
         o.subtotal::float as subtotal, o.descuento::float as descuento,
         o.impuestos::float as impuestos, o.impuestos_detalle,
         o.total::float as total, o.fecha, o.direccion_envio,
         c.id as cliente_id, c.nombre as cliente_nombre, c.correo as cliente_correo,
         c.telefono as cliente_telefono, c.empresa as cliente_empresa,
         u.nombre as usuario_nombre,
         (select coalesce(sum(cantidad), 0)::int from orden_items where orden_id = o.id) as unidades
  from ordenes o
  join clientes c on c.id = o.cliente_id
  left join usuarios u on u.id = o.usuario_id`;

// POST /ordenes/cotizar — PUBLICA, sin efectos: devuelve cuanto costaria el carrito
export const cotizarOrden = asyncHandler(async (req, res) => {
  const { items } = cotizarSchema.parse(req.body);
  res.json(await cotizar(pool, items));
});

// POST /ordenes — crea la orden en "pendiente", sin tocar inventario
export const crearOrdenPendiente = asyncHandler(async (req, res) => {
  if (datos.metodo_pago === "monedero") {
    throw new ApiError(400, "El pago con monedero solo puede hacerlo el propio cliente desde la tienda");
  }
  const datos = crearOrdenSchema.parse(req.body);
  const orden = await enTransaccion((client) =>
    crearOrden(client, { ...datos, usuario_id: req.usuario.id, origen: "erp" })
  );
  res.status(201).json(orden);
});

// POST /ordenes/procesar — procesa una pendiente (orden_id) o crea y procesa (cliente_id + items)
export const procesarOrdenEndpoint = asyncHandler(async (req, res) => {
  if (datos.metodo_pago === "monedero") {
    throw new ApiError(400, "El pago con monedero solo puede hacerlo el propio cliente desde la tienda");
  }
  const datos = procesarOrdenSchema.parse(req.body);

  const resultado = await enTransaccion((client) =>
    datos.orden_id
      ? procesarOrden(client, { orden_id: datos.orden_id, usuario_id: req.usuario.id })
      : crearYProcesarOrden(client, {
          cliente_id: datos.cliente_id,
          items: datos.items,
          metodo_pago: datos.metodo_pago,
          direccion_envio: datos.direccion_envio,
          usuario_id: req.usuario.id,
          origen: "erp",
        })
  );

  res.status(201).json(resultado);
});

async function cargarResumenPublico(id) {
  const [ordenRes, pagoRes] = await Promise.all([
    pool.query(
      `select o.id, ${FOLIO_SQL} as folio_texto, o.estado, o.fecha, o.metodo_pago,
              o.subtotal::float as subtotal, o.descuento::float as descuento,
              o.impuestos::float as impuestos, o.impuestos_detalle, o.total::float as total
       from ordenes o
       where o.id = $1`,
      [id]
    ),
    pool.query("select metodo, monto::float as monto, estado, referencia, fecha from pagos where orden_id = $1", [id]),
  ]);
  return { orden: ordenRes.rows[0], pago: pagoRes.rows[0] || null };
}

// POST /ordenes/procesar-publica — PUBLICA: la venta del checkout del storefront.
// Con sesion, el cliente sale del token (nunca de un id que mande el navegador): pagar con
// monedero exige sesion, porque gasta saldo de una cuenta.
export const procesarOrdenPublica = asyncHandler(async (req, res) => {
  const datos = ordenPublicaSchema.parse(req.body);

  const cliente_id = req.cliente?.id || datos.cliente_id;
  if (!cliente_id) throw new ApiError(400, "Falta cliente_id");

  if (datos.metodo_pago === "monedero" && !req.cliente) {
    throw new ApiError(401, "Para pagar con monedero debes iniciar sesión");
  }

  // Idempotencia: si el mismo intento de compra llega dos veces (doble clic, reintento), se
  // devuelve la orden ya creada en lugar de cobrar dos veces.
    if (datos.clave_idempotencia) {
      const previa = await pool.query(
        "select id, cliente_id, metodo_pago from ordenes where clave_idempotencia = $1",
        [datos.clave_idempotencia]
      );

      if (previa.rows.length > 0) {
        const anterior = previa.rows[0];
        if (anterior.cliente_id !== cliente_id) throw new ApiError(409, "La clave de idempotencia ya fue utilizada");

        // Solo es un reintento si la solicitud es la misma que la original
        const itemsPrevios = await pool.query(
          "select producto_id, cantidad from orden_items where orden_id = $1",
          [anterior.id]
        );
        const previos = new Map(itemsPrevios.rows.map((r) => [r.producto_id, r.cantidad]));
        const pedidos = normalizarItems(datos.items);

        const mismosItems =
          pedidos.length === previos.size && pedidos.every((p) => previos.get(p.producto_id) === p.cantidad);
        const mismoPago = (anterior.metodo_pago ?? null) === (datos.metodo_pago ?? null);

        if (!mismosItems || !mismoPago) {
          throw new ApiError(409, "Esa clave ya se usó en una compra distinta. Genera una clave nueva para cada compra.");
        }

        return res.status(200).json({ ...(await cargarResumenPublico(anterior.id)), repetida: true });
      }
    }

  const resultado = await enTransaccion((client) =>
    crearYProcesarOrden(client, {
      cliente_id,
      items: datos.items,
      metodo_pago: datos.metodo_pago,
      direccion_envio: datos.direccion_envio,
      clave_idempotencia: datos.clave_idempotencia,
      usuario_id: null,
      origen: "storefront",
    })
  );

  const resumen = await cargarResumenPublico(resultado.orden.id);
  res.status(201).json({ ...resumen, pasos: resultado.pasos, saldo_monedero: resultado.saldo_monedero });
});

// GET /ordenes?estado=&cliente_id=&buscar=&desde=&hasta=
export const listarOrdenes = asyncHandler(async (req, res) => {
  const { estado, cliente_id, buscar, desde, hasta } = req.query;

  const condiciones = [];
  const valores = [];

  if (estado) {
    valores.push(estado);
    condiciones.push(`o.estado = $${valores.length}`);
  }
  if (cliente_id) {
    valores.push(cliente_id);
    condiciones.push(`o.cliente_id = $${valores.length}`);
  }
  if (desde) {
    valores.push(desde);
    condiciones.push(`o.fecha >= $${valores.length}`);
  }
  if (hasta) {
    valores.push(hasta);
    condiciones.push(`o.fecha <= $${valores.length}`);
  }
  if (buscar) {
    valores.push(`%${buscar}%`);
    condiciones.push(`(c.nombre ilike $${valores.length} or ${FOLIO_SQL} ilike $${valores.length})`);
  }

  const whereClause = condiciones.length ? `where ${condiciones.join(" and ")}` : "";

  const { rows } = await pool.query(
    `${SELECT_ORDENES} ${whereClause} order by o.fecha desc limit 200`,
    valores
  );

  res.json(rows);
});

// GET /ordenes/:id — orden + productos + pago + bitacora de procesos
export const obtenerOrden = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const ordenRes = await pool.query(`${SELECT_ORDENES} where o.id = $1`, [id]);
  if (ordenRes.rows.length === 0) throw new ApiError(404, "Orden no encontrada");

  const [itemsRes, procesosRes, pagoRes] = await Promise.all([
    pool.query(
      `select oi.producto_id, p.nombre, p.imagen_url, oi.cantidad,
              oi.precio_unitario::float as precio_unitario, oi.descuento::float as descuento,
              oi.promocion_nombre, oi.subtotal::float as subtotal
       from orden_items oi
       join productos p on p.id = oi.producto_id
       where oi.orden_id = $1
       order by p.nombre asc`,
      [id]
    ),
    pool.query(
      `select paso, descripcion, estado, fecha
       from procesos_internos
       where orden_id = $1
       order by fecha asc`,
      [id]
    ),
    pool.query("select metodo, monto::float as monto, estado, referencia, fecha from pagos where orden_id = $1", [id]),
  ]);

  res.json({
    ...ordenRes.rows[0],
    items: itemsRes.rows,
    procesos: procesosRes.rows,
    pago: pagoRes.rows[0] || null,
  });
});

// Transiciones permitidas, y que rol puede llevar una orden a cada estado.
// ventas cobra y cancela; logistica mueve el envio; admin puede todo.
const TRANSICIONES = {
  procesada: ["pendiente"],
  en_envio: ["procesada"],
  entregada: ["en_envio"],
  cancelada: ["pendiente", "procesada", "en_envio"],
};
const ROL_POR_ESTADO = { procesada: "ventas", cancelada: "ventas", en_envio: "logistica", entregada: "logistica" };

// PUT /ordenes/:id/estado
export const actualizarEstadoOrden = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { estado } = actualizarEstadoOrdenSchema.parse(req.body);

  const rol = req.usuario.rol;
  if (rol !== "admin" && rol !== ROL_POR_ESTADO[estado]) {
    throw new ApiError(403, "Tu rol no puede cambiar la orden a este estado");
  }

  const resultado = await enTransaccion(async (client) => {
    const ordenRes = await client.query("select * from ordenes where id = $1 for update", [id]);
    if (ordenRes.rows.length === 0) throw new ApiError(404, "Orden no encontrada");
    const orden = ordenRes.rows[0];

    if (!TRANSICIONES[estado].includes(orden.estado)) {
      throw new ApiError(400, `No se puede pasar una orden ${orden.estado} a ${estado}`);
    }

    if (estado === "procesada") return procesarOrden(client, { orden_id: id, usuario_id: req.usuario.id });
    if (estado === "cancelada") return cancelarOrden(client, orden, req.usuario.id);
    return avanzarEnvio(client, orden, estado, req.usuario.id);
  });

  res.json(resultado);
});