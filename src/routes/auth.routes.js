import express from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { createRateLimiter, getClientIp } from "../middleware/rateLimit.middleware.js";
import {
  googleLogin,
  logout,
  logoutAll,
  me,
  refresh,
} from "../controllers/auth.controller.js";

const router = express.Router();

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => `auth:ip:${getClientIp(req)}`,
  message: "Too many authentication requests. Please wait a minute.",
});

router.post("/google", authRateLimiter, googleLogin);
router.post("/refresh", authRateLimiter, refresh);
router.post("/logout", logout);
router.post("/logout-all", requireAuth, logoutAll);
router.get("/me", requireAuth, me);

export default router;
