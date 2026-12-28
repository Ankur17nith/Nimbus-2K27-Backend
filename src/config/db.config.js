function readInteger(raw, name, fallback, min) {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be a whole number, ${min} or more`);
  }
  return value;
}

/**
 * PostgreSQL pool settings.
 *
 *   DB_POOL_MAX              connections this process may open (default 20). All processes
 *                            together must stay below max_connections of the server.
 *   DB_CONNECT_TIMEOUT_MS    how long a request waits for a connection (default 5000)
 *   DB_STATEMENT_TIMEOUT_MS  how long one query may run (default 10000, 0 for no limit)
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function loadDbConfig(env = process.env) {
  return {
    connectionString: env.DATABASE_URL,
    max: readInteger(env.DB_POOL_MAX, "DB_POOL_MAX", 20, 1),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: readInteger(
      env.DB_CONNECT_TIMEOUT_MS,
      "DB_CONNECT_TIMEOUT_MS",
      5_000,
      1
    ),
    statement_timeout: readInteger(
      env.DB_STATEMENT_TIMEOUT_MS,
      "DB_STATEMENT_TIMEOUT_MS",
      10_000,
      0
    ),
  };
}
