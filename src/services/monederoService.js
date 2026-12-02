import { ApiError } from "../middleware/errorHandler.js";
import { aCentavos, formatoMoneda } from "../utils/dinero.js";

// El monedero se crea la primera vez que se necesita. Con bloquear=true (y un client de
// transaccion) la fila queda bloqueada: dos pagos simultaneos no pueden gastar el mismo saldo.
export async function obtenerOCrearMonedero(db, cliente_id, { bloquear = false } = {}) {
  await db.query("insert into monederos (cliente_id) values ($1) on conflict (cliente_id) do nothing", [cliente_id]);
  const { rows } = await db.query(
    `select id, cliente_id, saldo::float as saldo from monederos where cliente_id = $1${bloquear ? " for update" : ""}`,
    [cliente_id]
  );
  return rows[0];
}

// Aplica un movimiento al saldo (monto positivo suma, negativo resta) y lo anota en el libro.
// Debe llamarse dentro de una transaccion.
export async function moverSaldo(client, cliente_id, { tipo, monto, descripcion, orden_id, usuario_id, metodo }) {
  const monedero = await obtenerOCrearMonedero(client, cliente_id, { bloquear: true });
  const nuevoCentavos = aCentavos(monedero.saldo) + aCentavos(monto);

  if (nuevoCentavos < 0) {
    throw new ApiError(
      400,
      `Saldo insuficiente en el monedero (disponible ${formatoMoneda(monedero.saldo)}, se requieren ${formatoMoneda(Math.abs(monto))})`
    );
  }

  const nuevoSaldo = nuevoCentavos / 100;
  await client.query("update monederos set saldo = $1, actualizado = now() where id = $2", [nuevoSaldo, monedero.id]);

  const { rows } = await client.query(
    `insert into monedero_movimientos (monedero_id, tipo, monto, saldo_resultante, descripcion, metodo, orden_id, usuario_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id, tipo, monto::float as monto, saldo_resultante::float as saldo_resultante, descripcion, metodo, fecha`,
    [monedero.id, tipo, monto, nuevoSaldo, descripcion || null, metodo || null, orden_id || null, usuario_id || null]
  );

  return { saldo: nuevoSaldo, movimiento: rows[0] };
}