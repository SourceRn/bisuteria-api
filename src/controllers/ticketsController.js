import { pool } from "../config/db.js";
import { enTransaccion } from "../utils/transaccion.js";
import { crearTicketSchema, mensajeTicketSchema, estadoTicketSchema } from "../validators/ticketSchema.js";
import { ApiError, asyncHandler } from "../middleware/errorHandler.js";

const formatearFolioTicket = (n) => `T-${String(n).padStart(3, "0")}`;
const FOLIO_TICKET = "('T-' || lpad(t.folio::text, greatest(3, length(t.folio::text)), '0'))";
const FOLIO_ORDEN = "('OR-' || lpad(o.folio::text, greatest(3, length(o.folio::text)), '0'))";

// Carga un ticket con sus mensajes. Con clienteId, solo si es de ese cliente (si no, 404).
async function cargarTicket(id, clienteId = null) {
  const valores = [id];
  let filtro = "";
  if (clienteId) {
    valores.push(clienteId);
    filtro = " and t.cliente_id = $2";
  }

  const ticketRes = await pool.query(
    `select t.id, ${FOLIO_TICKET} as folio_texto, t.asunto, t.estado, t.fecha, t.actualizado,
            t.orden_id, ${FOLIO_ORDEN} as folio_orden,
            c.id as cliente_id, c.nombre as cliente_nombre, c.correo as cliente_correo, c.telefono as cliente_telefono
     from tickets t
     join clientes c on c.id = t.cliente_id
     left join ordenes o on o.id = t.orden_id
     where t.id = $1${filtro}`,
    valores
  );
  if (ticketRes.rows.length === 0) throw new ApiError(404, "Ticket no encontrado");

  const mensajesRes = await pool.query(
    `select m.id, m.autor, m.mensaje, m.fecha, u.nombre as usuario_nombre
     from ticket_mensajes m
     left join usuarios u on u.id = m.usuario_id
     where m.ticket_id = $1
     order by m.fecha asc`,
    [id]
  );

  // Al cliente no se le muestra el nombre de quien atiende
  const mensajes = clienteId ? mensajesRes.rows.map((m) => ({ ...m, usuario_nombre: null })) : mensajesRes.rows;

  return { ...ticketRes.rows[0], mensajes };
}

// ================= CLIENTE (storefront) =================

// GET /clientes/me/tickets
export const listarMisTickets = asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `select t.id, ${FOLIO_TICKET} as folio_texto, t.asunto, t.estado, t.fecha, t.actualizado,
            ${FOLIO_ORDEN} as folio_orden
     from tickets t
     left join ordenes o on o.id = t.orden_id
     where t.cliente_id = $1
     order by t.actualizado desc`,
    [req.cliente.id]
  );
  res.json(rows);
});

// POST /clientes/me/tickets
export const crearMiTicket = asyncHandler(async (req, res) => {
  const d = crearTicketSchema.parse(req.body);

  const ticket = await enTransaccion(async (client) => {
    const abiertos = await client.query(
      "select count(*)::int as n from tickets where cliente_id = $1 and estado <> 'cerrado'",
      [req.cliente.id]
    );
    if (abiertos.rows[0].n >= 10) {
      throw new ApiError(400, "Tienes demasiados tickets abiertos. Espera a que se atiendan o cierren.");
    }

    if (d.orden_id) {
      const orden = await client.query("select id from ordenes where id = $1 and cliente_id = $2", [
        d.orden_id,
        req.cliente.id,
      ]);
      if (orden.rows.length === 0) throw new ApiError(404, "La orden indicada no existe");
    }

    const { rows } = await client.query(
      "insert into tickets (cliente_id, orden_id, asunto) values ($1, $2, $3) returning id, folio",
      [req.cliente.id, d.orden_id || null, d.asunto]
    );
    await client.query("insert into ticket_mensajes (ticket_id, autor, mensaje) values ($1, 'cliente', $2)", [
      rows[0].id,
      d.mensaje,
    ]);

    const folio = formatearFolioTicket(rows[0].folio);

    // El ticket queda en el historial del cliente en el CRM
    await client.query(
      `insert into interacciones (cliente_id, usuario_id, tipo, descripcion)
       values ($1, null, 'Otro', $2)`,
      [req.cliente.id, `Ticket ${folio} creado: ${d.asunto}`]
    );

    return { id: rows[0].id, folio_texto: folio };
  });

  res.status(201).json(ticket);
});

// GET /clientes/me/tickets/:id
export const obtenerMiTicket = asyncHandler(async (req, res) => {
  res.json(await cargarTicket(req.params.id, req.cliente.id));
});

// POST /clientes/me/tickets/:id/mensajes
export const responderMiTicket = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { mensaje } = mensajeTicketSchema.parse(req.body);

  await enTransaccion(async (client) => {
    const t = await client.query("select id, estado from tickets where id = $1 and cliente_id = $2 for update", [
      id,
      req.cliente.id,
    ]);
    if (t.rows.length === 0) throw new ApiError(404, "Ticket no encontrado");
    if (t.rows[0].estado === "cerrado") {
      throw new ApiError(400, "Este ticket esta cerrado. Abre uno nuevo si necesitas mas ayuda.");
    }

    await client.query("insert into ticket_mensajes (ticket_id, autor, mensaje) values ($1, 'cliente', $2)", [
      id,
      mensaje,
    ]);
    // Si ya estaba respondido, vuelve a la bandeja de atencion
    await client.query(
      `update tickets
       set estado = case when estado = 'respondido' then 'en_proceso' else estado end, actualizado = now()
       where id = $1`,
      [id]
    );
  });

  res.status(201).json({ ok: true });
});

// ================= ATENCION A CLIENTES (CRM) =================

// GET /tickets?estado=&buscar=
export const listarTickets = asyncHandler(async (req, res) => {
  const { estado, buscar } = req.query;

  const condiciones = [];
  const valores = [];

  if (estado) {
    valores.push(estado);
    condiciones.push(`t.estado = $${valores.length}`);
  }
  if (buscar) {
    valores.push(`%${buscar}%`);
    const n = valores.length;
    condiciones.push(`(c.nombre ilike $${n} or t.asunto ilike $${n} or ${FOLIO_TICKET} ilike $${n})`);
  }

  const whereClause = condiciones.length ? `where ${condiciones.join(" and ")}` : "";

  const { rows } = await pool.query(
    `select t.id, ${FOLIO_TICKET} as folio_texto, t.asunto, t.estado, t.fecha, t.actualizado,
            c.id as cliente_id, c.nombre as cliente_nombre, c.correo as cliente_correo,
            (select count(*)::int from ticket_mensajes where ticket_id = t.id) as mensajes
     from tickets t
     join clientes c on c.id = t.cliente_id
     ${whereClause}
     order by case t.estado when 'abierto' then 0 when 'en_proceso' then 1 when 'respondido' then 2 else 3 end,
              t.actualizado desc
     limit 200`,
    valores
  );

  res.json(rows);
});

// GET /tickets/resumen — conteo por estado (para el indicador del CRM)
export const resumenTickets = asyncHandler(async (req, res) => {
  const { rows } = await pool.query("select estado, count(*)::int as total from tickets group by estado");

  const resumen = { abierto: 0, en_proceso: 0, respondido: 0, cerrado: 0 };
  rows.forEach((r) => {
    resumen[r.estado] = r.total;
  });

  res.json({ ...resumen, por_atender: resumen.abierto + resumen.en_proceso });
});

// GET /tickets/:id
export const obtenerTicket = asyncHandler(async (req, res) => {
  res.json(await cargarTicket(req.params.id));
});

// POST /tickets/:id/mensajes — respuesta de atencion: el ticket queda "respondido"
export const responderTicket = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { mensaje } = mensajeTicketSchema.parse(req.body);

  await enTransaccion(async (client) => {
    const t = await client.query(
      "select id, folio, cliente_id, asunto, estado from tickets where id = $1 for update",
      [id]
    );
    if (t.rows.length === 0) throw new ApiError(404, "Ticket no encontrado");
    const ticket = t.rows[0];
    if (ticket.estado === "cerrado") throw new ApiError(400, "El ticket esta cerrado. Reabrelo para responder.");

    await client.query(
      "insert into ticket_mensajes (ticket_id, autor, usuario_id, mensaje) values ($1, 'staff', $2, $3)",
      [id, req.usuario.id, mensaje]
    );
    await client.query("update tickets set estado = 'respondido', actualizado = now() where id = $1", [id]);

    // Queda en el historial del cliente y en "Mi actividad" de quien responde
    await client.query(
      `insert into interacciones (cliente_id, usuario_id, tipo, descripcion)
       values ($1, $2, 'Otro', $3)`,
      [ticket.cliente_id, req.usuario.id, `Respuesta al ticket ${formatearFolioTicket(ticket.folio)}: ${ticket.asunto}`]
    );
  });

  res.status(201).json({ ok: true });
});

// PUT /tickets/:id/estado — en_proceso (tomarlo o reabrirlo), respondido o cerrado
export const cambiarEstadoTicket = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { estado } = estadoTicketSchema.parse(req.body);

  const ticket = await enTransaccion(async (client) => {
    const { rows } = await client.query(
      `update tickets set estado = $1, actualizado = now()
       where id = $2
       returning id, folio, cliente_id, asunto, estado`,
      [estado, id]
    );
    if (rows.length === 0) throw new ApiError(404, "Ticket no encontrado");

    if (estado === "cerrado") {
      await client.query(
        `insert into interacciones (cliente_id, usuario_id, tipo, descripcion)
         values ($1, $2, 'Otro', $3)`,
        [rows[0].cliente_id, req.usuario.id, `Ticket ${formatearFolioTicket(rows[0].folio)} cerrado: ${rows[0].asunto}`]
      );
    }
    return rows[0];
  });

  res.json({ id: ticket.id, folio_texto: formatearFolioTicket(ticket.folio), estado: ticket.estado });
});