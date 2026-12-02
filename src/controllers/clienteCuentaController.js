import { pool } from "../config/db.js";
import { enTransaccion } from "../utils/transaccion.js";
import { perfilSchema, direccionSchema } from "../validators/cuentaSchema.js";
import { ApiError, asyncHandler } from "../middleware/errorHandler.js";

const FOLIO_SQL = "('OR-' || lpad(o.folio::text, greatest(3, length(o.folio::text)), '0'))";
const COLUMNAS_DIRECCION = "id, alias, nombre, direccion, telefono, predeterminada, fecha_registro";

// Pasos de la bitacora que SI se muestran al cliente (los internos, como inventario, no)
const PASOS_VISIBLES = [
  "Creando orden",
  "Registrando pago",
  "Finalizando operación",
  "Orden en envío",
  "Orden entregada",
  "Reembolsando pago",
  "Orden cancelada",
];

// ---------- Perfil ----------

// PUT /clientes/me — el correo no se edita: es la identidad de la cuenta
export const actualizarMiPerfil = asyncHandler(async (req, res) => {
  const d = perfilSchema.parse(req.body);

  const { rows } = await pool.query(
    "update clientes set nombre = $1, telefono = $2 where id = $3 returning *",
    [d.nombre, d.telefono || null, req.cliente.id]
  );

  res.json(rows[0]);
});

// ---------- Direcciones ----------

// GET /clientes/me/direcciones
export const listarMisDirecciones = asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `select ${COLUMNAS_DIRECCION} from direcciones
     where cliente_id = $1
     order by predeterminada desc, fecha_registro desc`,
    [req.cliente.id]
  );
  res.json(rows);
});

// POST /clientes/me/direcciones
export const crearMiDireccion = asyncHandler(async (req, res) => {
  const d = direccionSchema.parse(req.body);

  const direccion = await enTransaccion(async (client) => {
    const previas = await client.query("select count(*)::int as n from direcciones where cliente_id = $1", [
      req.cliente.id,
    ]);
    if (previas.rows[0].n >= 10) throw new ApiError(400, "Puedes guardar hasta 10 direcciones");

    // La primera direccion siempre queda como predeterminada
    const predeterminada = d.predeterminada === true || previas.rows[0].n === 0;
    if (predeterminada) {
      await client.query("update direcciones set predeterminada = false where cliente_id = $1", [req.cliente.id]);
    }

    const { rows } = await client.query(
      `insert into direcciones (cliente_id, alias, nombre, direccion, telefono, predeterminada)
       values ($1, coalesce($2, 'Casa'), $3, $4, $5, $6)
       returning ${COLUMNAS_DIRECCION}`,
      [req.cliente.id, d.alias ?? null, d.nombre, d.direccion, d.telefono || null, predeterminada]
    );
    return rows[0];
  });

  res.status(201).json(direccion);
});

// PUT /clientes/me/direcciones/:id
export const actualizarMiDireccion = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const d = direccionSchema.parse(req.body);

  const direccion = await enTransaccion(async (client) => {
    const actual = await client.query(
      "select id, predeterminada from direcciones where id = $1 and cliente_id = $2 for update",
      [id, req.cliente.id]
    );
    if (actual.rows.length === 0) throw new ApiError(404, "Direccion no encontrada");

    // Si se marca como predeterminada, se quita a las demas primero. A la predeterminada actual
    // no se le puede quitar la marca: para cambiarla, se marca otra.
    if (d.predeterminada === true) {
      await client.query("update direcciones set predeterminada = false where cliente_id = $1 and id <> $2", [
        req.cliente.id,
        id,
      ]);
    }
    const seraPredeterminada = d.predeterminada === true || actual.rows[0].predeterminada;

    const { rows } = await client.query(
      `update direcciones
       set alias = coalesce($1, alias), nombre = $2, direccion = $3, telefono = $4, predeterminada = $5
       where id = $6
       returning ${COLUMNAS_DIRECCION}`,
      [d.alias ?? null, d.nombre, d.direccion, d.telefono || null, seraPredeterminada, id]
    );
    return rows[0];
  });

  res.json(direccion);
});

// DELETE /clientes/me/direcciones/:id
export const eliminarMiDireccion = asyncHandler(async (req, res) => {
  const { id } = req.params;

  await enTransaccion(async (client) => {
    const { rows } = await client.query(
      "delete from direcciones where id = $1 and cliente_id = $2 returning predeterminada",
      [id, req.cliente.id]
    );
    if (rows.length === 0) throw new ApiError(404, "Direccion no encontrada");

    // Si se borra la predeterminada, la mas reciente pasa a serlo
    if (rows[0].predeterminada) {
      await client.query(
        `update direcciones set predeterminada = true
         where id = (select id from direcciones where cliente_id = $1 order by fecha_registro desc limit 1)`,
        [req.cliente.id]
      );
    }
  });

  res.status(204).send();
});

// ---------- Ordenes del cliente ----------

// GET /clientes/me/ordenes
export const listarMisOrdenes = asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `select o.id, ${FOLIO_SQL} as folio_texto, o.estado, o.metodo_pago, o.total::float as total, o.fecha,
            (select coalesce(sum(cantidad), 0)::int from orden_items where orden_id = o.id) as unidades
     from ordenes o
     where o.cliente_id = $1
     order by o.fecha desc
     limit 100`,
    [req.cliente.id]
  );
  res.json(rows);
});

// GET /clientes/me/ordenes/:id — solo si la orden es del cliente; si no, 404
export const obtenerMiOrden = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const ordenRes = await pool.query(
    `select o.id, ${FOLIO_SQL} as folio_texto, o.estado, o.metodo_pago, o.fecha, o.direccion_envio,
            o.subtotal::float as subtotal, o.descuento::float as descuento,
            o.impuestos::float as impuestos, o.impuestos_detalle, o.total::float as total
     from ordenes o
     where o.id = $1 and o.cliente_id = $2`,
    [id, req.cliente.id]
  );
  if (ordenRes.rows.length === 0) throw new ApiError(404, "Orden no encontrada");

  const [items, seguimiento, pago] = await Promise.all([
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
      `select paso, fecha from procesos_internos
       where orden_id = $1 and paso = any($2::text[])
       order by fecha asc`,
      [id, PASOS_VISIBLES]
    ),
    pool.query("select metodo, monto::float as monto, estado, referencia, fecha from pagos where orden_id = $1", [id]),
  ]);

  res.json({
    ...ordenRes.rows[0],
    items: items.rows,
    seguimiento: seguimiento.rows,
    pago: pago.rows[0] || null,
  });
});