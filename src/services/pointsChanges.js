/**
 * Tells the students leaderboard which totals moved, so that nobody sees their own old
 * points. The leaderboard compares these marks with the moment it was read.
 */
let last = 0;
let everyone = 0;
/** @type {Map<string, number>} */
const users = new Map();

/** Call after a commit that changed points. Without a user, all of them count as changed. */
export function pointsChanged(userId) {
  last += 1;
  if (userId) users.set(userId, last);
  else everyone = last;
}

export const currentMark = () => last;

/** The mark of the newest change that this user has to see. */
export const lastChangeFor = (userId) => Math.max(everyone, users.get(userId) ?? 0);
