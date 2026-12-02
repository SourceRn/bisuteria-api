import { z } from "zod";

// "" cuenta como "sin fecha". null se maneja aparte porque coerce.date() lo convertiria en 1970.
const fechaOpcional = z.preprocess(
  (v) => (v === "" ? null : v),
  z.coerce.date({ message: "Fecha invalida" }).nullable().optional()
);

export const promocionSchema = z
  .object({
    nombre: z.string().trim().min(2, "El nombre debe tener al menos 2 caracteres").max(80),
    tipo: z.enum(["porcentaje", "monto"], { message: "tipo debe ser 'porcentaje' o 'monto'" }),
    valor: z
      .number({ message: "valor debe ser un numero" })
      .positive("El valor debe ser mayor a 0")
      .transform((n) => Math.round(n * 100) / 100),
    fecha_inicio: fechaOpcional,
    fecha_fin: fechaOpcional,
    activa: z.boolean().optional(),
    aplica_a_todos: z.boolean().optional(),
    producto_ids: z.array(z.string().uuid("producto_ids debe contener uuids validos")).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.tipo === "porcentaje" && d.valor > 100) {
      ctx.addIssue({ code: "custom", path: ["valor"], message: "El porcentaje no puede ser mayor a 100" });
    }
    if (d.fecha_inicio && d.fecha_fin && d.fecha_fin < d.fecha_inicio) {
      ctx.addIssue({ code: "custom", path: ["fecha_fin"], message: "La fecha de fin no puede ser anterior a la de inicio" });
    }
    if (!d.aplica_a_todos && (!d.producto_ids || d.producto_ids.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["producto_ids"],
        message: "Elige al menos un producto o marca 'todos los productos'",
      });
    }
  });

export const estadoPromocionSchema = z.object({
  activa: z.boolean({ message: "activa debe ser true o false" }),
});