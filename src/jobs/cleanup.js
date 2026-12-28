import { getDb } from "../lib/db.js";

const DAY_MS = 24 * 60 * 60_000;
const FIRST_RUN_MS = 60_000;
const KEEP_REVOKED_MS = 7 * DAY_MS;

/**
 * Deletes sign-in data that nobody can use any more. Revoked refresh tokens stay for a
 * week, because the reuse of a rotated one ends every session of that account.
 *
 * @param {any} db
 * @param {Date} [now]
 */
export async function deleteExpiredSignInData(db, now = new Date()) {
  const tokens = await db.refreshToken.deleteMany({
    where: {
      OR: [
        { expiresAt: { lt: now } },
        { revokedAt: { lt: new Date(now.getTime() - KEEP_REVOKED_MS) } },
      ],
    },
  });
  // A used code still counts towards the hourly send limit, so it stays for a day.
  const codes = await db.emailCode.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - DAY_MS) } },
  });
  return { refreshTokens: tokens.count, emailCodes: codes.count };
}

/** Runs the cleanup shortly after the start and then once a day. */
export function startCleanup() {
  const run = async () => {
    try {
      const deleted = await deleteExpiredSignInData(await getDb());
      console.log(
        `Cleanup: ${deleted.refreshTokens} refresh tokens, ${deleted.emailCodes} email codes deleted`
      );
    } catch (err) {
      console.error("Cleanup failed:", err.message);
    }
  };
  setTimeout(run, FIRST_RUN_MS).unref();
  setInterval(run, DAY_MS).unref();
}
