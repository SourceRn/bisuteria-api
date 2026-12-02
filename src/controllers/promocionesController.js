import { pool } from "../config/db.js";
import { enTransaccion } from "../utils/transaccion.js";
import { promocionSchema, estadoPromocionSchema } from "../validators/promocionSchema.js";
import { ApiError, asyncHandler } from "../middleware/errorHandler.js";

const SELECT_PROMOCIONES = `
  select p.id, p.nombre, p.tipo, p.valor::float as valor, p.fecha_inicio, p.fecha_fin,
         p.activa, p.aplica_a_todos,
         (p.activa and p.fecha_inicio <= now() and (p.fecha_fin is null or p.fecha_fin >= now())) as vigente,
         coalesce(
           (select json_agg(json_build_object('id', pr.id, 'nombre', pr.nombre) order by pr.nombre)
            from promocion_productos pp
            join productos pr on pr.id = pp.producto_id
            where pp.promocion_id = p.id),
           '[]'::json
         ) as productos
  from promociones p`;

async function validarProductos(client, d) {
  if (d.aplica_a_todos) return;
  const ids = [...new Set(d.producto_ids)];
  const { rows } = await client.query("select count(*)::int as n from productos where id = any($1::uuid[])", [ids]);
  if (rows[0].n !== ids.length) throw new ApiError(400, "Uno o mas productos ya no existen");
}

// Reemplaza la lista de productos de la promocion (si aplica a todos, no se guarda ninguno)
async function asignarProductos(client, promocion_id, d) {
  await client.query("delete from promocion_productos where promocion_id = $1", [promocion_id]);
  if (d.aplica_a_todos) return;
  const ids = [...new Set(d.producto_ids)];
  await client.query(
    "insert into promocion_productos (promocion_id, producto_id) select $1, unnest($2::uuid[])",
    [promocion_id, ids]
  );
}

async function obtenerPromocion(id) {
  const { rows } = await pool.query(`${SELECT_PROMOCIONES} where p.id = $1`, [id]);
  if (rows.length === 0) throw new ApiError(404, "Promocion no encontrada");
  return rows[0];
}

// GET /promociones
export const listarPromociones = asyncHandler(async (req, res) => {
  const { rows } = await pool.query(`${SELECT_PROMOCIONES} order by p.fecha_registro desc`);
  res.json(rows);
});

// POST /promociones
export const crearPromocion = asyncHandler(async (req, res) => {
  const d = promocionSchema.parse(req.body);

  const id = await enTransaccion(async (client) => {
    await validarProductos(client, d);
    const { rows } = await client.query(
      `insert into promociones (nombre, tipo, valor, fecha_inicio, fecha_fin, activa, aplica_a_todos)
       values ($1, $2, $3, coalesce($4, now()), $5, coalesce($6, true), coalesce($7, false))
       returning id`,
      [d.nombre, d.tipo, d.valor, d.fecha_inicio ?? null, d.fecha_fin ?? null, d.activa, d.aplica_a_todos]
    );
    await asignarProductos(client, rows[0].id, d);
    return rows[0].id;
  });

  res.status(201).json(await obtenerPromocion(id));
});

// PUT /promociones/:id — reemplazo completo (el formulario del ERP manda todos los campos)
export const actualizarPromocion = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const d = promocionSchema.parse(req.body);

  await enTransaccion(async (client) => {
    const { rows } = await client.query(
      `update promociones
       set nombre = $1, tipo = $2, valor = $3,
           fecha_inicio = coalesce($4, fecha_inicio), fecha_fin = $5,
           activa = coalesce($6, activa), aplica_a_todos = coalesce($7, false)
       where id = $8
       returning id`,
      [d.nombre, d.tipo, d.valor, d.fecha_inicio ?? null, d.fecha_fin ?? null, d.activa, d.aplica_a_todos, id]
    );
    if (rows.length === 0) throw new ApiError(404, "Promocion no encontrada");
    await validarProductos(client, d);
    await asignarProductos(client, id, d);
  });

  res.json(await obtenerPromocion(id));
});

// PUT /promociones/:id/activa — pausar o reactivar sin editar el resto
export const cambiarActivaPromocion = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { activa } = estadoPromocionSchema.parse(req.body);

  const { rows } = await pool.query("update promociones set activa = $1 where id = $2 returning id", [activa, id]);
  if (rows.length === 0) throw new ApiError(404, "Promocion no encontrada");

  res.json(await obtenerPromocion(id));
});

// DELETE /promociones/:id — las ordenes ya cobradas conservan el nombre de la promocion aplicada
export const eliminarPromocion = asyncHandler(async (req, res) => {
  const { rows } = await pool.query("delete from promociones where id = $1 returning id", [req.params.id]);
  if (rows.length === 0) throw new ApiError(404, "Promocion no encontrada");
  res.status(204).send();
});