import { pool } from "../config/db.js";
import { crearImpuestoSchema, actualizarImpuestoSchema } from "../validators/impuestoSchema.js";
import { ApiError, asyncHandler } from "../middleware/errorHandler.js";

const COLUMNAS = "id, nombre, tasa::float as tasa, activo, fecha_registro";

// GET /impuestos
export const listarImpuestos = asyncHandler(async (req, res) => {
  const { rows } = await pool.query(`select ${COLUMNAS} from impuestos order by nombre asc`);
  res.json(rows);
});

// POST /impuestos
export const crearImpuesto = asyncHandler(async (req, res) => {
  const d = crearImpuestoSchema.parse(req.body);
  const { rows } = await pool.query(
    `insert into impuestos (nombre, tasa, activo) values ($1, $2, coalesce($3, true)) returning ${COLUMNAS}`,
    [d.nombre, d.tasa, d.activo]
  );
  res.status(201).json(rows[0]);
});

// PUT /impuestos/:id — solo afecta a las ordenes NUEVAS: las anteriores guardaron su propio desglose
export const actualizarImpuesto = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const datos = actualizarImpuestoSchema.parse(req.body);

  const campos = Object.keys(datos);
  if (campos.length === 0) throw new ApiError(400, "No se enviaron campos para actualizar");

  // Los nombres de columna salen de las llaves ya validadas por Zod (lista cerrada)
  const asignaciones = campos.map((campo, i) => `${campo} = $${i + 1}`).join(", ");
  const valores = campos.map((campo) => datos[campo]);
  valores.push(id);

  const { rows } = await pool.query(
    `update impuestos set ${asignaciones} where id = $${valores.length} returning ${COLUMNAS}`,
    valores
  );
  if (rows.length === 0) throw new ApiError(404, "Impuesto no encontrado");

  res.json(rows[0]);
});

// DELETE /impuestos/:id
export const eliminarImpuesto = asyncHandler(async (req, res) => {
  const { rows } = await pool.query("delete from impuestos where id = $1 returning id", [req.params.id]);
  if (rows.length === 0) throw new ApiError(404, "Impuesto no encontrado");
  res.status(204).send();
});