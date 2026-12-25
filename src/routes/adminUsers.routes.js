import express from "express";
import { requireAuth, requireRole } from "../middleware/auth.middleware.js";
import {
  updateUserRole,
  updateUserStatus,
} from "../controllers/adminUsers.controller.js";

const router = express.Router();

// Mounted at /api/v1/admin/users
router.patch("/:userId/role", requireAuth, requireRole("ADMIN"), updateUserRole);
router.patch("/:userId/status", requireAuth, requireRole("ADMIN"), updateUserStatus);

export default router;
