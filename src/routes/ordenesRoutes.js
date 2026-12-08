import { Router } from "express";
import {
  cotizarOrden,
  crearOrdenPendiente,
  procesarOrdenEndpoint,
  procesarOrdenPublica,
  listarOrdenes,
  obtenerOrden,
  actualizarEstadoOrden,
} from "../controllers/ordenesController.js";
import { requireAuth, requireRol } from "../middleware/auth.js";
import { clienteOpcional } from "../middleware/clienteAuth.js";
import { limitePublico, limiteLecturaPublica } from "../middleware/rateLimiter.js";

const router = Router();

// PUBLICAS: el storefront cotiza el carrito y procesa la venta
router.post("/cotizar", limiteLecturaPublica, cotizarOrden);
router.post("/procesar-publica", limitePublico, clienteOpcional, procesarOrdenPublica);

router.use(requireAuth);

// admin pasa siempre. Consultar: ventas y logistica. Crear y procesar: ventas.
// Cambiar estado: ventas (procesada, cancelada) o logistica (en_envio, entregada), validado en el controlador.
router.get("/", requireRol("ventas", "logistica", "soporte"), listarOrdenes);
router.post("/", requireRol("ventas"), crearOrdenPendiente);
router.post("/procesar", requireRol("ventas"), procesarOrdenEndpoint);
router.get("/:id", requireRol("ventas", "logistica", "soporte"), obtenerOrden);
router.put("/:id/estado", requireRol("ventas", "logistica"), actualizarEstadoOrden);

export default router;