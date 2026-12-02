import { pool } from "../config/db.js";
import { enTransaccion } from "../utils/transaccion.js";
import { obtenerOCrearMonedero, moverSaldo } from "../services/monederoService.js";
import { recargaSchema } from "../validators/monederoSchema.js";
import { asyncHandler } from "../middleware/errorHandler.js";

// GET /monedero/me — saldo e historial del cliente con sesion
export const obtenerMiMonedero = asyncHandler(async (req, res) => {
  const monedero = await obtenerOCrearMonedero(pool, req.cliente.id);

  const { rows } = await pool.query(
    `select id, tipo, monto::float as monto, saldo_resultante::float as saldo_resultante, descripcion, metodo, fecha
     from monedero_movimientos
     where monedero_id = $1
     order by fecha desc
     limit 50`,
    [monedero.id]
  );

  res.json({ saldo: monedero.saldo, movimientos: rows });
});

// POST /monedero/recargar — recarga SIMULADA: no hay pasarela de pago real
export const recargarMonedero = asyncHandler(async (req, res) => {
  const { monto, metodo } = recargaSchema.parse(req.body);

  const resultado = await enTransaccion((client) =>
    moverSaldo(client, req.cliente.id, { tipo: "recarga", monto, metodo, descripcion: `Recarga con ${metodo}` })
  );

  res.status(201).json({ saldo: resultado.saldo, movimiento: resultado.movimiento });
});