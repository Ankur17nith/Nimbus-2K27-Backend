import express from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import {
  presenterCodeRateLimiter,
  presenterSessionRateLimiter,
  scanIpRateLimiter,
  scanUserRateLimiter,
} from "../middleware/rateLimit.middleware.js";
import {
  getActiveSession,
  getAttendanceCount,
  getCode,
  getEventAttendees,
  revokeSession,
  scan,
  startSession,
} from "../controllers/qr.controller.js";

// Mounted at /api/v1 (see server.js), so the full paths are:
//   POST /api/v1/events/:eventId/qr-sessions         start a session (organizer / admin)
//   GET  /api/v1/events/:eventId/qr-sessions/active  resume active session (organizer / admin)
//   GET  /api/v1/events/:eventId/attendance/count    live attendance count (organizer / admin)
//   GET  /api/v1/events/:eventId/attendance          attendees + points list (organizer / admin)
//   GET  /api/v1/qr-sessions/:sessionId/code         presenter screen: current + next code + live count
//   POST /api/v1/qr-sessions/:sessionId/revoke       stop a session (organizer / admin)
//   POST /api/v1/attendance/scan                     student scan (any signed-in user)
const router = express.Router();

router.use(requireAuth);

router.post(
  "/events/:eventId/qr-sessions",
  presenterSessionRateLimiter,
  startSession
);
router.get(
  "/events/:eventId/qr-sessions/active",
  presenterCodeRateLimiter,
  getActiveSession
);
router.get(
  "/events/:eventId/attendance/count",
  presenterCodeRateLimiter,
  getAttendanceCount
);
router.get("/events/:eventId/attendance", getEventAttendees);

router.get(
  "/qr-sessions/:sessionId/code",
  presenterCodeRateLimiter,
  getCode
);
router.post(
  "/qr-sessions/:sessionId/revoke",
  presenterSessionRateLimiter,
  revokeSession
);
router.post(
  "/attendance/scan",
  scanUserRateLimiter,
  scanIpRateLimiter,
  scan
);

export default router;
