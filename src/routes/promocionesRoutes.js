import { Router } from "express";
import {
  listarPromociones,
  crearPromocion,
  actualizarPromocion,
  cambiarActivaPromocion,
  eliminarPromocion,
} from "../controllers/promocionesController.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";

const router = Router();

router.use(requireAuth, requireAdmin);
router.get("/", listarPromociones);
router.post("/", crearPromocion);
router.put("/:id/activa", cambiarActivaPromocion);
router.put("/:id", actualizarPromocion);
router.delete("/:id", eliminarPromocion);

export default router;