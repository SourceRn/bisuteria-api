import { Router } from "express";
import { vincularCuenta, obtenerMiPerfil, obtenerMisPedidos } from "../controllers/clientesAuthController.js";
import {
  actualizarMiPerfil,
  listarMisDirecciones,
  crearMiDireccion,
  actualizarMiDireccion,
  eliminarMiDireccion,
  listarMisOrdenes,
  obtenerMiOrden,
} from "../controllers/clienteCuentaController.js";
import {
  listarMisTickets,
  crearMiTicket,
  obtenerMiTicket,
  responderMiTicket,
} from "../controllers/ticketsController.js";
import { requireClienteAuth } from "../middleware/clienteAuth.js";
import { limitePublico } from "../middleware/rateLimiter.js";

const router = Router();

router.post("/vincular-cuenta", limitePublico, vincularCuenta);

// IMPORTANTE: la autenticacion de cliente se aplica SOLO a /me. Este router se monta antes que
// clientesRoutes en el mismo prefijo /clientes; un router.use() sin ruta interceptaria tambien
// GET /clientes, /clientes/existe, etc., y bloquearia al CRM.
router.use("/me", requireClienteAuth);

router.get("/me", obtenerMiPerfil);
router.put("/me", actualizarMiPerfil);
router.get("/me/pedidos", obtenerMisPedidos); // anterior: lo sigue usando la version publicada

router.get("/me/ordenes", listarMisOrdenes);
router.get("/me/ordenes/:id", obtenerMiOrden);

router.get("/me/direcciones", listarMisDirecciones);
router.post("/me/direcciones", crearMiDireccion);
router.put("/me/direcciones/:id", actualizarMiDireccion);
router.delete("/me/direcciones/:id", eliminarMiDireccion);

router.get("/me/tickets", listarMisTickets);
router.post("/me/tickets", limitePublico, crearMiTicket);
router.get("/me/tickets/:id", obtenerMiTicket);
router.post("/me/tickets/:id/mensajes", limitePublico, responderMiTicket);

export default router;