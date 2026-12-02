import { z } from "zod";

export const crearTicketSchema = z.object({
  asunto: z.string().trim().min(3, "El asunto es obligatorio").max(120),
  mensaje: z.string().trim().min(5, "Cuéntanos un poco más sobre tu consulta").max(2000),
  orden_id: z.string().uuid("orden_id debe ser un uuid valido").optional().nullable(),
});

export const mensajeTicketSchema = z.object({
  mensaje: z.string().trim().min(1, "El mensaje no puede estar vacio").max(2000),
});

export const estadoTicketSchema = z.object({
  estado: z.enum(["en_proceso", "respondido", "cerrado"], {
    message: "estado debe ser 'en_proceso', 'respondido' o 'cerrado'",
  }),
});