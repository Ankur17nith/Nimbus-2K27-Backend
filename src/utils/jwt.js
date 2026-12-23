import {
  createHash,
  createHmac,
  createPublicKey,
  createVerify,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set([
  "accounts.google.com",
  "https://accounts.google.com",
]);

function encodeJsonBase64Url(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

function decodeJsonBase64Url(segment) {
  const json = Buffer.from(segment, "base64url").toString("utf8");
  return JSON.parse(json);
}

/**
 * Signs an application HS256 JWT access token using Node's built-in crypto.
 *
 * @param {{
 *   sub: string,
 *   role: string,
 *   secret: string,
 *   expiresInSeconds: number,
 *   issuer?: string,
 *   nowMs?: number,
 * }} input
 */
export function signAccessToken({
  sub,
  role,
  tokenVersion,
  secret,
  expiresInSeconds,
  issuer = "nimbus-backend",
  nowMs = Date.now(),
}) {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + expiresInSeconds;

  const headerSegment = encodeJsonBase64Url({ alg: "HS256", typ: "JWT" });
  const payloadSegment = encodeJsonBase64Url({
    sub,
    role,
    ...(typeof tokenVersion === "number" ? { tv: tokenVersion } : {}),
    iss: issuer,
    iat,
    exp,
    jti: randomUUID(),
  });

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const sig = createHmac("sha256", secret)
    .update(signingInput)
    .digest("base64url");

  return {
    token: `${signingInput}.${sig}`,
    expiresIn: expiresInSeconds,
    expiresAt: new Date(exp * 1000),
  };
}

/**
 * Verifies an HS256 application access token.
 *
 * @param {string} token
 * @param {{ secret: string, issuer?: string, nowMs?: number }} options
 * @returns {{ ok: true, payload: { sub: string, role: string, iat: number, exp: number } }
 *   | { ok: false, reason: "MALFORMED" | "BAD_SIGNATURE" | "INVALID_CLAIMS" | "EXPIRED" }}
 */
export function verifyAccessToken(
  token,
  { secret, issuer = "nimbus-backend", nowMs = Date.now() }
) {
  if (typeof token !== "string") return { ok: false, reason: "MALFORMED" };
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return { ok: false, reason: "MALFORMED" };
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header;
  let payload;
  try {
    header = decodeJsonBase64Url(headerSeg);
    payload = decodeJsonBase64Url(payloadSeg);
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }

  if (!header || header.alg !== "HS256" || header.typ !== "JWT") {
    return { ok: false, reason: "MALFORMED" };
  }

  const signingInput = `${headerSeg}.${payloadSeg}`;
  const expectedSig = createHmac("sha256", secret).update(signingInput).digest();

  let givenSig;
  try {
    givenSig = Buffer.from(sigSeg, "base64url");
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }

  if (
    givenSig.length !== expectedSig.length ||
    givenSig.toString("base64url") !== sigSeg ||
    !timingSafeEqual(givenSig, expectedSig)
  ) {
    return { ok: false, reason: "BAD_SIGNATURE" };
  }

  if (
    !payload ||
    typeof payload.sub !== "string" ||
    typeof payload.role !== "string" ||
    typeof payload.exp !== "number" ||
    payload.iss !== issuer
  ) {
    return { ok: false, reason: "INVALID_CLAIMS" };
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  if (nowSeconds >= payload.exp) {
    return { ok: false, reason: "EXPIRED" };
  }

  return { ok: true, payload };
}

/**
 * Generates an opaque refresh token and its SHA-256 hash for DB persistence.
 */
export function generateRefreshToken() {
  const token = `rt_${randomBytes(48).toString("base64url")}`;
  return {
    token,
    tokenHash: hashRefreshToken(token),
  };
}

/**
 * One-way SHA-256 hex hash of a refresh token.
 * @param {string} token
 */
export function hashRefreshToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

// ---------------------------------------------------------------- Google ID Token

let cachedJwks = { keys: [], expiresAtMs: 0 };

function parseMaxAgeMs(cacheControl) {
  if (!cacheControl) return 60 * 60 * 1000;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  return match ? Number(match[1]) * 1000 : 60 * 60 * 1000;
}

/**
 * Fetches and caches Google's OAuth2 public JWKS.
 * @param {{ fetchImpl?: typeof fetch, forceRefresh?: boolean, nowMs?: number }} [options]
 */
export async function getGoogleJwks({
  fetchImpl = fetch,
  forceRefresh = false,
  nowMs = Date.now(),
} = {}) {
  if (!forceRefresh && cachedJwks.keys.length > 0 && nowMs < cachedJwks.expiresAtMs) {
    return cachedJwks.keys;
  }

  const res = await fetchImpl(GOOGLE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Google JWKS (HTTP ${res.status})`);
  }

  const body = await res.json();
  if (!body || !Array.isArray(body.keys)) {
    throw new Error("Malformed Google JWKS response");
  }

  const maxAgeMs = parseMaxAgeMs(res.headers?.get?.("cache-control"));
  cachedJwks = {
    keys: body.keys,
    expiresAtMs: nowMs + maxAgeMs,
  };
  return cachedJwks.keys;
}

export function resetGoogleJwksCache() {
  cachedJwks = { keys: [], expiresAtMs: 0 };
}

/**
 * Verifies a Google ID token (RS256 JWT) against Google's JWKS and validates
 * issuer, audience, expiry, and verified identity claims.
 *
 * @param {string} idToken
 * @param {{
 *   clientIds: string[],
 *   allowedEmailDomains?: string[],
 *   getJwks?: (opts?: { forceRefresh?: boolean }) => Promise<any[]>,
 *   nowMs?: number,
 * }} options
 */
export async function verifyGoogleIdToken(
  idToken,
  {
    clientIds,
    allowedEmailDomains = [],
    getJwks = (opts) => getGoogleJwks(opts),
    nowMs = Date.now(),
  }
) {
  if (typeof idToken !== "string" || idToken.length > 8192) {
    return { ok: false, reason: "MALFORMED" };
  }

  const parts = idToken.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return { ok: false, reason: "MALFORMED" };
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header;
  let payload;
  try {
    header = decodeJsonBase64Url(headerSeg);
    payload = decodeJsonBase64Url(payloadSeg);
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }

  if (
    !header ||
    header.alg !== "RS256" ||
    typeof header.kid !== "string" ||
    header.kid.length === 0
  ) {
    return { ok: false, reason: "MALFORMED" };
  }

  let keys = await getJwks({ forceRefresh: false });
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await getJwks({ forceRefresh: true });
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    return { ok: false, reason: "BAD_SIGNATURE" };
  }

  let signatureValid = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: "jwk" });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${headerSeg}.${payloadSeg}`);
    verifier.end();
    signatureValid = verifier.verify(publicKey, Buffer.from(sigSeg, "base64url"));
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    return { ok: false, reason: "BAD_SIGNATURE" };
  }

  if (!payload || !GOOGLE_ISSUERS.has(payload.iss)) {
    return { ok: false, reason: "INVALID_ISSUER" };
  }

  if (!Array.isArray(clientIds) || !clientIds.includes(payload.aud)) {
    return { ok: false, reason: "INVALID_AUDIENCE" };
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== "number" || nowSeconds >= payload.exp) {
    return { ok: false, reason: "EXPIRED" };
  }

  if (typeof payload.nbf === "number" && nowSeconds < payload.nbf) {
    return { ok: false, reason: "NOT_YET_VALID" };
  }

  if (typeof payload.sub !== "string" || payload.sub.trim() === "") {
    return { ok: false, reason: "MISSING_CLAIMS" };
  }

  if (typeof payload.email !== "string" || payload.email.trim() === "") {
    return { ok: false, reason: "MISSING_CLAIMS" };
  }

  const emailVerified =
    payload.email_verified === true || payload.email_verified === "true";
  if (!emailVerified) {
    return { ok: false, reason: "EMAIL_NOT_VERIFIED" };
  }

  const email = payload.email.trim().toLowerCase();
  if (allowedEmailDomains.length > 0) {
    const domain = email.split("@")[1] ?? "";
    if (!allowedEmailDomains.includes(domain)) {
      return { ok: false, reason: "DISALLOWED_DOMAIN" };
    }
  }

  const name =
    typeof payload.name === "string" && payload.name.trim() !== ""
      ? payload.name.trim()
      : email.split("@")[0];

  const pictureUrl =
    typeof payload.picture === "string" && payload.picture.trim() !== ""
      ? payload.picture.trim()
      : null;

  return {
    ok: true,
    claims: {
      googleSub: payload.sub,
      email,
      emailVerified: true,
      name,
      pictureUrl,
    },
  };
}
