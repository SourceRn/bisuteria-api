import { Router } from "express";
import {
  listarTickets,
  resumenTickets,
  obtenerTicket,
  responderTicket,
  cambiarEstadoTicket,
} from "../controllers/ticketsController.js";
import { requireAuth, requireRol } from "../middleware/auth.js";

const router = Router();

// Atencion a clientes es parte del CRM: ventas y admin
router.use(requireAuth, requireRol("ventas"));
router.get("/", listarTickets);
router.get("/resumen", resumenTickets); // antes de /:id
router.get("/:id", obtenerTicket);
router.post("/:id/mensajes", responderTicket);
router.put("/:id/estado", cambiarEstadoTicket);

export default router;