/**
 * Proof that this device has signed in to (or reset the password of) an account.
 * It grants no access. It only lets the owner past the per-email failure cap,
 * so strangers' failed guesses cannot lock them out.
 *
 * It carries the token version of the account. A password change and "sign out
 * everywhere" raise that version, which ends the tokens given out before.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DEVICE_TOKEN_HEADER = "x-nimbus-device-token";
const TTL_SECONDS = 180 * 24 * 60 * 60;

const sign = (email, exp, version, secret) =>
  createHmac("sha256", secret).update(`device:${email}:${exp}:${version}`).digest("base64url");

/**
 * @param {{ email: string, tokenVersion?: number }} user
 * @param {string} secret
 * @param {Date} [now]
 */
export function issueDeviceToken({ email, tokenVersion = 0 }, secret, now = new Date()) {
  const exp = Math.floor(now.getTime() / 1000) + TTL_SECONDS;
  return `${exp}.${tokenVersion}.${sign(email.toLowerCase(), exp, tokenVersion, secret)}`;
}

/**
 * The token version inside a genuine, unexpired token for this email, or null.
 * The caller compares it with the account.
 * @returns {number | null}
 */
export function readDeviceToken(token, email, secret, now = new Date()) {
  if (typeof token !== "string" || !email) return null;
  const match = /^(\d{1,12})\.(\d{1,10})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || Number(match[1]) * 1000 <= now.getTime()) return null;
  const version = Number(match[2]);
  const expected = Buffer.from(sign(email.toLowerCase(), Number(match[1]), version, secret));
  const given = Buffer.from(match[3]);
  return given.length === expected.length && timingSafeEqual(given, expected) ? version : null;
}
