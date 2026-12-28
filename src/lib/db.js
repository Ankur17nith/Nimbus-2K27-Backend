let client;

/**
 * The shared Prisma client. It loads on first use, so unit tests that pass their own
 * database need neither a connection nor the generated client.
 */
export function getDb() {
  client ??= import("./prisma.js").then(
    (mod) => mod.prisma,
    (err) => {
      client = undefined;
      throw err;
    }
  );
  return client;
}
