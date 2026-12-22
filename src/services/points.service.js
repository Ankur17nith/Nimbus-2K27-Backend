import { HttpError } from "../utils/httpError.js";
import { canManageEvent } from "./qr.service.js";

async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

function formatLedgerEntry(row) {
  return {
    id: row.id,
    userId: row.userId ?? null,
    clubId: row.clubId ?? null,
    amount: row.amount,
    reason: String(row.reason).toLowerCase(),
    note: row.note ?? null,
    eventId: row.eventId ?? null,
    attendanceId: row.attendanceId ?? null,
    awardedById: row.awardedById ?? null,
    reversesEntryId: row.reversesEntryId ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    event: row.event ?? null,
    createdAt: row.createdAt ? row.createdAt.toISOString() : null,
  };
}

const LEDGER_ENTRY_SELECT = {
  id: true,
  userId: true,
  clubId: true,
  amount: true,
  reason: true,
  note: true,
  eventId: true,
  attendanceId: true,
  awardedById: true,
  reversesEntryId: true,
  idempotencyKey: true,
  createdAt: true,
  event: {
    select: {
      id: true,
      title: true,
    },
  },
};

/**
 * Awards event attendance points strictly once inside an active Prisma transaction.
 * Respects `points_ledger_amount_nonzero_chk` by skipping when event points <= 0.
 *
 * @param {any} tx
 * @param {{
 *   attendance: { id: string, eventId: string, markedAt: Date },
 *   userId: string,
 *   eventId: string,
 *   event?: { id?: string, title?: string, points?: number } | null,
 * }} ctx
 * @returns {Promise<{ pointsAwarded: number, ledgerEntryId: string | null }>}
 */
export async function awardAttendancePoints(tx, { attendance, userId, eventId, event }) {
  let points = event?.points;
  let title = event?.title;

  if (points === undefined || points === null) {
    const row = await tx.event.findUnique({
      where: { id: eventId },
      select: { id: true, title: true, points: true },
    });
    points = row?.points ?? 0;
    title = row?.title ?? title;
  }

  const amount = Number.isInteger(points) ? points : 0;
  if (amount <= 0) {
    return { pointsAwarded: 0, ledgerEntryId: null };
  }

  if (!tx.pointsLedger?.create) {
    return { pointsAwarded: 0, ledgerEntryId: null };
  }

  const entry = await tx.pointsLedger.create({
    data: {
      userId,
      amount,
      reason: "ATTENDANCE",
      note: title ? `Attendance: ${title}` : "Event attendance",
      eventId,
      attendanceId: attendance.id,
      idempotencyKey: `attendance:${attendance.id}`,
    },
    select: { id: true, amount: true },
  });

  return {
    pointsAwarded: entry.amount,
    ledgerEntryId: entry.id,
  };
}

/**
 * Returns the user's total points balance summed from the append-only ledger.
 *
 * @param {string} userId
 * @param {any} [client]
 * @returns {Promise<number>}
 */
export async function getUserTotalPoints(userId, client) {
  const db = client ?? (await defaultGetDb());
  const result = await db.pointsLedger.aggregate({
    where: { userId },
    _sum: { amount: true },
  });
  return result._sum.amount ?? 0;
}

/**
 * Returns the club's total points balance summed from the append-only ledger.
 *
 * @param {string} clubId
 * @param {any} [client]
 * @returns {Promise<number>}
 */
export async function getClubTotalPoints(clubId, client) {
  const db = client ?? (await defaultGetDb());
  const result = await db.pointsLedger.aggregate({
    where: { clubId },
    _sum: { amount: true },
  });
  return result._sum.amount ?? 0;
}

/**
 * Returns paginated points history entries for a user.
 *
 * @param {string} userId
 * @param {{ limit?: number, offset?: number }} [options]
 * @param {any} [client]
 */
export async function getUserPointsHistory(
  userId,
  { limit = 20, offset = 0 } = {},
  client
) {
  const db = client ?? (await defaultGetDb());
  const [items, totalPoints] = await Promise.all([
    db.pointsLedger.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      skip: offset,
      select: LEDGER_ENTRY_SELECT,
    }),
    getUserTotalPoints(userId, db),
  ]);

  return {
    totalPoints,
    items: items.map(formatLedgerEntry),
  };
}

/**
 * Returns paginated points history entries for a club.
 *
 * @param {string} clubId
 * @param {{ limit?: number, offset?: number }} [options]
 * @param {any} [client]
 */
export async function getClubPointsHistory(
  clubId,
  { limit = 20, offset = 0 } = {},
  client
) {
  const db = client ?? (await defaultGetDb());
  const club = await db.club.findUnique({
    where: { id: clubId },
    select: { id: true, name: true, isActive: true, deletedAt: true },
  });

  if (!club || !club.isActive || club.deletedAt !== null) {
    throw new HttpError(404, "Club not found");
  }

  const [items, totalPoints] = await Promise.all([
    db.pointsLedger.findMany({
      where: { clubId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      skip: offset,
      select: LEDGER_ENTRY_SELECT,
    }),
    getClubTotalPoints(clubId, db),
  ]);

  return {
    club: { id: club.id, name: club.name },
    totalPoints,
    items: items.map(formatLedgerEntry),
  };
}

/**
 * Member 8 — Points Service with injectable dependencies.
 * @param {{ getDb?: () => Promise<any> }} [deps]
 */
export function createPointsService({ getDb = defaultGetDb } = {}) {
  return {
    /**
     * Records a manual point award or correction in the append-only ledger.
     * - CORRECTION: ADMIN only
     * - MANUAL_AWARD: ADMIN, or ORGANIZER for an event they manage
     *
     * @param {{
     *   recipientType: "user" | "club",
     *   recipientId: string,
     *   amount: number,
     *   reason: "MANUAL_AWARD" | "CORRECTION",
     *   note: string,
     *   eventId?: string | null,
     *   idempotencyKey?: string | null,
     * }} input
     * @param {{ id: string, role?: string }} actor
     */
    async awardManualPoints(input, actor) {
      if (!actor?.id) throw new HttpError(401, "Authentication required");
      const actorRole = String(actor.role ?? "").toUpperCase();

      if (input.reason === "CORRECTION" && actorRole !== "ADMIN") {
        throw new HttpError(403, "Only admins can issue point corrections");
      }

      if (actorRole !== "ADMIN" && actorRole !== "ORGANIZER") {
        throw new HttpError(403, "You are not allowed to award points");
      }

      if (actorRole === "ORGANIZER" && !input.eventId) {
        throw new HttpError(
          403,
          "Organizers must specify an eventId they manage when awarding points"
        );
      }

      const db = await getDb();

      if (input.idempotencyKey) {
        const existing = await db.pointsLedger.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          select: LEDGER_ENTRY_SELECT,
        });
        if (existing) {
          return {
            entry: formatLedgerEntry(existing),
            idempotent: true,
          };
        }
      }

      if (input.eventId) {
        const event = await db.event.findUnique({
          where: { id: input.eventId },
          select: {
            id: true,
            createdById: true,
            organizers: {
              where: { userId: actor.id },
              take: 1,
              select: { userId: true },
            },
          },
        });
        if (!event) throw new HttpError(404, "Event not found");
        if (actorRole !== "ADMIN" && !canManageEvent(actor, event)) {
          throw new HttpError(403, "You are not allowed to award points for this event");
        }
      }

      if (input.recipientType === "user") {
        const user = await db.user.findUnique({
          where: { id: input.recipientId },
          select: { id: true, isActive: true, deletedAt: true },
        });
        if (!user || !user.isActive || user.deletedAt !== null) {
          throw new HttpError(404, "Recipient user not found or inactive");
        }
      } else {
        const club = await db.club.findUnique({
          where: { id: input.recipientId },
          select: { id: true, isActive: true, deletedAt: true },
        });
        if (!club || !club.isActive || club.deletedAt !== null) {
          throw new HttpError(404, "Recipient club not found or inactive");
        }
      }

      try {
        const created = await db.pointsLedger.create({
          data: {
            userId: input.recipientType === "user" ? input.recipientId : null,
            clubId: input.recipientType === "club" ? input.recipientId : null,
            amount: input.amount,
            reason: input.reason,
            note: input.note,
            eventId: input.eventId ?? null,
            awardedById: actor.id,
            idempotencyKey: input.idempotencyKey ?? null,
          },
          select: LEDGER_ENTRY_SELECT,
        });

        const totalPoints =
          input.recipientType === "user"
            ? await getUserTotalPoints(input.recipientId, db)
            : await getClubTotalPoints(input.recipientId, db);

        return {
          entry: formatLedgerEntry(created),
          totalPoints,
          idempotent: false,
        };
      } catch (err) {
        if (err?.code === "P2002" && input.idempotencyKey) {
          const existing = await db.pointsLedger.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            select: LEDGER_ENTRY_SELECT,
          });
          if (existing) {
            return {
              entry: formatLedgerEntry(existing),
              idempotent: true,
            };
          }
        }
        throw err;
      }
    },

    /**
     * Creates an append-only REVERSAL entry negating an existing ledger entry.
     * Never mutates or deletes history. ADMIN only.
     *
     * @param {string} entryId
     * @param {{ note?: string | null }} options
     * @param {{ id: string, role?: string }} actor
     */
    async reversePointsEntry(entryId, { note = null } = {}, actor) {
      if (!actor?.id) throw new HttpError(401, "Authentication required");
      if (String(actor.role ?? "").toUpperCase() !== "ADMIN") {
        throw new HttpError(403, "Only admins can reverse points entries");
      }

      const db = await getDb();
      const original = await db.pointsLedger.findUnique({
        where: { id: entryId },
        select: {
          ...LEDGER_ENTRY_SELECT,
          reversedBy: { select: { id: true } },
        },
      });

      if (!original) {
        throw new HttpError(404, "Points ledger entry not found");
      }

      if (original.reason === "REVERSAL") {
        throw new HttpError(409, "Cannot reverse a reversal entry");
      }

      if (original.reversedBy) {
        throw new HttpError(409, "This points entry has already been reversed");
      }

      try {
        const reversal = await db.pointsLedger.create({
          data: {
            userId: original.userId,
            clubId: original.clubId,
            amount: -original.amount,
            reason: "REVERSAL",
            note: note ?? `Reversal of entry ${original.id}`,
            eventId: original.eventId,
            attendanceId: original.attendanceId,
            awardedById: actor.id,
            reversesEntryId: original.id,
          },
          select: LEDGER_ENTRY_SELECT,
        });

        const totalPoints = original.userId
          ? await getUserTotalPoints(original.userId, db)
          : await getClubTotalPoints(original.clubId, db);

        return {
          reversal: formatLedgerEntry(reversal),
          reversedEntryId: original.id,
          totalPoints,
        };
      } catch (err) {
        if (err?.code === "P2002") {
          throw new HttpError(409, "This points entry has already been reversed");
        }
        throw err;
      }
    },

    getUserPointsHistory: (userId, opts) =>
      getDb().then((db) => getUserPointsHistory(userId, opts, db)),
    getClubPointsHistory: (clubId, opts) =>
      getDb().then((db) => getClubPointsHistory(clubId, opts, db)),
  };
}

const defaultPointsService = createPointsService();

export const awardManualPoints = (...args) =>
  defaultPointsService.awardManualPoints(...args);
export const reversePointsEntry = (...args) =>
  defaultPointsService.reversePointsEntry(...args);
