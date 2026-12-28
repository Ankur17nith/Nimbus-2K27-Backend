import { getDb } from "../lib/db.js";

const TTL_MS = 5_000;
const MAX_ENTRIES = 5_000;

/**
 * Remembers for a few seconds whether an account may use the API, because every signed-in
 * request asks and the app sends several at once. Requests at the same moment share one
 * query. Call `forget` after a change is committed, and it applies to the next request.
 * With more than one server process, the others notice within the time limit.
 *
 * @param {{ load: (id: string) => Promise<any>, now?: () => number, ttlMs?: number, max?: number }} deps
 */
export function createAccountCache({ load, now = Date.now, ttlMs = TTL_MS, max = MAX_ENTRIES }) {
  /** @type {Map<string, { until: number, account: Promise<any> }>} */
  const entries = new Map();

  return {
    get(id) {
      const known = entries.get(id);
      if (known && known.until > now()) return known.account;

      const entry = { until: now() + ttlMs, account: load(id) };
      entries.delete(id);
      entries.set(id, entry);
      if (entries.size > max) entries.delete(entries.keys().next().value);

      const drop = () => {
        if (entries.get(id) === entry) entries.delete(id);
      };
      // Neither an error nor a missing account is worth remembering.
      entry.account.then((account) => account ?? drop(), drop);
      return entry.account;
    },
    forget(id) {
      entries.delete(id);
    },
  };
}

const accounts = createAccountCache({
  async load(id) {
    const db = await getDb();
    return db.user.findUnique({
      where: { id },
      select: { isActive: true, deletedAt: true, tokenVersion: true, role: true },
    });
  },
});

export const findAccount = (id) => accounts.get(id);

/** Call after a committed change to the role, status or token version of an account. */
export const accountChanged = (id) => accounts.forget(id);
