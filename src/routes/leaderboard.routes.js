import express from "express";
import { optionalAuth } from "../middleware/auth.middleware.js";
import {
  getClubsLeaderboard,
  getStudentsLeaderboard,
} from "../controllers/leaderboard.controller.js";

const router = express.Router();

router.get("/students", optionalAuth, getStudentsLeaderboard);
router.get("/clubs", optionalAuth, getClubsLeaderboard);

export default router;
