import { getDb as defaultGetDb } from "../lib/db.js";
import { getQrConfig } from "../config/qr.config.js";
import { qrError } from "../utils/qrError.js";
import { hashDeviceId, verifyCode } from "../utils/qrToken.js";
import { awardAttendancePoints, getUserTotalPoints } from "./points.service.js";
import { pointsChanged } from "./pointsChanges.js";

/**
 * Finds out which unique rule refused the attendance. The user comes first: the same
 * student who scans again on the same phone breaks both rules, and has simply checked in.
 */
async function resolveUniqueConflictError(db, { eventId, userId, deviceHash }) {
  const sameUser = await findAttendance(db, eventId, userId);
  if (sameUser) return qrError("ALREADY_MARKED");

  if (deviceHash && db.attendance?.findFirst) {
    const sameDevice = await db.attendance.findFirst({
      where: { eventId, deviceHash },
      select: { id: true },
    });
    if (sameDevice) return qrError("DEVICE_ALREADY_USED");
  }

  return qrError("ALREADY_MARKED");
}

function findAttendance(db, eventId, userId) {
  return db.attendance.findUnique({
    where: { eventId_userId: { eventId, userId } },
    select: { id: true },
  });
}

/** Read after the check-in is saved, so that is never undone or reported as failed. */
async function readTotalPoints(db, userId) {
  if (!db.pointsLedger?.aggregate) return undefined;
  try {
    return await getUserTotalPoints(userId, db);
  } catch (err) {
    console.error("Reading the total points failed:", err.message);
    return undefined;
  }
}

/**
 * Scan-side service: validates a scanned QR payload, enforces single attendance
 * per user and per device (when deviceId is supplied), and awards event points
 * atomically inside the same database transaction.
 *
 * Check order (the first failure wins):
 *   1. user / required device check -> UNAUTHENTICATED / DEVICE_ID_REQUIRED
 *   2. payload integrity            -> INVALID_QR
 *   3. code time window + grace     -> QR_CODE_EXPIRED
 *   4. active user status           -> UNAUTHENTICATED / USER_INACTIVE
 *   5. session exists               -> INVALID_QR
 *   6. session revoked / ended      -> QR_SESSION_REVOKED / QR_SESSION_EXPIRED
 *   7. session is for another event -> WRONG_EVENT (only when eventId is sent)
 *   8. event cancelled / unpublished-> EVENT_CANCELLED / EVENT_NOT_PUBLISHED
 *   9. attendance window            -> ATTENDANCE_NOT_OPEN_YET / ATTENDANCE_CLOSED
 *                                      (ALREADY_MARKED for a student who is checked in)
 *  10. atomic insert + points award. The unique constraints answer the rest:
 *      already marked               -> ALREADY_MARKED
 *      phone used by someone else   -> DEVICE_ALREADY_USED
 *
 * @param {{
 *   getDb?: () => Promise<any>,
 *   now?: () => Date,
 *   getConfig?: () => ReturnType<typeof getQrConfig>,
 *   onAttendanceRecorded?: (tx: any, ctx: { attendance: any, userId: string, eventId: string, event?: any }) => Promise<any>,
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
     * @param {{ payload: string, userId: string | null | undefined, deviceId?: string | null, eventId?: string | null, accountChecked?: boolean }} input
     * `eventId` is the event the student opened; leave it out to accept any event's code.
     * `accountChecked` says that requireAuth has just looked up this account.
     */
    async scan({ payload, userId, deviceId = null, eventId = null, accountChecked = false }) {
      if (!userId) throw qrError("UNAUTHENTICATED");

      const config = getConfig();
      if (config.requireDeviceId && !deviceId) {
        throw qrError("DEVICE_ID_REQUIRED");
      }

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

      if (!accountChecked && db.user?.findUnique) {
        const user = await db.user.findUnique({
          where: { id: userId },
          select: { id: true, isActive: true, deletedAt: true },
        });
        if (!user) throw qrError("UNAUTHENTICATED");
        if (!user.isActive || user.deletedAt !== null) {
          throw qrError("USER_INACTIVE");
        }
      }

      const session = await db.qrSession.findUnique({
        where: { id: verified.sessionId },
        select: {
          id: true,
          eventId: true,
          expiresAt: true,
          revokedAt: true,
          event: {
            select: {
              id: true,
              title: true,
              pointTier: true,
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

      if (eventId && eventId !== session.eventId) throw qrError("WRONG_EVENT");

      const { event } = session;
      if (event.status === "CANCELLED") throw qrError("EVENT_CANCELLED");
      if (event.status !== "PUBLISHED") throw qrError("EVENT_NOT_PUBLISHED");

      const opensAt = event.attendanceOpensAt ?? event.startTime;
      const closesAt = event.attendanceClosesAt ?? event.endTime;
      if (currentTime < opensAt || currentTime > closesAt) {
        if (await findAttendance(db, session.eventId, userId)) throw qrError("ALREADY_MARKED");
        throw qrError(currentTime < opensAt ? "ATTENDANCE_NOT_OPEN_YET" : "ATTENDANCE_CLOSED");
      }

      const deviceHash = deviceId
        ? hashDeviceId(config.secret, deviceId)
        : null;

      try {
        const result = await db.$transaction(async (tx) => {
          const created = await tx.attendance.create({
            data: {
              eventId: session.eventId,
              userId,
              qrSessionId: session.id,
              ...(deviceHash ? { deviceHash } : {}),
            },
            select: { id: true, eventId: true, markedAt: true },
          });

          let pointsAwarded = 0;
          if (onAttendanceRecorded) {
            const hookResult = await onAttendanceRecorded(tx, {
              attendance: created,
              userId,
              eventId: session.eventId,
              event,
            });
            if (hookResult && typeof hookResult.pointsAwarded === "number") {
              pointsAwarded = hookResult.pointsAwarded;
            }
          }

          return { created, pointsAwarded };
        });
        pointsChanged(userId);
        const totalPoints = await readTotalPoints(db, userId);

        return {
          serverTime: currentTime.toISOString(),
          attendance: {
            id: result.created.id,
            eventId: result.created.eventId,
            markedAt: result.created.markedAt.toISOString(),
          },
          pointsAwarded: result.pointsAwarded,
          ...(totalPoints !== undefined ? { totalPoints } : {}),
        };
      } catch (err) {
        if (err && err.code === "P2002") {
          throw await resolveUniqueConflictError(db, {
            eventId: session.eventId,
            userId,
            deviceHash,
          });
        }
        throw err;
      }
    },
  };
}

const defaultQrScanService = createQrScanService({
  onAttendanceRecorded: awardAttendancePoints,
});

export const scan = (...args) => defaultQrScanService.scan(...args);
