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
  verifyEmail,
  resendVerification,
  forgotPassword,
  resetPassword,
  changePassword,
} from "../controllers/auth.controller.js";

const router = express.Router();

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => `auth:ip:${getClientIp(req)}`,
  message: "Too many authentication requests. Please wait a minute.",
});

// Brute-force guards, on top of the per-IP limit above. Only failures count.
const emailKey = (req) =>
  typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 254) : "";

function failureLimiters(name, failureStatus) {
  const countIf = (res) => res.statusCode === failureStatus;
  return [
    // Per email and source: a stranger's guesses do not lock out the owner.
    createRateLimiter({
      windowMs: 15 * 60_000,
      max: 10,
      countIf,
      keyGenerator: (req) => `${name}:${emailKey(req)}:${getClientIp(req)}`,
      message: "Too many failed attempts. Try again in 15 minutes.",
    }),
    // Much higher ceiling per email, against guessing spread over many addresses.
    createRateLimiter({
      windowMs: 60 * 60_000,
      max: 100,
      countIf,
      keyGenerator: (req) => `${name}:${emailKey(req)}`,
      message: "Too many failed attempts for this account. Try again later.",
    }),
  ];
}

const emailLoginRateLimiter = failureLimiters("login", 401);
const codeRateLimiter = failureLimiters("code", 400);

// Email sign-in (primary). Google stays available but answers 503 until GOOGLE_CLIENT_IDS is set.
router.post("/register", authRateLimiter, register);
router.post("/login", authRateLimiter, emailLoginRateLimiter, login);
router.post("/verify-email", authRateLimiter, codeRateLimiter, verifyEmail);
router.post("/resend-verification", authRateLimiter, resendVerification);
router.post("/forgot-password", authRateLimiter, forgotPassword);
router.post("/reset-password", authRateLimiter, codeRateLimiter, resetPassword);
router.post("/change-password", authRateLimiter, requireAuth, changePassword);
router.post("/google", authRateLimiter, googleLogin);
router.post("/refresh", authRateLimiter, refresh);
router.post("/logout", logout);
router.post("/logout-all", requireAuth, logoutAll);
router.get("/me", requireAuth, me);

export default router;
