import { HttpError } from "../utils/httpError.js";
import { canManageEvent } from "./qr.service.js";

export const ATTENDANCE_POINTS = 15;
export const MINIMUM_WINNER_FLOOR = 15;
export const SOLO_CAP_RATIO = 0.75;

export const EVENT_POINT_TIERS = Object.freeze({
  SMALL: Object.freeze({ tier: "SMALL", pool: 60, soloCap: 45 }),
  STANDARD: Object.freeze({ tier: "STANDARD", pool: 120, soloCap: 90 }),
  FLAGSHIP: Object.freeze({ tier: "FLAGSHIP", pool: 180, soloCap: 135 }),
});

/**
 * Returns the pool and solo-cap configuration for an event tier.
 * @param {string} [tier]
 */
export function getTierConfig(tier = "STANDARD") {
  const key = String(tier ?? "STANDARD").trim().toUpperCase();
  return EVENT_POINT_TIERS[key] ?? EVENT_POINT_TIERS.STANDARD;
}

/**
 * Pure calculation engine for the Club Event & Workshop Point System.
 *
 * Formulas:
 * - Solo Winner (N = 1): min(P, C) where C = 75% of P
 * - Equal Winners (N >= 2): max(F, round(P / N))
 * - Ranked Winners (K ranks, r in 1..K): max(F, round(P * (K - r + 1) / [K(K + 1) / 2]))
 * - Ties in Ranked mode: slot averaging over occupied rank slots, rounded to nearest integer, floored at F
 * - Team events: every member of a winning team receives the full bonus for the team's standing
 *
 * @param {{
 *   tier?: "SMALL" | "STANDARD" | "FLAGSHIP",
 *   mode: "SOLO" | "EQUAL" | "RANKED",
 *   winners: Array<{ userIds: string[], teamName?: string | null, rank?: number | null }>,
 * }} params
 */
export function calculateWinnerBonuses({ tier = "STANDARD", mode, winners }) {
  const { pool, soloCap } = getTierConfig(tier);
  const F = MINIMUM_WINNER_FLOOR;

  if (mode === "SOLO") {
    const bonus = Math.min(pool, soloCap);
    return winners.map((entry) => ({
      ...entry,
      rank: 1,
      bonus,
    }));
  }

  if (mode === "EQUAL") {
    const n = winners.length;
    const bonus = Math.max(F, Math.round(pool / n));
    return winners.map((entry) => ({
      ...entry,
      rank: null,
      bonus,
    }));
  }

  // RANKED mode with slot-averaging for ties
  const K = winners.length;
  const denominator = (K * (K + 1)) / 2;
  const slotBonus = (slot) =>
    Math.max(F, Math.round((pool * (K - slot + 1)) / denominator));

  const byRank = new Map();
  for (const entry of winners) {
    if (!byRank.has(entry.rank)) byRank.set(entry.rank, []);
    byRank.get(entry.rank).push(entry);
  }

  const sortedRanks = [...byRank.keys()].sort((a, b) => a - b);
  const results = [];
  let currentSlot = 1;

  for (const rank of sortedRanks) {
    const group = byRank.get(rank);
    let slotSum = 0;
    for (let i = 0; i < group.length; i += 1) {
      slotSum += slotBonus(currentSlot + i);
    }
    const bonus = Math.max(F, Math.round(slotSum / group.length));
    for (const entry of group) {
      results.push({
        ...entry,
        rank,
        bonus,
      });
    }
    currentSlot += group.length;
  }

  return results;
}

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
 * Awards flat +15 attendance points strictly once inside an active Prisma transaction.
 *
 * @param {any} tx
 * @param {{
 *   attendance: { id: string, eventId: string, markedAt: Date },
 *   userId: string,
 *   eventId: string,
 *   event?: { id?: string, title?: string } | null,
 * }} ctx
 * @returns {Promise<{ pointsAwarded: number, ledgerEntryId: string | null }>}
 */
export async function awardAttendancePoints(tx, { attendance, userId, eventId, event }) {
  if (!tx.pointsLedger?.create) {
    return { pointsAwarded: 0, ledgerEntryId: null };
  }

  let title = event?.title;
  if (!title && tx.event?.findUnique) {
    const row = await tx.event.findUnique({
      where: { id: eventId },
      select: { id: true, title: true },
    });
    title = row?.title;
  }

  const entry = await tx.pointsLedger.create({
    data: {
      userId,
      amount: ATTENDANCE_POINTS,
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

function buildWinnerNote({ mode, rank, teamName, eventTitle, customNote }) {
  let label;
  if (mode === "SOLO") {
    label = "Solo winner";
  } else if (mode === "EQUAL") {
    label = "Equal winner";
  } else {
    label = `Rank ${rank} winner`;
  }
  const teamPart = teamName ? ` (${teamName})` : "";
  const base = `${label}${teamPart} — ${eventTitle}`;
  return customNote ? `${base}: ${customNote}` : base;
}

/**
 * Member 8 — Points Service with injectable dependencies.
 * Implements the Club Event & Workshop Point System.
 * @param {{ getDb?: () => Promise<any> }} [deps]
 */
export function createPointsService({ getDb = defaultGetDb } = {}) {
  async function loadAndValidateForResults(db, eventId, winners, actor) {
    if (!actor?.id) throw new HttpError(401, "Authentication required");
    const actorRole = String(actor.role ?? "").toUpperCase();
    if (actorRole !== "ADMIN" && actorRole !== "ORGANIZER") {
      throw new HttpError(403, "Only admins or organizers can declare event results");
    }

    const event = await db.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        title: true,
        status: true,
        pointTier: true,
        createdById: true,
        organizers: {
          where: { userId: actor.id },
          take: 1,
          select: { userId: true },
        },
      },
    });

    if (!event) {
      throw new HttpError(404, "Event not found");
    }

    if (actorRole !== "ADMIN" && !canManageEvent(actor, event)) {
      throw new HttpError(403, "You are not allowed to declare results for this event");
    }

    if (event.status !== "PUBLISHED") {
      throw new HttpError(
        409,
        `Cannot declare results for an event with status '${String(event.status).toLowerCase()}'`
      );
    }

    // Verify all winning users exist and are active.
    const allUserIds = winners.flatMap((w) => w.userIds);
    const users = await db.user.findMany({
      where: { id: { in: allUserIds } },
      select: { id: true, name: true, isActive: true, deletedAt: true },
    });
    const activeById = new Map(
      users
        .filter((u) => u.isActive && u.deletedAt === null)
        .map((u) => [u.id, u])
    );
    for (const userId of allUserIds) {
      if (!activeById.has(userId)) {
        throw new HttpError(404, `Winner user '${userId}' not found or inactive`);
      }
    }

    return event;
  }

  return {
    /**
     * Declares event results and credits computed winner bonuses into the ledger.
     * Rejects if active (unreversed) WINNER_BONUS entries already exist for the event.
     *
     * @param {string} eventId
     * @param {ReturnType<import("../validators/points.validator.js").validateDeclareResultsBody>} input
     * @param {{ id: string, role?: string }} actor
     */
    async declareEventResults(eventId, input, actor) {
      const db = await getDb();
      const event = await loadAndValidateForResults(db, eventId, input.winners, actor);

      const existingBonuses = await db.pointsLedger.findMany({
        where: {
          eventId,
          reason: "WINNER_BONUS",
          reversedBy: null,
        },
        select: { id: true },
      });

      if (existingBonuses.length > 0) {
        throw new HttpError(
          409,
          "Results have already been declared for this event; use PUT to revise results"
        );
      }

      const calculated = calculateWinnerBonuses({
        tier: event.pointTier ?? "STANDARD",
        mode: input.mode,
        winners: input.winners,
      });

      const entries = await db.$transaction(async (tx) => {
        const created = [];
        for (const item of calculated) {
          const note = buildWinnerNote({
            mode: input.mode,
            rank: item.rank,
            teamName: item.teamName,
            eventTitle: event.title,
            customNote: input.note,
          });
          for (const userId of item.userIds) {
            const row = await tx.pointsLedger.create({
              data: {
                userId,
                amount: item.bonus,
                reason: "WINNER_BONUS",
                note,
                eventId: event.id,
                awardedById: actor.id,
                ...(input.idempotencyKey
                  ? { idempotencyKey: `${input.idempotencyKey}:${userId}` }
                  : {}),
              },
              select: LEDGER_ENTRY_SELECT,
            });
            created.push(formatLedgerEntry(row));
          }
        }
        return created;
      });

      return {
        eventId: event.id,
        tier: String(event.pointTier ?? "STANDARD").toLowerCase(),
        mode: input.mode.toLowerCase(),
        awardsCount: entries.length,
        entries,
      };
    },

    /**
     * Revises previously declared event results by appending REVERSAL entries for
     * active WINNER_BONUS entries and recording the new results atomically.
     * Attendance points are never affected.
     *
     * @param {string} eventId
     * @param {ReturnType<import("../validators/points.validator.js").validateDeclareResultsBody>} input
     * @param {{ id: string, role?: string }} actor
     */
    async reviseEventResults(eventId, input, actor) {
      const db = await getDb();
      const event = await loadAndValidateForResults(db, eventId, input.winners, actor);

      const calculated = calculateWinnerBonuses({
        tier: event.pointTier ?? "STANDARD",
        mode: input.mode,
        winners: input.winners,
      });

      const result = await db.$transaction(async (tx) => {
        const activeBonuses = await tx.pointsLedger.findMany({
          where: {
            eventId,
            reason: "WINNER_BONUS",
            reversedBy: null,
          },
          select: LEDGER_ENTRY_SELECT,
        });

        const reversals = [];
        for (const original of activeBonuses) {
          const rev = await tx.pointsLedger.create({
            data: {
              userId: original.userId,
              clubId: original.clubId,
              amount: -original.amount,
              reason: "REVERSAL",
              note: input.note
                ? `Result revision: ${input.note}`
                : `Result revision for event ${event.title}`,
              eventId: original.eventId,
              awardedById: actor.id,
              reversesEntryId: original.id,
            },
            select: LEDGER_ENTRY_SELECT,
          });
          reversals.push(formatLedgerEntry(rev));
        }

        const entries = [];
        for (const item of calculated) {
          const note = buildWinnerNote({
            mode: input.mode,
            rank: item.rank,
            teamName: item.teamName,
            eventTitle: event.title,
            customNote: input.note,
          });
          for (const userId of item.userIds) {
            const row = await tx.pointsLedger.create({
              data: {
                userId,
                amount: item.bonus,
                reason: "WINNER_BONUS",
                note,
                eventId: event.id,
                awardedById: actor.id,
              },
              select: LEDGER_ENTRY_SELECT,
            });
            entries.push(formatLedgerEntry(row));
          }
        }

        return { reversals, entries };
      });

      return {
        eventId: event.id,
        tier: String(event.pointTier ?? "STANDARD").toLowerCase(),
        mode: input.mode.toLowerCase(),
        reversedCount: result.reversals.length,
        awardsCount: result.entries.length,
        entries: result.entries,
      };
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

export const declareEventResults = (...args) =>
  defaultPointsService.declareEventResults(...args);
export const reviseEventResults = (...args) =>
  defaultPointsService.reviseEventResults(...args);
export const reversePointsEntry = (...args) =>
  defaultPointsService.reversePointsEntry(...args);
