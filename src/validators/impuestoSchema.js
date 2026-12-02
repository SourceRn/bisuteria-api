import { z } from "zod";

export const crearImpuestoSchema = z.object({
  nombre: z.string().trim().min(2, "El nombre debe tener al menos 2 caracteres").max(40),
  tasa: z
    .number({ message: "tasa debe ser un numero" })
    .min(0, "La tasa no puede ser negativa")
    .max(100, "La tasa no puede ser mayor a 100"),
  activo: z.boolean().optional(),
});

export const actualizarImpuestoSchema = crearImpuestoSchema.partial();