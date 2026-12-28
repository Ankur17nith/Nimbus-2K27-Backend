import { getDb as defaultGetDb } from "../lib/db.js";
import { HttpError } from "../utils/httpError.js";
import { currentMark, lastChangeFor } from "./pointsChanges.js";
export { validateLeaderboardQuery } from "../validators/leaderboard.validator.js";

const DEFAULT_LEADERBOARD_LIMIT = 20;
const STUDENTS_BOARD_TTL_MS = 15_000;

/**
 * Sorts clubs by admin-configured rank order (tieBreakOrder ASC),
 * then name ASC, then id ASC. Assigns sequential ranks (1, 2, 3...).
 *
 * Club points are intentionally hidden and disabled — even admins rank clubs
 * manually by moving them up/down or setting their order.
 *
 * @template {{ id: string, name: string, tieBreakOrder?: number }} T
 * @param {T[]} entries
 * @returns {Array<T & { rank: number }>}
 */
export function rankEntries(entries) {
  const sorted = [...entries].sort((a, b) => {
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

  return sorted.map((entry, index) => ({
    ...entry,
    rank: index + 1,
  }));
}

function formatClubItem(club, rank) {
  return {
    rank,
    id: club.id,
    name: club.name,
    description: club.description ?? null,
    logoUrl: club.logoUrl ?? null,
  };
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
    previousOrder: row.previousOrder ?? null,
    newOrder: row.newOrder ?? null,
    note: row.note ?? null,
    createdAt: row.createdAt ? row.createdAt.toISOString() : null,
  };
}

/**
 * Makes club ranking changes run one at a time. The lock is released when the
 * transaction ends. Must be the first statement, so later reads see the previous
 * change. (Skipped for test doubles without raw SQL.)
 */
async function lockClubRanking(tx) {
  if (tx.$executeRaw) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('club-leaderboard'))`;
  }
}

const nameOrder = new Intl.Collator("en", { sensitivity: "base" });

/**
 * Adds up the ledger of every student and organizer. One statement sees one state of the
 * ledger, so a result revision cannot land in the middle.
 */
async function readStudentsBoard(db) {
  const rows = await db.$queryRaw`
    SELECT u.id AS "userId", u.name, u.picture_url AS "pictureUrl", t.*
    FROM (
      SELECT
        l.user_id,
        SUM(l.amount)::int AS "totalPoints",
        COALESCE(SUM(l.amount) FILTER (WHERE COALESCE(o.reason, l.reason) = 'attendance'), 0)::int AS "attendancePoints",
        COALESCE(SUM(l.amount) FILTER (WHERE COALESCE(o.reason, l.reason) = 'winner_bonus'), 0)::int AS "winnerPoints",
        COALESCE(SUM(l.amount) FILTER (WHERE COALESCE(o.reason, l.reason) = 'feedback'), 0)::int AS "feedbackPoints",
        COALESCE(SUM(l.amount) FILTER (WHERE COALESCE(o.reason, l.reason) = 'sign_in'), 0)::int AS "signInPoints"
      FROM points_ledger l
      LEFT JOIN points_ledger o ON o.id = l.reverses_entry_id
      GROUP BY l.user_id
      HAVING SUM(l.amount) > 0
    ) t
    JOIN users u ON u.id = t.user_id
    WHERE u.role IN ('student', 'organizer') AND u.is_active AND u.deleted_at IS NULL`;

  return rankStudents(rows.map(({ user_id: _, ...row }) => row));
}

/** Equal totals share a rank (1, 1, 3) and are listed by name, then id. */
export function rankStudents(rows) {
  const sorted = [...rows].sort(
    (a, b) =>
      b.totalPoints - a.totalPoints ||
      nameOrder.compare(a.name, b.name) ||
      a.userId.localeCompare(b.userId)
  );
  let rank = 0;
  return sorted.map((entry, index) => {
    if (index === 0 || entry.totalPoints !== sorted[index - 1].totalPoints) rank = index + 1;
    return { rank, ...entry };
  });
}

/**
 * Creates the leaderboard service (students by points, clubs by admin order).
 * Club points are not stored, returned, or editable — even by admins.
 * @param {{ getDb?: () => Promise<any>, now?: () => Date }} [deps]
 */
export function createLeaderboardService({
  getDb = defaultGetDb,
  now = () => new Date(),
} = {}) {
  let board = null;
  let loading = null;

  /**
   * The ranked list of all students, kept for a short time. At most one request reads it
   * from the database, and the others wait for that answer. A user whose own points
   * changed gets a list that was read after the change.
   */
  async function studentsBoard(userId) {
    const needed = lastChangeFor(userId);
    for (;;) {
      if (board && board.until > now().getTime() && board.mark >= needed) return board;

      if (!loading) {
        const mark = currentMark();
        const until = now().getTime() + STUDENTS_BOARD_TTL_MS;
        const read = async () => {
          const ranked = await readStudentsBoard(await getDb());
          board = { mark, until, ranked, byUser: new Map(ranked.map((e) => [e.userId, e])) };
          return board;
        };
        loading = { mark, result: read().finally(() => (loading = null)) };
      }
      const current = loading;
      if (current.mark >= needed) return current.result;
      // This one started before the change. Wait for it, then look again.
      await current.result.catch(() => {});
    }
  }

  async function loadOrderedActiveClubs(client) {
    const clubs = await client.club.findMany({
      where: { isActive: true, deletedAt: null },
      select: {
        id: true,
        name: true,
        description: true,
        logoUrl: true,
        tieBreakOrder: true,
      },
    });
    return rankEntries(clubs);
  }

  /** Saves the place of each club that moved, in one statement. */
  async function saveOrder(tx, orderedClubs) {
    const moved = orderedClubs
      .map((club, order) => ({ club, previousOrder: club.tieBreakOrder ?? 0, newOrder: order }))
      .filter((m) => m.previousOrder !== m.newOrder);
    if (moved.length > 0) {
      const ids = moved.map((m) => m.club.id);
      const orders = moved.map((m) => m.newOrder);
      await tx.$executeRaw`
        UPDATE clubs SET tie_break_order = moved.place, updated_at = now()
        FROM unnest(${ids}::uuid[], ${orders}::int[]) AS moved(id, place)
        WHERE clubs.id = moved.id`;
    }
    return moved;
  }

  async function applyOrderWithAudit(tx, orderedClubs, actor, note, buildNote) {
    const moved = await saveOrder(tx, orderedClubs);
    if (moved.length === 0) return [];
    return tx.clubLeaderboardAudit.createManyAndReturn({
      data: moved.map(({ club, previousOrder, newOrder }) => ({
        clubId: club.id,
        adminId: actor.id,
        action: "REORDER_TIED",
        previousOrder,
        newOrder,
        note: note ?? buildNote(club, previousOrder, newOrder),
      })),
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
  }

  function formatAuditSummary(a) {
    return {
      id: a.id,
      clubId: a.clubId,
      adminId: a.adminId,
      action: String(a.action).toLowerCase(),
      previousOrder: a.previousOrder,
      newOrder: a.newOrder,
      createdAt: a.createdAt ? a.createdAt.toISOString() : now().toISOString(),
    };
  }

  return {
    /**
     * Students ranked by the sum of their points ledger rows.
     * Equal totals share a rank (1, 1, 3); ties are listed by name, then id.
     * A REVERSAL counts against the bucket of the entry it reverses.
     * Other students' new points may show up to 15 seconds late, the user's own at once.
     */
    async getStudentsLeaderboard({
      limit = DEFAULT_LEADERBOARD_LIMIT,
      offset = 0,
      userId = null,
    } = {}) {
      const board = await studentsBoard(userId);
      const items = board.ranked.slice(offset, offset + limit);
      return {
        serverTime: now().toISOString(),
        mode: "students",
        items,
        me: board.byUser.get(userId) ?? null,
        pagination: {
          limit,
          offset,
          total: board.ranked.length,
          hasMore: offset + items.length < board.ranked.length,
        },
      };
    },

    /**
     * Public clubs leaderboard ordered strictly by admin rank order.
     * No points are exposed.
     * @param {{ limit?: number, offset?: number }} [options]
     */
    async getClubsLeaderboard({
      limit = DEFAULT_LEADERBOARD_LIMIT,
      offset = 0,
    } = {}) {
      const db = await getDb();
      const currentTime = now();

      const ranked = await loadOrderedActiveClubs(db);
      const pageItems = ranked
        .slice(offset, offset + limit)
        .map((c) => formatClubItem(c, c.rank));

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
     * Admin-only: adds a new club (or reactivates a removed club with the same name)
     * at the end of the ranking and records an audit entry.
     */
    async addClub(input, actor) {
      requireAdminActor(actor);
      if (input.initialPoints !== undefined || input.points !== undefined) {
        throw new HttpError(
          400,
          "Club points are disabled; clubs are ranked manually by admins"
        );
      }

      const db = await getDb();

      const result = await db.$transaction(async (tx) => {
        await lockClubRanking(tx);
        const existing = await tx.club.findUnique({
          where: { name: input.name },
          select: { id: true, isActive: true, deletedAt: true },
        });
        if (existing && existing.isActive && existing.deletedAt === null) {
          throw new HttpError(409, `Club '${input.name}' already exists`);
        }

        const activeClubs = await loadOrderedActiveClubs(tx);
        const nextOrder = activeClubs.length;
        const clubSelect = {
          id: true,
          name: true,
          description: true,
          logoUrl: true,
          tieBreakOrder: true,
        };

        const club = existing
          ? await tx.club.update({
              where: { id: existing.id },
              data: {
                description: input.description,
                logoUrl: input.logoUrl,
                tieBreakOrder: nextOrder,
                isActive: true,
                deletedAt: null,
              },
              select: clubSelect,
            })
          : await tx.club.create({
              data: {
                name: input.name,
                description: input.description,
                logoUrl: input.logoUrl,
                tieBreakOrder: nextOrder,
                isActive: true,
              },
              select: clubSelect,
            });

        const audit = await tx.clubLeaderboardAudit.create({
          data: {
            clubId: club.id,
            adminId: actor.id,
            action: "ADD_CLUB",
            newOrder: nextOrder,
            note: input.note ?? `Added club ${club.name}`,
          },
          select: {
            id: true,
            action: true,
            createdAt: true,
            adminId: true,
          },
        });

        return { club, rank: nextOrder + 1, audit };
      });

      return {
        club: formatClubItem(result.club, result.rank),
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
     * Admin-only: removes (soft-deactivates) a club from the leaderboard,
     * compacts remaining ranks, and records an audit entry.
     */
    async removeClub(clubId, { note = null } = {}, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const currentTime = now();

      const audit = await db.$transaction(async (tx) => {
        await lockClubRanking(tx);
        const club = await tx.club.findUnique({
          where: { id: clubId },
          select: { id: true, name: true, tieBreakOrder: true, isActive: true, deletedAt: true },
        });
        if (!club || !club.isActive || club.deletedAt !== null) {
          throw new HttpError(404, "Club not found");
        }

        await tx.club.update({
          where: { id: clubId },
          data: {
            isActive: false,
            deletedAt: currentTime,
          },
        });

        const removeAudit = await tx.clubLeaderboardAudit.create({
          data: {
            clubId,
            adminId: actor.id,
            action: "REMOVE_CLUB",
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

        await saveOrder(tx, await loadOrderedActiveClubs(tx));

        return removeAudit;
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
     * Admin-only: moves a single club up or down in the ranking (or to an explicit
     * 1-based position) and records audit entries for affected ranks.
     */
    async moveClub(clubId, { direction = null, steps = 1, position = null, note = null }, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const result = await db.$transaction(async (tx) => {
        await lockClubRanking(tx);
        const ordered = await loadOrderedActiveClubs(tx);
        const currentIndex = ordered.findIndex((c) => c.id === clubId);
        if (currentIndex === -1) {
          throw new HttpError(404, "Club not found");
        }

        let targetIndex;
        if (position !== null && position !== undefined) {
          targetIndex = Math.max(0, Math.min(ordered.length - 1, position - 1));
        } else if (direction === "up") {
          targetIndex = Math.max(0, currentIndex - steps);
        } else {
          targetIndex = Math.min(ordered.length - 1, currentIndex + steps);
        }

        const [moved] = ordered.splice(currentIndex, 1);
        ordered.splice(targetIndex, 0, moved);

        const audits = await applyOrderWithAudit(
          tx,
          ordered,
          actor,
          note,
          (club, prevOrder, nextOrder) =>
            `Moved ${club.name} from rank ${prevOrder + 1} to ${nextOrder + 1}`
        );

        return {
          clubId,
          previousRank: currentIndex + 1,
          newRank: targetIndex + 1,
          items: ordered.map((c, idx) => formatClubItem(c, idx + 1)),
          audits,
        };
      });

      return {
        clubId: result.clubId,
        previousRank: result.previousRank,
        newRank: result.newRank,
        items: result.items,
        audits: result.audits.map(formatAuditSummary),
      };
    },

    /**
     * Admin-only: sets explicit club ranking order and records audit entries.
     * Any active clubs omitted from `orderedClubIds` remain after them in their existing order.
     */
    async reorderClubs({ orderedClubIds, note = null }, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const result = await db.$transaction(async (tx) => {
        await lockClubRanking(tx);
        const activeClubs = await loadOrderedActiveClubs(tx);
        const byId = new Map(activeClubs.map((c) => [c.id, c]));
        for (const id of orderedClubIds) {
          if (!byId.has(id)) {
            throw new HttpError(404, `Club '${id}' not found or inactive`);
          }
        }

        const specifiedSet = new Set(orderedClubIds);
        const ordered = [
          ...orderedClubIds.map((id) => byId.get(id)),
          ...activeClubs.filter((c) => !specifiedSet.has(c.id)),
        ];

        const audits = await applyOrderWithAudit(
          tx,
          ordered,
          actor,
          note,
          (club, _prevOrder, nextOrder) =>
            `Set rank ${nextOrder + 1} for ${club.name}`
        );

        return {
          items: ordered.map((c, idx) => formatClubItem(c, idx + 1)),
          audits,
        };
      });

      return {
        updatedCount: result.audits.length,
        orderedClubIds,
        items: result.items,
        audits: result.audits.map(formatAuditSummary),
      };
    },

    /** Alias kept for backwards compatibility with callers using `reorderTiedClubs`. */
    reorderTiedClubs(input, actor) {
      return this.reorderClubs(input, actor);
    },

    /**
     * Admin-only: lists audit entries showing which admin changed the club leaderboard
     * ranking and when. Points fields and legacy point-edit entries are excluded.
     */
    async getAuditHistory({ limit = DEFAULT_LEADERBOARD_LIMIT, offset = 0 } = {}, actor) {
      requireAdminActor(actor);
      const db = await getDb();

      const items = await db.clubLeaderboardAudit.findMany({
        where: { action: { not: "EDIT_POINTS" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
        select: {
          id: true,
          clubId: true,
          adminId: true,
          action: true,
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

export const getStudentsLeaderboard = (...args) =>
  defaultLeaderboardService.getStudentsLeaderboard(...args);
