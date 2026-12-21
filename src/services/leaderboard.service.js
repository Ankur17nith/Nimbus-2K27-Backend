import { HttpError } from "../utils/httpError.js";

const DEFAULT_LEADERBOARD_LIMIT = 20;
const MAX_LEADERBOARD_LIMIT = 100;

async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

/**
 * Validates pagination query parameters for leaderboard endpoints.
 * @param {Record<string, unknown>} [query]
 * @returns {{ limit: number, offset: number }}
 */
export function validateLeaderboardQuery(query = {}) {
  let limit = DEFAULT_LEADERBOARD_LIMIT;
  if (query.limit !== undefined && query.limit !== "") {
    const parsed = Number(query.limit);
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_LEADERBOARD_LIMIT
    ) {
      throw new HttpError(
        400,
        `Invalid limit: expected an integer between 1 and ${MAX_LEADERBOARD_LIMIT}`
      );
    }
    limit = parsed;
  }

  let offset = 0;
  if (query.offset !== undefined && query.offset !== "") {
    const parsed = Number(query.offset);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new HttpError(
        400,
        "Invalid offset: expected a non-negative integer"
      );
    }
    offset = parsed;
  }

  return { limit, offset };
}

/**
 * Sorts and assigns standard competition ranks (1, 1, 3...) deterministically.
 * Tie-breaker: name ASC (case-insensitive), then id ASC.
 *
 * @template {{ id: string, name: string, totalPoints: number }} T
 * @param {T[]} entries
 * @returns {Array<T & { rank: number }>}
 */
export function rankEntries(entries) {
  const sorted = [...entries].sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) {
      return b.totalPoints - a.totalPoints;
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

/**
 * Creates the Leaderboard read service backed by PointsLedger (source of truth).
 * @param {{ getDb?: () => Promise<any>, now?: () => Date }} [deps]
 */
export function createLeaderboardService({
  getDb = defaultGetDb,
  now = () => new Date(),
} = {}) {
  return {
    /**
     * Students leaderboard aggregated from PointsLedger.
     * @param {{ limit?: number, offset?: number, currentUserId?: string | null }} [options]
     */
    async getStudentsLeaderboard({
      limit = DEFAULT_LEADERBOARD_LIMIT,
      offset = 0,
      currentUserId = null,
    } = {}) {
      const db = await getDb();
      const currentTime = now();

      const [users, sums] = await Promise.all([
        db.user.findMany({
          where: { isActive: true, deletedAt: null },
          select: {
            id: true,
            name: true,
            pictureUrl: true,
            studentProfile: {
              select: {
                department: true,
                yearOfStudy: true,
              },
            },
          },
        }),
        db.pointsLedger.groupBy({
          by: ["userId"],
          where: { userId: { not: null } },
          _sum: { amount: true },
        }),
      ]);

      const pointsByUser = new Map(
        sums.map((row) => [row.userId, row._sum?.amount ?? 0])
      );

      const ranked = rankEntries(
        users.map((u) => ({
          id: u.id,
          name: u.name,
          pictureUrl: u.pictureUrl ?? null,
          department: u.studentProfile?.department ?? null,
          yearOfStudy: u.studentProfile?.yearOfStudy ?? null,
          totalPoints: pointsByUser.get(u.id) ?? 0,
        }))
      );

      const pageItems = ranked.slice(offset, offset + limit);
      const myEntry = currentUserId
        ? (ranked.find((entry) => entry.id === currentUserId) ?? null)
        : null;

      return {
        serverTime: currentTime.toISOString(),
        mode: "students",
        items: pageItems,
        myRank: myEntry,
        pagination: {
          limit,
          offset,
          total: ranked.length,
          hasMore: offset + pageItems.length < ranked.length,
        },
      };
    },

    /**
     * Clubs leaderboard aggregated from PointsLedger.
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
  };
}

const defaultLeaderboardService = createLeaderboardService();

export const getStudentsLeaderboard = (...args) =>
  defaultLeaderboardService.getStudentsLeaderboard(...args);
export const getClubsLeaderboard = (...args) =>
  defaultLeaderboardService.getClubsLeaderboard(...args);
