import express from "express";
import { requireAuth, requireRole } from "../middleware/auth.middleware.js";
import { apiRateLimiter } from "../middleware/rateLimit.middleware.js";
import {
  getUserPoints,
  listUsers,
  updateUserRole,
  updateUserStatus,
} from "../controllers/adminUsers.controller.js";

const router = express.Router();

// Mounted at /api/v1/admin/users
router.get("/", requireAuth, apiRateLimiter, requireRole("ADMIN"), listUsers);
router.get("/:userId/points", requireAuth, apiRateLimiter, requireRole("ADMIN"), getUserPoints);
router.patch("/:userId/role", requireAuth, apiRateLimiter, requireRole("ADMIN"), updateUserRole);
router.patch("/:userId/status", requireAuth, apiRateLimiter, requireRole("ADMIN"), updateUserStatus);

export default router;
