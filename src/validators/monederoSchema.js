import { z } from "zod";

export const METODOS_RECARGA = ["tarjeta", "paypal", "transferencia"];

export const recargaSchema = z.object({
  monto: z.coerce
    .number()
    .min(10, "La recarga minima es de $10")
    .max(10000, "La recarga maxima es de $10,000")
    .transform((n) => Math.round(n * 100) / 100),
  metodo: z.enum(METODOS_RECARGA, { message: `metodo debe ser uno de: ${METODOS_RECARGA.join(", ")}` }),
});

// Ajuste manual de un administrador: positivo suma (recarga manual), negativo resta
export const ajusteSchema = z.object({
  monto: z
    .number({ message: "monto debe ser un numero" })
    .refine((n) => Math.abs(n) >= 0.01, "El monto minimo es de $0.01")
    .refine((n) => Math.abs(n) <= 50000, "El ajuste maximo es de $50,000")
    .transform((n) => Math.round(n * 100) / 100),
  motivo: z.string().trim().min(5, "Explica el motivo del ajuste (minimo 5 caracteres)").max(200),
});