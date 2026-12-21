import * as defaultQrService from "../services/qr.service.js";
import * as defaultQrScanService from "../services/qrScan.service.js";
import { QrError, qrError } from "../utils/qrError.js";
import {
  validateScanBody,
  validateUuidParam,
} from "../validators/qr.validator.js";

/**
 * Creates the QR HTTP controller with injectable service layers.
 *
 * `req.user` ({ id, role }) is expected from Member 3's auth middleware.
 *
 * QR errors are answered here with the extra stable `code` field Flutter needs:
 *   { "success": false, "code": "QR_CODE_EXPIRED", "message": "..." }
 * Anything else is passed to the shared error middleware untouched.
 *
 * @param {{
 *   qrService?: Pick<typeof defaultQrService, "startSession" | "getCurrentCode" | "revokeSession">,
 *   qrScanService?: Pick<typeof defaultQrScanService, "scan">,
 * }} [deps]
 */
export function createQrController({
  qrService = defaultQrService,
  qrScanService = defaultQrScanService,
} = {}) {
  function requireUser(req) {
    if (!req.user?.id) throw qrError("UNAUTHENTICATED");
    return req.user;
  }

  /** Wraps an async handler with the shared error handling. */
  function handle(fn) {
    return async (req, res, next) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof QrError) {
          res.status(err.statusCode).json({
            success: false,
            code: err.code,
            message: err.message,
          });
          return;
        }
        next(err);
      }
    };
  }

  /** QR codes must never be cached by the app, a proxy or the browser. */
  function noStore(res) {
    res.set("Cache-Control", "no-store");
  }

  return {
    /**
     * POST /api/v1/events/:eventId/qr-sessions
     * Starts a session and returns its first code.
     */
    startSession: handle(async (req, res) => {
      const actor = requireUser(req);
      const eventId = validateUuidParam(req.params?.eventId, "eventId");
      const data = await qrService.startSession(eventId, actor);

      noStore(res);
      res.status(201).json({ success: true, data });
    }),

    /**
     * GET /api/v1/qr-sessions/:sessionId/code
     * The code the presenter screen should show now (plus the next one).
     */
    getCode: handle(async (req, res) => {
      const actor = requireUser(req);
      const sessionId = validateUuidParam(req.params?.sessionId, "sessionId");
      const data = await qrService.getCurrentCode(sessionId, actor);

      noStore(res);
      res.status(200).json({ success: true, data });
    }),

    /**
     * POST /api/v1/qr-sessions/:sessionId/revoke
     */
    revokeSession: handle(async (req, res) => {
      const actor = requireUser(req);
      const sessionId = validateUuidParam(req.params?.sessionId, "sessionId");
      const data = await qrService.revokeSession(sessionId, actor);

      noStore(res);
      res.status(200).json({ success: true, data });
    }),

    /**
     * POST /api/v1/attendance/scan   body: { "payload": "<scanned QR text>" }
     * Student identity comes from req.user, never from the body.
     */
    scan: handle(async (req, res) => {
      const user = requireUser(req);
      const { payload } = validateScanBody(req.body);
      const data = await qrScanService.scan({ payload, userId: user.id });

      noStore(res);
      res.status(201).json({ success: true, data });
    }),
  };
}

const defaultController = createQrController();

export const startSession = defaultController.startSession;
export const getCode = defaultController.getCode;
export const revokeSession = defaultController.revokeSession;
export const scan = defaultController.scan;
