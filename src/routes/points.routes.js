import express from "express";
import { optionalAuth, requireAuth, requireRole } from "../middleware/auth.middleware.js";
import {
  awardPoints,
  getClubPoints,
  getMyPoints,
  reverseEntry,
} from "../controllers/points.controller.js";

const router = express.Router();

router.get("/me", requireAuth, getMyPoints);
router.get("/clubs/:clubId", optionalAuth, getClubPoints);
router.post("/awards", requireAuth, requireRole("ADMIN", "ORGANIZER"), awardPoints);
router.post("/:entryId/reverse", requireAuth, requireRole("ADMIN"), reverseEntry);

export default router;
