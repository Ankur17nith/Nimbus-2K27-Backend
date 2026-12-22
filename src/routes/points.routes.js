import express from "express";
import { optionalAuth, requireAuth, requireRole } from "../middleware/auth.middleware.js";
import {
  declareResults,
  getClubPoints,
  getMyPoints,
  reverseEntry,
  reviseResults,
} from "../controllers/points.controller.js";

const router = express.Router();

router.get("/me", requireAuth, getMyPoints);
router.get("/clubs/:clubId", optionalAuth, getClubPoints);
router.post(
  "/events/:eventId/results",
  requireAuth,
  requireRole("ADMIN", "ORGANIZER"),
  declareResults
);
router.put(
  "/events/:eventId/results",
  requireAuth,
  requireRole("ADMIN", "ORGANIZER"),
  reviseResults
);
router.post("/:entryId/reverse", requireAuth, requireRole("ADMIN"), reverseEntry);

export default router;
