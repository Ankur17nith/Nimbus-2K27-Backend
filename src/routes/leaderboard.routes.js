import express from "express";
import {
  optionalAuth,
  requireAuth,
  requireRole,
} from "../middleware/auth.middleware.js";
import {
  addClub,
  editClubPoints,
  getAuditHistory,
  getClubsLeaderboard,
  removeClub,
  reorderTiedClubs,
} from "../controllers/leaderboard.controller.js";

const router = express.Router();

// Club Leaderboard is the only leaderboard in the app.
// Students/guests can only view it; all write & audit endpoints require ADMIN.
router.get("/clubs", optionalAuth, getClubsLeaderboard);
router.post("/clubs", requireAuth, requireRole("ADMIN"), addClub);
router.put("/clubs/tie-order", requireAuth, requireRole("ADMIN"), reorderTiedClubs);
router.get("/clubs/audit", requireAuth, requireRole("ADMIN"), getAuditHistory);
router.patch("/clubs/:clubId/points", requireAuth, requireRole("ADMIN"), editClubPoints);
router.delete("/clubs/:clubId", requireAuth, requireRole("ADMIN"), removeClub);

export default router;
