import { getQrConfig } from "../config/qr.config.js";
import { qrError } from "../utils/qrError.js";
import { verifyCode } from "../utils/qrToken.js";

/**
 * Lazily resolves the shared Prisma client so unit tests can inject a mock
 * without requiring generated Prisma artifacts on disk.
 */
async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

/**
 * Scan-side service: validates a scanned QR payload and records attendance.
 *
 * Check order (the first failure wins):
 *   1. payload integrity            -> INVALID_QR
 *   2. code time window + grace     -> QR_CODE_EXPIRED
 *   3. session exists               -> INVALID_QR
 *   4. session revoked / ended      -> QR_SESSION_REVOKED / QR_SESSION_EXPIRED
 *   5. event cancelled / unpublished-> EVENT_CANCELLED / EVENT_NOT_PUBLISHED
 *   6. already marked               -> ALREADY_MARKED
 *   7. attendance window            -> ATTENDANCE_NOT_OPEN_YET / ATTENDANCE_CLOSED
 *   8. insert (unique(event,user) is the final guard against races)
 *
 * The student is always taken from the authenticated session, never from the
 * request body. Every time comparison uses the server clock.
 *
 * `onAttendanceRecorded(tx, { attendance, userId, eventId })` runs inside the
 * same database transaction as the insert. Member 8's points award plugs in
 * here so attendance and points succeed or fail together.
 *
 * @param {{
 *   getDb?: () => Promise<any>,
 *   now?: () => Date,
 *   getConfig?: () => ReturnType<typeof getQrConfig>,
 *   onAttendanceRecorded?: (tx: any, ctx: { attendance: any, userId: string, eventId: string }) => Promise<void>,
 * }} [deps]
 */
export function createQrScanService({
  getDb = defaultGetDb,
  now = () => new Date(),
  getConfig = getQrConfig,
  onAttendanceRecorded,
} = {}) {
  return {
    /**
     * @param {{ payload: string, userId: string | null | undefined }} input
     */
    async scan({ payload, userId }) {
      if (!userId) throw qrError("UNAUTHENTICATED");

      const config = getConfig();
      const currentTime = now();

      const verified = verifyCode({
        secret: config.secret,
        payload,
        nowMs: currentTime.getTime(),
        rotationMs: config.rotationMs,
        graceMs: config.graceMs,
      });

      if (!verified.ok) {
        throw qrError(
          verified.reason === "EXPIRED" ? "QR_CODE_EXPIRED" : "INVALID_QR"
        );
      }

      const db = await getDb();

      const session = await db.qrSession.findUnique({
        where: { id: verified.sessionId },
        select: {
          id: true,
          eventId: true,
          expiresAt: true,
          revokedAt: true,
          event: {
            select: {
              status: true,
              startTime: true,
              endTime: true,
              attendanceOpensAt: true,
              attendanceClosesAt: true,
            },
          },
        },
      });

      if (!session) throw qrError("INVALID_QR");
      if (session.revokedAt) throw qrError("QR_SESSION_REVOKED");
      if (session.expiresAt <= currentTime) throw qrError("QR_SESSION_EXPIRED");

      const { event } = session;
      if (event.status === "CANCELLED") throw qrError("EVENT_CANCELLED");
      if (event.status !== "PUBLISHED") throw qrError("EVENT_NOT_PUBLISHED");

      const existing = await db.attendance.findUnique({
        where: { eventId_userId: { eventId: session.eventId, userId } },
        select: { id: true },
      });
      if (existing) throw qrError("ALREADY_MARKED");

      const opensAt = event.attendanceOpensAt ?? event.startTime;
      const closesAt = event.attendanceClosesAt ?? event.endTime;
      if (currentTime < opensAt) throw qrError("ATTENDANCE_NOT_OPEN_YET");
      if (currentTime > closesAt) throw qrError("ATTENDANCE_CLOSED");

      try {
        const attendance = await db.$transaction(async (tx) => {
          const created = await tx.attendance.create({
            data: {
              eventId: session.eventId,
              userId,
              qrSessionId: session.id,
            },
            select: { id: true, eventId: true, markedAt: true },
          });

          if (onAttendanceRecorded) {
            await onAttendanceRecorded(tx, {
              attendance: created,
              userId,
              eventId: session.eventId,
            });
          }

          return created;
        });

        return {
          serverTime: currentTime.toISOString(),
          attendance: {
            id: attendance.id,
            eventId: attendance.eventId,
            markedAt: attendance.markedAt.toISOString(),
          },
        };
      } catch (err) {
        // Two scans raced past the check above; the database unique constraint
        // on (event_id, user_id) decided. Prisma reports it as P2002.
        if (err && err.code === "P2002") throw qrError("ALREADY_MARKED");
        throw err;
      }
    },
  };
}

const defaultQrScanService = createQrScanService();

export const scan = (...args) => defaultQrScanService.scan(...args);
