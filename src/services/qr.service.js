import { randomUUID } from "node:crypto";

import { getQrConfig } from "../config/qr.config.js";
import { qrError } from "../utils/qrError.js";
import {
  counterAt,
  deriveSessionKey,
  fingerprintSessionKey,
  signCode,
  windowFor,
} from "../utils/qrToken.js";

/**
 * Lazily resolves the shared Prisma client so unit tests can inject a mock
 * without requiring generated Prisma artifacts on disk.
 */
async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

/**
 * True when the actor may manage this event: an admin, the event's creator, or
 * an organizer assigned to it. `event.organizers` must be pre-filtered to the
 * actor (see the Prisma selects below).
 * @param {{ id: string, role?: string }} actor
 * @param {{ createdById: string, organizers?: Array<unknown> }} event
 */
export function canManageEvent(actor, event) {
  if (String(actor.role ?? "").toUpperCase() === "ADMIN") return true;
  if (event.createdById === actor.id) return true;
  return Array.isArray(event.organizers) && event.organizers.length > 0;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

/**
 * Builds what the presenter screen needs for "now": the code to show, the next
 * code (so the screen can swap without a network round trip), and how long until
 * it must ask again.
 *
 * @param {{ id: string, expiresAt: Date }} session
 * @param {{ secret: string, rotationMs: number, graceMs: number, rotationSeconds: number, graceSeconds: number }} config
 * @param {Date} now
 */
export function buildCodeBundle(session, config, now) {
  const nowMs = now.getTime();
  const timing = { rotationMs: config.rotationMs, graceMs: config.graceMs };
  const key = deriveSessionKey(config.secret, session.id);

  const counter = counterAt(nowMs, config.rotationMs);
  const current = windowFor(counter, timing);

  const describe = (c, w) => ({
    payload: signCode(key, session.id, c),
    validFrom: toIso(w.validFromMs),
    rotatesAt: toIso(w.rotatesAtMs),
    acceptedUntil: toIso(w.acceptedUntilMs),
  });

  const nextWindow = windowFor(counter + 1, timing);
  const hasNext = nextWindow.validFromMs < session.expiresAt.getTime();

  return {
    serverTime: now.toISOString(),
    session: {
      id: session.id,
      eventId: session.eventId,
      expiresAt: session.expiresAt.toISOString(),
    },
    rotationSeconds: config.rotationSeconds,
    graceSeconds: config.graceSeconds,
    code: describe(counter, current),
    next: hasNext ? describe(counter + 1, nextWindow) : null,
    refreshInMs: current.rotatesAtMs - nowMs,
  };
}

/**
 * Presenter-side QR service: start, show and revoke a QR session.
 * Does NOT mark anyone present; that is the scan service.
 *
 * @param {{ getDb?: () => Promise<any>, now?: () => Date, getConfig?: () => ReturnType<typeof getQrConfig> }} [deps]
 */
export function createQrService({
  getDb = defaultGetDb,
  now = () => new Date(),
  getConfig = getQrConfig,
} = {}) {
  function requireActor(actor) {
    if (!actor?.id) throw qrError("UNAUTHENTICATED");
    return actor;
  }

  /**
   * Loads a session plus the event data needed for the permission check.
   */
  async function loadSessionForActor(db, sessionId, actor) {
    const session = await db.qrSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        eventId: true,
        expiresAt: true,
        revokedAt: true,
        event: {
          select: {
            createdById: true,
            organizers: {
              where: { userId: actor.id },
              take: 1,
              select: { userId: true },
            },
          },
        },
      },
    });

    if (!session) throw qrError("QR_SESSION_NOT_FOUND");
    if (!canManageEvent(actor, session.event)) throw qrError("FORBIDDEN");
    return session;
  }

  return {
    /**
     * Starts a QR session for a published event and returns its first code.
     * Any session still active for the event is revoked first, so the screen
     * that just started is the only live one.
     *
     * @param {string} eventId
     * @param {{ id: string, role?: string }} actor
     */
    async startSession(eventId, actor) {
      requireActor(actor);
      const db = await getDb();
      const config = getConfig();
      const currentTime = now();

      const event = await db.event.findUnique({
        where: { id: eventId },
        select: {
          id: true,
          status: true,
          endTime: true,
          attendanceClosesAt: true,
          createdById: true,
          organizers: {
            where: { userId: actor.id },
            take: 1,
            select: { userId: true },
          },
        },
      });

      if (!event) throw qrError("EVENT_NOT_FOUND");
      if (!canManageEvent(actor, event)) throw qrError("FORBIDDEN");
      if (event.status === "CANCELLED") throw qrError("EVENT_CANCELLED");
      if (event.status !== "PUBLISHED") throw qrError("EVENT_NOT_PUBLISHED");

      // The session never outlives the attendance window.
      const expiresAt = event.attendanceClosesAt ?? event.endTime;
      if (currentTime >= expiresAt) throw qrError("ATTENDANCE_CLOSED");

      // The id is generated here (not by the database) because the session key,
      // and therefore token_hash, is derived from it.
      const sessionId = randomUUID();
      const tokenHash = fingerprintSessionKey(
        deriveSessionKey(config.secret, sessionId)
      );

      const session = await db.$transaction(async (tx) => {
        await tx.qrSession.updateMany({
          where: {
            eventId,
            revokedAt: null,
            expiresAt: { gt: currentTime },
          },
          data: { revokedAt: currentTime, revokedById: actor.id },
        });

        return tx.qrSession.create({
          data: {
            id: sessionId,
            eventId,
            tokenHash,
            createdById: actor.id,
            expiresAt,
          },
          select: { id: true, eventId: true, expiresAt: true },
        });
      });

      return buildCodeBundle(session, config, currentTime);
    },

    /**
     * The code the presenter screen should show right now.
     * @param {string} sessionId
     * @param {{ id: string, role?: string }} actor
     */
    async getCurrentCode(sessionId, actor) {
      requireActor(actor);
      const db = await getDb();
      const config = getConfig();
      const currentTime = now();

      const session = await loadSessionForActor(db, sessionId, actor);
      if (session.revokedAt) throw qrError("QR_SESSION_REVOKED");
      if (session.expiresAt <= currentTime) throw qrError("QR_SESSION_EXPIRED");

      return buildCodeBundle(session, config, currentTime);
    },

    /**
     * Revokes a session immediately. Safe to call twice.
     * @param {string} sessionId
     * @param {{ id: string, role?: string }} actor
     */
    async revokeSession(sessionId, actor) {
      requireActor(actor);
      const db = await getDb();
      const currentTime = now();

      const session = await loadSessionForActor(db, sessionId, actor);

      if (session.revokedAt) {
        return {
          serverTime: currentTime.toISOString(),
          session: {
            id: session.id,
            revokedAt: session.revokedAt.toISOString(),
          },
        };
      }

      await db.qrSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: currentTime, revokedById: actor.id },
      });

      return {
        serverTime: currentTime.toISOString(),
        session: { id: session.id, revokedAt: currentTime.toISOString() },
      };
    },
  };
}

const defaultQrService = createQrService();

export const startSession = (...args) => defaultQrService.startSession(...args);
export const getCurrentCode = (...args) =>
  defaultQrService.getCurrentCode(...args);
export const revokeSession = (...args) =>
  defaultQrService.revokeSession(...args);
