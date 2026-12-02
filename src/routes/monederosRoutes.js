import { Router } from "express";
import { obtenerMiMonedero, recargarMonedero } from "../controllers/monederoController.js";
import { requireClienteAuth } from "../middleware/clienteAuth.js";
import { limitePublico } from "../middleware/rateLimiter.js";

const router = Router();

router.use(requireClienteAuth);
router.get("/me", obtenerMiMonedero);
router.post("/recargar", limitePublico, recargarMonedero);

export default router;