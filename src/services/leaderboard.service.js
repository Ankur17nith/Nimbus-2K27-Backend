import { HttpError } from "../utils/httpError.js";
export { validateLeaderboardQuery } from "../validators/leaderboard.validator.js";

const DEFAULT_LEADERBOARD_LIMIT = 20;

async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

/**
 * Sorts clubs by totalPoints DESC, then admin-configured tieBreakOrder ASC,
 * then name ASC, then id ASC. Assigns standard competition ranks (1, 1, 3...).
 *
 * @template {{ id: string, name: string, totalPoints: number, tieBreakOrder?: number }} T
 * @param {T[]} entries
 * @returns {Array<T & { rank: number }>}
 */
export function rankEntries(entries) {
  const sorted = [...entries].sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) {
      return b.totalPoints - a.totalPoints;
    }
    const orderA = a.tieBreakOrder ?? 0;
    const orderB = b.tieBreakOrder ?? 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    const nameCmp = String(a.name ?? "").localeCompare(String(b.name ?? ""), "en", {
      sensitivity: "base",
    });
    if (nameCmp !== 0) return nameCmp;
    return String(a.id).localeCompare(String(b.id));
  });

  let currentRank = 0;
  let lastPoints = null;

  return sorted.map((entry, index) => {
    if (lastPoints === null || entry.totalPoints !== lastPoints) {
      currentRank = index + 1;
      lastPoints = entry.totalPoints;
    }
    return {
      ...entry,
      rank: currentRank,
    };
  });
}

function requireAdminActor(actor) {
  if (!actor?.id) {
    throw new HttpError(401, "Authentication required");
  }
  if (String(actor.role ?? "").toUpperCase() !== "ADMIN") {
    throw new HttpError(403, "Only admins can modify the club leaderboard");
  }
}

function formatAuditEntry(row) {
  return {
    id: row.id,
    clubId: row.clubId,
    clubName: row.club?.name ?? null,
    adminId: row.adminId,
    admin: row.admin
      ? {
          id: row.admin.id,
          name: row.admin.name,
          email: row.admin.email,
        }
      : null,
    action: String(row.action).toLowerCase(),
    previousPoints: row.previousPoints ?? null,
    newPoints: row.newPoints ?? null,
    previousOrder: row.previousOrder ?? null,
    newOrder: row.newOrder ?? null,
    note: row.note ?? null,
    createdAt: row.createdAt ? row.createdAt.toISOString() : null,
  };
}

/**
 * Creates the Club Leaderboard service (the only leaderboard in the app).
 * @param {{ getDb?: () => Promise<any>, now?: () => Date }} [deps]
 */
export function createLeaderboardService({
  getDb = defaultGetDb,
  now = () => new Date(),
} = {}) {
  async function getClubPointsSum(db, clubId) {
    const res = await db.pointsLedger.aggregate({
      where: { clubId },
      _sum: { amount: true },
    });
    return res._sum?.amount ?? 0;
  }

  return {
    /**
     * Clubs leaderboard aggregated from PointsLedger, ordered by points and tieBreakOrder.
     * @param {{ limit?: number, offset?: number }} [options]
     */
    async getClubsLeaderboard({
      limit = DEFAULT_LEADERBOARD_LIMIT,
      offset = 0,
    } = {}) {
      const db = await getDb();
      const currentTime = now();

      const [clubs, sums] = await Promise.all([
        db.club.findMany({
          where: { isActive: true, deletedAt: null },
          select: {
            id: true,
            name: true,
            logoUrl: true,
            tieBreakOrder: true,
          },
        }),
        db.pointsLedger.groupBy({
          by: ["clubId"],
          where: { clubId: { not: null } },
          _sum: { amount: true },
        }),
      ]);

      const pointsByClub = new Map(
        sums.map((row) => [row.clubId, row._sum?.amount ?? 0])
      );

      const ranked = rankEntries(
        clubs.map((c) => ({
          id: c.id,
          name: c.name,
          logoUrl: c.logoUrl ?? null,
          tieBreakOrder: c.tieBreakOrder ?? 0,
          totalPoints: pointsByClub.get(c.id) ?? 0,
        }))
      );

      const pageItems = ranked.slice(offset, offset + limit);

      return {
        serverTime: currentTime.toISOString(),
        mode: "clubs",
        items: pageItems,
        pagination: {
          limit,
          offset,
          total: ranked.length,
          hasMore: offset + pageItems.length < ranked.length,
        },
      };
    },

    /**
     * Admin-only: adds a new club to the leaderboard (with optional initial points)
     * and records an audit entry.
     */
    async addClub(input, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const existing = await db.club.findUnique({
        where: { name: input.name },
        select: { id: true, isActive: true, deletedAt: true },
      });
      if (existing && existing.isActive && existing.deletedAt === null) {
        throw new HttpError(409, `Club '${input.name}' already exists`);
      }

      const result = await db.$transaction(async (tx) => {
        const club = await tx.club.create({
          data: {
            name: input.name,
            description: input.description,
            logoUrl: input.logoUrl,
            tieBreakOrder: 0,
            isActive: true,
          },
          select: {
            id: true,
            name: true,
            description: true,
            logoUrl: true,
            tieBreakOrder: true,
          },
        });

        if (input.initialPoints > 0) {
          await tx.pointsLedger.create({
            data: {
              clubId: club.id,
              amount: input.initialPoints,
              reason: "CORRECTION",
              note: input.note ?? `Initial club points for ${club.name}`,
              awardedById: actor.id,
            },
          });
        }

        const audit = await tx.clubLeaderboardAudit.create({
          data: {
            clubId: club.id,
            adminId: actor.id,
            action: "ADD_CLUB",
            previousPoints: 0,
            newPoints: input.initialPoints,
            newOrder: 0,
            note: input.note ?? `Added club ${club.name}`,
          },
          select: {
            id: true,
            action: true,
            createdAt: true,
            adminId: true,
          },
        });

        return { club, audit };
      });

      return {
        club: {
          ...result.club,
          totalPoints: input.initialPoints,
        },
        audit: {
          id: result.audit.id,
          adminId: result.audit.adminId,
          action: String(result.audit.action).toLowerCase(),
          createdAt: result.audit.createdAt
            ? result.audit.createdAt.toISOString()
            : now().toISOString(),
        },
      };
    },

    /**
     * Admin-only: removes (soft-deactivates) a club from the leaderboard
     * and records an audit entry.
     */
    async removeClub(clubId, { note = null } = {}, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const club = await db.club.findUnique({
        where: { id: clubId },
        select: { id: true, name: true, tieBreakOrder: true, isActive: true, deletedAt: true },
      });
      if (!club || !club.isActive || club.deletedAt !== null) {
        throw new HttpError(404, "Club not found");
      }

      const currentTime = now();
      const previousPoints = await getClubPointsSum(db, clubId);

      const audit = await db.$transaction(async (tx) => {
        await tx.club.update({
          where: { id: clubId },
          data: {
            isActive: false,
            deletedAt: currentTime,
          },
        });

        return tx.clubLeaderboardAudit.create({
          data: {
            clubId,
            adminId: actor.id,
            action: "REMOVE_CLUB",
            previousPoints,
            previousOrder: club.tieBreakOrder ?? 0,
            note: note ?? `Removed club ${club.name}`,
          },
          select: {
            id: true,
            action: true,
            createdAt: true,
            adminId: true,
          },
        });
      });

      return {
        removed: true,
        clubId,
        audit: {
          id: audit.id,
          adminId: audit.adminId,
          action: String(audit.action).toLowerCase(),
          createdAt: audit.createdAt
            ? audit.createdAt.toISOString()
            : currentTime.toISOString(),
        },
      };
    },

    /**
     * Admin-only: sets a club's points to a specific total by appending a delta
     * entry to PointsLedger and recording an audit entry.
     */
    async editClubPoints(clubId, { points, note = null }, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const club = await db.club.findUnique({
        where: { id: clubId },
        select: { id: true, name: true, isActive: true, deletedAt: true },
      });
      if (!club || !club.isActive || club.deletedAt !== null) {
        throw new HttpError(404, "Club not found");
      }

      const result = await db.$transaction(async (tx) => {
        const previousPoints = await getClubPointsSum(tx, clubId);
        const delta = points - previousPoints;

        if (delta !== 0) {
          await tx.pointsLedger.create({
            data: {
              clubId,
              amount: delta,
              reason: "CORRECTION",
              note: note ?? `Admin leaderboard points adjustment (${previousPoints} -> ${points})`,
              awardedById: actor.id,
            },
          });
        }

        const audit = await tx.clubLeaderboardAudit.create({
          data: {
            clubId,
            adminId: actor.id,
            action: "EDIT_POINTS",
            previousPoints,
            newPoints: points,
            note: note ?? `Updated points from ${previousPoints} to ${points}`,
          },
          select: {
            id: true,
            action: true,
            previousPoints: true,
            newPoints: true,
            createdAt: true,
            adminId: true,
          },
        });

        return { previousPoints, audit };
      });

      return {
        clubId,
        previousPoints: result.previousPoints,
        totalPoints: points,
        audit: {
          id: result.audit.id,
          adminId: result.audit.adminId,
          action: String(result.audit.action).toLowerCase(),
          createdAt: result.audit.createdAt
            ? result.audit.createdAt.toISOString()
            : now().toISOString(),
        },
      };
    },

    /**
     * Admin-only: sets manual tie-break order for tied clubs and records audit entries.
     */
    async reorderTiedClubs({ orderedClubIds, note = null }, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const clubs = await db.club.findMany({
        where: {
          id: { in: orderedClubIds },
          isActive: true,
          deletedAt: null,
        },
        select: { id: true, name: true, tieBreakOrder: true },
      });

      const byId = new Map(clubs.map((c) => [c.id, c]));
      for (const id of orderedClubIds) {
        if (!byId.has(id)) {
          throw new HttpError(404, `Club '${id}' not found or inactive`);
        }
      }

      const audits = await db.$transaction(async (tx) => {
        const created = [];
        for (let i = 0; i < orderedClubIds.length; i += 1) {
          const clubId = orderedClubIds[i];
          const club = byId.get(clubId);
          const previousOrder = club.tieBreakOrder ?? 0;
          const newOrder = i;

          await tx.club.update({
            where: { id: clubId },
            data: { tieBreakOrder: newOrder },
          });

          const audit = await tx.clubLeaderboardAudit.create({
            data: {
              clubId,
              adminId: actor.id,
              action: "REORDER_TIED",
              previousOrder,
              newOrder,
              note: note ?? `Set tie-break order to ${newOrder} for ${club.name}`,
            },
            select: {
              id: true,
              clubId: true,
              adminId: true,
              action: true,
              previousOrder: true,
              newOrder: true,
              createdAt: true,
            },
          });
          created.push(audit);
        }
        return created;
      });

      return {
        updatedCount: audits.length,
        orderedClubIds,
        audits: audits.map((a) => ({
          id: a.id,
          clubId: a.clubId,
          adminId: a.adminId,
          action: String(a.action).toLowerCase(),
          previousOrder: a.previousOrder,
          newOrder: a.newOrder,
          createdAt: a.createdAt ? a.createdAt.toISOString() : now().toISOString(),
        })),
      };
    },

    /**
     * Admin-only: lists audit entries showing which admin changed the club leaderboard and when.
     */
    async getAuditHistory({ limit = DEFAULT_LEADERBOARD_LIMIT, offset = 0 } = {}, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const items = await db.clubLeaderboardAudit.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
        select: {
          id: true,
          clubId: true,
          adminId: true,
          action: true,
          previousPoints: true,
          newPoints: true,
          previousOrder: true,
          newOrder: true,
          note: true,
          createdAt: true,
          club: { select: { name: true } },
          admin: { select: { id: true, name: true, email: true } },
        },
      });

      return {
        items: items.map(formatAuditEntry),
      };
    },
  };
}

const defaultLeaderboardService = createLeaderboardService();

export const getClubsLeaderboard = (...args) =>
  defaultLeaderboardService.getClubsLeaderboard(...args);
