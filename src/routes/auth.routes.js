import express from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { createRateLimiter, getClientIp } from "../middleware/rateLimit.middleware.js";
import {
  googleLogin,
  login,
  logout,
  logoutAll,
  me,
  refresh,
  register,
} from "../controllers/auth.controller.js";

const router = express.Router();

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => `auth:ip:${getClientIp(req)}`,
  message: "Too many authentication requests. Please wait a minute.",
});

// Per-email brute-force guard, on top of the per-IP limit above.
const emailLoginRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 10,
  keyGenerator: (req) =>
    `login:${String(req.body?.email ?? "").trim().toLowerCase().slice(0, 254)}`,
  message: "Too many sign-in attempts for this email. Try again in 15 minutes.",
});

// Email sign-in (primary). Google stays available but answers 503 until GOOGLE_CLIENT_IDS is set.
router.post("/register", authRateLimiter, register);
router.post("/login", authRateLimiter, emailLoginRateLimiter, login);
router.post("/google", authRateLimiter, googleLogin);
router.post("/refresh", authRateLimiter, refresh);
router.post("/logout", logout);
router.post("/logout-all", requireAuth, logoutAll);
router.get("/me", requireAuth, me);

export default router;
