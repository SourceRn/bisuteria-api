import { z } from "zod";

export const perfilSchema = z.object({
  nombre: z.string().trim().min(2, "El nombre debe tener al menos 2 caracteres").max(80),
  telefono: z.string().trim().max(20).optional().or(z.literal("")),
});

export const direccionSchema = z.object({
  alias: z.string().trim().min(1).max(30).optional(),
  nombre: z.string().trim().min(2, "El nombre de quien recibe es obligatorio").max(80),
  direccion: z.string().trim().min(5, "La direccion es obligatoria").max(200),
  telefono: z.string().trim().max(20).optional().or(z.literal("")),
  predeterminada: z.boolean().optional(),
});