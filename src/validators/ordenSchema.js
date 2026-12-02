import { z } from "zod";

const METODOS_PAGO = ["tarjeta", "paypal", "transferencia", "monedero"];

const itemSchema = z.object({
  producto_id: z.string().uuid("producto_id debe ser un uuid valido"),
  cantidad: z.coerce.number().int().positive("la cantidad debe ser un entero positivo"),
});

const itemsSchema = z.array(itemSchema).min(1, "La orden debe tener al menos un producto");

const metodoPagoSchema = z.enum(METODOS_PAGO, {
  message: `metodo_pago debe ser uno de: ${METODOS_PAGO.join(", ")}`,
});

const direccionSchema = z.object({
  nombre: z.string().trim().min(2, "El nombre de quien recibe es obligatorio"),
  direccion: z.string().trim().min(5, "La direccion de entrega es obligatoria"),
  telefono: z.string().trim().optional().or(z.literal("")),
});

export const cotizarSchema = z.object({ items: itemsSchema });

export const crearOrdenSchema = z.object({
  cliente_id: z.string().uuid("cliente_id debe ser un uuid valido"),
  items: itemsSchema,
  metodo_pago: metodoPagoSchema.optional(),
  direccion_envio: direccionSchema.optional(),
});

// Checkout del storefront. cliente_id solo se usa si NO hay sesion (compra de invitado).
export const ordenPublicaSchema = z.object({
  cliente_id: z.string().uuid("cliente_id debe ser un uuid valido").optional(),
  items: itemsSchema,
  metodo_pago: metodoPagoSchema.optional(),
  direccion_envio: direccionSchema.optional(),
  clave_idempotencia: z.string().trim().min(8).max(100).optional(),
});

// POST /ordenes/procesar: procesa una pendiente (orden_id) o crea y procesa (cliente_id + items)
export const procesarOrdenSchema = z
  .object({
    orden_id: z.string().uuid().optional(),
    cliente_id: z.string().uuid().optional(),
    items: itemsSchema.optional(),
    metodo_pago: metodoPagoSchema.optional(),
    direccion_envio: direccionSchema.optional(),
  })
  .refine((d) => d.orden_id || (d.cliente_id && d.items), {
    message: "Envia orden_id, o bien cliente_id junto con items",
  });

export const actualizarEstadoOrdenSchema = z.object({
  estado: z.enum(["procesada", "en_envio", "entregada", "cancelada"], {
    message: "estado debe ser 'procesada', 'en_envio', 'entregada' o 'cancelada'",
  }),
});