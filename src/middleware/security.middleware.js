/**
 * Production security headers, configurable CORS, and lightweight HTTP request logging
 * with zero external dependencies.
 */

/**
 * Sets baseline HTTP security headers on every response. Browsers ignore
 * Strict-Transport-Security on plain HTTP, so it is safe behind a proxy too.
 */
export function securityHeaders(_req, res, next) {
  // The API serves no pages, so a browser has nothing to load for a response.
  res.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (process.env.NODE_ENV === "production") {
    res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  res.set("X-Content-Type-Options", "nosniff");
  res.set("X-Frame-Options", "DENY");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-DNS-Prefetch-Control", "off");
  res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
}

/**
 * Creates a CORS middleware from a comma-separated origins string.
 * - If `allowedOrigins` contains `*`, allows any origin.
 * - If `allowedOrigins` is empty outside production, reflects the request origin for local dev.
 * - In production with empty `allowedOrigins`, omits `Access-Control-Allow-Origin` (mobile native clients do not need CORS).
 *
 * @param {{ allowedOrigins?: string, isProd?: boolean }} [options]
 */
export function createCorsMiddleware({
  allowedOrigins = process.env.CORS_ALLOWED_ORIGINS ?? "",
  isProd = process.env.NODE_ENV === "production",
} = {}) {
  const list = allowedOrigins
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const allowAll = list.includes("*") || (!isProd && list.length === 0);
  const allowedSet = new Set(list);
  const allowedHeaders = [
    "Content-Type",
    "Authorization",
    "x-device-id",
    "x-nimbus-device-token",
    ...(isProd ? [] : ["x-dev-user-id", "x-dev-user-role"]),
  ].join(",");

  return function corsMiddleware(req, res, next) {
    const origin = req.get?.("origin");
    if (origin) {
      if (allowAll) {
        res.set("Access-Control-Allow-Origin", "*");
      } else if (allowedSet.has(origin)) {
        res.set("Access-Control-Allow-Origin", origin);
        res.set("Vary", "Origin");
      }
    }

    res.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.set("Access-Control-Allow-Headers", allowedHeaders);

    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Concise HTTP request logger (disabled when NODE_ENV === "test"). The query stays out of
 * the log, because it can hold names, email addresses and QR codes.
 */
export function requestLogger(req, res, next) {
  if (process.env.NODE_ENV === "test") {
    return next();
  }

  const start = Date.now();
  const path = String(req.originalUrl || req.url).split("?", 1)[0];
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    console.log(
      `[HTTP] ${req.method} ${path} ${res.statusCode} ${durationMs}ms`
    );
  });

  next();
}
