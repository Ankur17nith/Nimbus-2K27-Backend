export const DEFAULT_ACCESS_EXPIRES_SECONDS = 15 * 60; // 15 minutes
export const DEFAULT_REFRESH_EXPIRES_DAYS = 30;
export const MIN_JWT_SECRET_LENGTH = 32;

const DEV_FALLBACK_JWT_SECRET =
  "dev-only-jwt-secret-change-in-production-min-32-chars";

function readPositiveInt(raw, name, fallback) {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw.trim()) || Number(raw.trim()) <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return Number(raw.trim());
}

/**
 * Loads and validates authentication & Google OAuth configuration.
 *
 *   JWT_ACCESS_SECRET           required in production (>= 32 chars)
 *   JWT_ACCESS_EXPIRES_SECONDS  access token lifetime in seconds (default 900)
 *   JWT_REFRESH_EXPIRES_DAYS    refresh token lifetime in days (default 30)
 *   GOOGLE_CLIENT_IDS           comma-separated OAuth client IDs (Web/Android/iOS)
 *   ALLOWED_EMAIL_DOMAINS       optional comma-separated domain whitelist (e.g. nith.ac.in)
 *   POINTS_ADMIN_EMAIL / ADMIN_EMAIL
 *                               admin addresses that can NOT be self-registered by email
 *                               sign-up (create them with `npm run seed:admin`)
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function loadAuthConfig(env = process.env) {
  const isProd = env.NODE_ENV === "production";
  const rawSecret = env.JWT_ACCESS_SECRET;

  let accessSecret;
  if (typeof rawSecret === "string" && rawSecret.length > 0) {
    if (rawSecret.length < MIN_JWT_SECRET_LENGTH) {
      throw new Error(
        `JWT_ACCESS_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`
      );
    }
    accessSecret = rawSecret;
  } else if (isProd) {
    throw new Error(
      `JWT_ACCESS_SECRET must be set to at least ${MIN_JWT_SECRET_LENGTH} characters in production`
    );
  } else {
    accessSecret = DEV_FALLBACK_JWT_SECRET;
  }

  const accessExpiresSeconds = readPositiveInt(
    env.JWT_ACCESS_EXPIRES_SECONDS,
    "JWT_ACCESS_EXPIRES_SECONDS",
    DEFAULT_ACCESS_EXPIRES_SECONDS
  );

  const refreshExpiresDays = readPositiveInt(
    env.JWT_REFRESH_EXPIRES_DAYS,
    "JWT_REFRESH_EXPIRES_DAYS",
    DEFAULT_REFRESH_EXPIRES_DAYS
  );

  const googleClientIds = (env.GOOGLE_CLIENT_IDS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

  const allowedEmailDomains = (env.ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  const reservedEmails = [env.POINTS_ADMIN_EMAIL, env.ADMIN_EMAIL]
    .map((v) => (v ?? "").trim().toLowerCase())
    .filter(Boolean);

  return Object.freeze({
    isProd,
    reservedEmails,
    accessSecret,
    accessExpiresSeconds,
    refreshExpiresDays,
    refreshExpiresMs: refreshExpiresDays * 24 * 60 * 60 * 1000,
    googleClientIds,
    allowedEmailDomains,
    issuer: "nimbus-backend",
  });
}

export function getAuthConfig() {
  return loadAuthConfig(process.env);
}
