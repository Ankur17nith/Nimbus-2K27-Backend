import express from "express";
import {
  getCode,
  revokeSession,
  scan,
  startSession,
} from "../controllers/qr.controller.js";

// Mounted at /api/v1 (see server.js), so the full paths are:
//   POST /api/v1/events/:eventId/qr-sessions       start a session (organizer / admin)
//   GET  /api/v1/qr-sessions/:sessionId/code       presenter screen: current + next code
//   POST /api/v1/qr-sessions/:sessionId/revoke     stop a session (organizer / admin)
//   POST /api/v1/attendance/scan                   student scan (any signed-in user)
const router = express.Router();

// TODO (Member 3 integration): attach requireAuth before these routes so
// `req.user` ({ id, role }) is populated. Until then every route answers 401.
router.post("/events/:eventId/qr-sessions", startSession);
router.get("/qr-sessions/:sessionId/code", getCode);
router.post("/qr-sessions/:sessionId/revoke", revokeSession);
router.post("/attendance/scan", scan);

export default router;
