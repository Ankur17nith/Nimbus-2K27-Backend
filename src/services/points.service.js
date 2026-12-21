async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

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
      select: {
        id: true,
        amount: true,
        reason: true,
        note: true,
        eventId: true,
        attendanceId: true,
        createdAt: true,
        event: {
          select: {
            id: true,
            title: true,
          },
        },
      },
    }),
    getUserTotalPoints(userId, db),
  ]);

  return {
    totalPoints,
    items: items.map((row) => ({
      id: row.id,
      amount: row.amount,
      reason: row.reason.toLowerCase(),
      note: row.note,
      eventId: row.eventId,
      attendanceId: row.attendanceId,
      event: row.event,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
