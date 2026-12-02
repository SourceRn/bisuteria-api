import { Router } from "express";
import { listarImpuestos, crearImpuesto, actualizarImpuesto, eliminarImpuesto } from "../controllers/impuestosController.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";

const router = Router();

router.use(requireAuth, requireAdmin);
router.get("/", listarImpuestos);
router.post("/", crearImpuesto);
router.put("/:id", actualizarImpuesto);
router.delete("/:id", eliminarImpuesto);

export default router;