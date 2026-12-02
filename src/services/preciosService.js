import { ApiError } from "../middleware/errorHandler.js";
import { aCentavos, deCentavos } from "../utils/dinero.js";

// Une productos repetidos y los ordena por id: asi los bloqueos de filas se toman
// siempre en el mismo orden y dos ordenes simultaneas no se traban entre si.
export function normalizarItems(items) {
  const mapa = new Map();
  for (const { producto_id, cantidad } of items) {
    mapa.set(producto_id, (mapa.get(producto_id) || 0) + cantidad);
  }
  return Array.from(mapa, ([producto_id, cantidad]) => ({ producto_id, cantidad })).sort((a, b) =>
    a.producto_id < b.producto_id ? -1 : 1
  );
}

// Promociones vigentes (activas y dentro de su fecha) que aplican a cada producto
export async function obtenerPromocionesVigentes(db, productoIds) {
  if (productoIds.length === 0) return new Map();

  const { rows } = await db.query(
    `select pr.id as producto_id, p.id, p.nombre, p.tipo, p.valor::float as valor
     from promociones p
     join productos pr on (
       p.aplica_a_todos
       or exists (select 1 from promocion_productos pp where pp.promocion_id = p.id and pp.producto_id = pr.id)
     )
     where p.activa
       and p.fecha_inicio <= now()
       and (p.fecha_fin is null or p.fecha_fin >= now())
       and pr.id = any($1::uuid[])`,
    [productoIds]
  );

  const porProducto = new Map();
  for (const r of rows) {
    if (!porProducto.has(r.producto_id)) porProducto.set(r.producto_id, []);
    porProducto.get(r.producto_id).push(r);
  }
  return porProducto;
}

// Descuento por unidad, en centavos (nunca mayor que el precio)
function descuentoUnitario(precioCentavos, promo) {
  const bruto =
    promo.tipo === "porcentaje" ? Math.round((precioCentavos * promo.valor) / 100) : aCentavos(promo.valor);
  return Math.min(Math.max(bruto, 0), precioCentavos);
}

// Regla: no se acumulan promociones, gana la que mas descuenta
export function mejorPromocion(precioCentavos, promos = []) {
  let mejor = null;
  for (const promo of promos) {
    const descuento = descuentoUnitario(precioCentavos, promo);
    if (descuento > 0 && (!mejor || descuento > mejor.descuento)) mejor = { promo, descuento };
  }
  return mejor; // { promo, descuento (centavos por unidad) } o null
}

// Calcula lineas, descuentos, impuestos y total con los datos vigentes de la base de datos.
// "db" puede ser el pool o un client de transaccion.
export async function cotizar(db, items) {
  const normalizados = normalizarItems(items);
  const ids = normalizados.map((i) => i.producto_id);

  const prodRes = await db.query("select id, nombre, precio_venta from productos where id = any($1::uuid[])", [ids]);
  const porId = new Map(prodRes.rows.map((p) => [p.id, p]));
  if (normalizados.some((i) => !porId.has(i.producto_id))) {
    throw new ApiError(404, "Uno o mas productos ya no existen");
  }

  const promos = await obtenerPromocionesVigentes(db, ids);

  let subtotalLista = 0;
  let descuentoTotal = 0;

  const lineas = normalizados.map((i) => {
    const p = porId.get(i.producto_id);
    const precio = aCentavos(p.precio_venta);

    if (precio <= 0) {
      throw new ApiError(400, `"${p.nombre}" no tiene precio de venta y no se puede vender`);
    }

    const mejor = mejorPromocion(precio, promos.get(i.producto_id));
    const lista = precio * i.cantidad;
    const descuento = mejor ? mejor.descuento * i.cantidad : 0;

    subtotalLista += lista;
    descuentoTotal += descuento;

    return {
      producto_id: i.producto_id,
      nombre: p.nombre,
      cantidad: i.cantidad,
      precio_unitario: deCentavos(precio),
      descuento: deCentavos(descuento),
      promocion: mejor ? { id: mejor.promo.id, nombre: mejor.promo.nombre } : null,
      subtotal: deCentavos(lista - descuento),
    };
  });

  const base = subtotalLista - descuentoTotal;

  const impRes = await db.query("select id, nombre, tasa::float as tasa from impuestos where activo order by nombre");
  const impuestos = impRes.rows.map((t) => ({
    id: t.id,
    nombre: t.nombre,
    tasa: t.tasa,
    monto: deCentavos(Math.round((base * t.tasa) / 100)),
  }));
  const totalImpuestos = impuestos.reduce((acc, t) => acc + aCentavos(t.monto), 0);

  return {
    lineas,
    subtotal: deCentavos(subtotalLista),
    descuento: deCentavos(descuentoTotal),
    base_imponible: deCentavos(base),
    impuestos,
    total_impuestos: deCentavos(totalImpuestos),
    total: deCentavos(base + totalImpuestos),
  };
}