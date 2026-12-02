import { pool } from "../config/db.js";
import { enTransaccion } from "../utils/transaccion.js";
import { obtenerOCrearMonedero, moverSaldo } from "../services/monederoService.js";
import { ajusteSchema } from "../validators/monederoSchema.js";
import { ApiError, asyncHandler } from "../middleware/errorHandler.js";

// GET /monederos?buscar= — saldos de todos los clientes
export const listarMonederos = asyncHandler(async (req, res) => {
  const { buscar } = req.query;

  const valores = [];
  let where = "";
  if (buscar) {
    valores.push(`%${buscar}%`);
    where = "where c.nombre ilike $1 or c.correo ilike $1";
  }

  const { rows } = await pool.query(
    `select m.id, c.id as cliente_id, c.nombre as cliente_nombre, c.correo as cliente_correo,
            m.saldo::float as saldo, m.actualizado,
            coalesce(sum(mm.monto) filter (where mm.tipo = 'recarga'), 0)::float as total_recargado,
            coalesce(sum(-mm.monto) filter (where mm.tipo = 'pago'), 0)::float as total_gastado
     from monederos m
     join clientes c on c.id = m.cliente_id
     left join monedero_movimientos mm on mm.monedero_id = m.id
     ${where}
     group by m.id, c.id
     order by m.actualizado desc
     limit 200`,
    valores
  );

  res.json(rows);
});

// GET /monederos/resumen — reporte de uso del monedero
export const resumenMonederos = asyncHandler(async (req, res) => {
  const [totales, porMes] = await Promise.all([
    pool.query(
      `select
         (select coalesce(sum(saldo), 0)::float from monederos) as saldo_total,
         (select count(*)::int from monederos where saldo > 0) as monederos_con_saldo,
         (select count(*)::int from monederos) as monederos_totales,
         coalesce(sum(monto) filter (where tipo = 'recarga'), 0)::float as total_recargado,
         coalesce(sum(-monto) filter (where tipo = 'pago'), 0)::float as total_gastado,
         coalesce(sum(monto) filter (where tipo = 'reembolso'), 0)::float as total_reembolsado,
         coalesce(sum(monto) filter (where tipo = 'ajuste'), 0)::float as total_ajustes
       from monedero_movimientos`
    ),
    pool.query(
      `select to_char(m.mes, 'YYYY-MM') as mes,
              coalesce(sum(mm.monto) filter (where mm.tipo = 'recarga'), 0)::float as recargas,
              coalesce(sum(-mm.monto) filter (where mm.tipo = 'pago'), 0)::float as pagos
       from generate_series(
              date_trunc('month', now()) - interval '5 months',
              date_trunc('month', now()),
              interval '1 month'
            ) as m(mes)
       left join monedero_movimientos mm on date_trunc('month', mm.fecha) = m.mes
       group by m.mes
       order by m.mes`
    ),
  ]);

  res.json({ ...totales.rows[0], por_mes: porMes.rows });
});

// GET /monederos/:clienteId — saldo y movimientos de un cliente
export const detalleMonedero = asyncHandler(async (req, res) => {
  const { clienteId } = req.params;

  const clienteRes = await pool.query("select id, nombre, correo from clientes where id = $1", [clienteId]);
  if (clienteRes.rows.length === 0) throw new ApiError(404, "Cliente no encontrado");

  const monedero = await obtenerOCrearMonedero(pool, clienteId);

  const { rows } = await pool.query(
    `select mm.id, mm.tipo, mm.monto::float as monto, mm.saldo_resultante::float as saldo_resultante,
            mm.descripcion, mm.metodo, mm.fecha, u.nombre as usuario_nombre,
            ('OR-' || lpad(o.folio::text, greatest(3, length(o.folio::text)), '0')) as folio_orden
     from monedero_movimientos mm
     left join usuarios u on u.id = mm.usuario_id
     left join ordenes o on o.id = mm.orden_id
     where mm.monedero_id = $1
     order by mm.fecha desc
     limit 100`,
    [monedero.id]
  );

  res.json({ cliente: clienteRes.rows[0], saldo: monedero.saldo, movimientos: rows });
});

// POST /monederos/:clienteId/ajustar — recarga o correccion manual, siempre con motivo
export const ajustarSaldo = asyncHandler(async (req, res) => {
  const { clienteId } = req.params;
  const { monto, motivo } = ajusteSchema.parse(req.body);

  const resultado = await enTransaccion(async (client) => {
    const cliente = await client.query("select id from clientes where id = $1", [clienteId]);
    if (cliente.rows.length === 0) throw new ApiError(404, "Cliente no encontrado");

    return moverSaldo(client, clienteId, {
      tipo: "ajuste",
      monto,
      descripcion: motivo,
      metodo: "manual",
      usuario_id: req.usuario.id,
    });
  });

  res.status(201).json(resultado);
});