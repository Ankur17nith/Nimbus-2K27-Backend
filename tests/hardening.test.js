import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { loadAuthConfig } from "../src/config/auth.config.js";
import { loadDbConfig } from "../src/config/db.config.js";
import { deleteExpiredSignInData } from "../src/jobs/cleanup.js";
import { createRateLimiter } from "../src/middleware/rateLimit.middleware.js";
import { createAccountCache } from "../src/services/accountCache.js";
import { createLeaderboardService, rankStudents } from "../src/services/leaderboard.service.js";
import { pointsChanged } from "../src/services/pointsChanges.js";
import { createTaskLimit } from "../src/utils/password.js";
import { renderQrSvg } from "../src/utils/qrSvg.js";
import { validateManagedEventsQuery } from "../src/validators/events.validator.js";
import { validateAddClubBody } from "../src/validators/leaderboard.validator.js";
import { validateDeclareResultsBody } from "../src/validators/points.validator.js";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");
const uuid = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const status = (code) => (e) => e.statusCode === code;

/** A promise that the test settles by hand. */
function deferred() {
  const out = {};
  out.promise = new Promise((resolve, reject) => Object.assign(out, { resolve, reject }));
  return out;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

function call(limiter, ip) {
  const res = {
    statusCode: 200,
    listeners: {},
    set() {},
    once(event, run) {
      this.listeners[event] = run;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  };
  limiter({ ip }, res, () => {});
  return res;
}

describe("rate limiter", () => {
  it("keeps at most maxKeys callers and drops the one that was quiet the longest", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, maxKeys: 2, now: () => T0 });
    call(limiter, "1.1.1.1");
    call(limiter, "2.2.2.2");
    call(limiter, "3.3.3.3");
    assert.equal(call(limiter, "2.2.2.2").statusCode, 429);
    assert.equal(call(limiter, "3.3.3.3").statusCode, 429);
    assert.equal(call(limiter, "1.1.1.1").statusCode, 200);
  });
});

describe("password work limit", () => {
  it("runs a few at a time, queues some, and answers 503 to the rest", async () => {
    const run = createTaskLimit({ running: 1, waiting: 1 });
    const first = deferred();
    const order = [];
    const a = run(() => first.promise.then(() => order.push("a")));
    const b = run(async () => order.push("b"));
    await assert.rejects(run(async () => {}), (e) => e.statusCode === 503 && e.code === "SERVER_BUSY");
    await tick();
    assert.deepEqual(order, []);
    first.resolve();
    await Promise.all([a, b]);
    assert.deepEqual(order, ["a", "b"]);
    await run(async () => order.push("c"));
    assert.equal(order.length, 3);
  });

  it("frees the place of a task that failed", async () => {
    const run = createTaskLimit({ running: 1, waiting: 0 });
    await assert.rejects(run(async () => { throw new Error("no"); }), /no/);
    assert.equal(await run(async () => "ok"), "ok");
  });
});

describe("account cache", () => {
  it("shares one lookup, expires, and forgets on request", async () => {
    let clock = T0;
    let loads = 0;
    const cache = createAccountCache({
      load: async (id) => ({ id, version: ++loads }),
      now: () => clock,
      ttlMs: 5_000,
    });
    const [a, b] = await Promise.all([cache.get("u"), cache.get("u")]);
    assert.equal(a, b);
    clock += 5_001;
    assert.equal((await cache.get("u")).version, 2);
    cache.forget("u");
    assert.equal((await cache.get("u")).version, 3);
  });

  it("does not keep an answer that was read before a change", async () => {
    const reads = [deferred(), deferred()];
    let n = 0;
    const cache = createAccountCache({ load: () => reads[n++].promise, now: () => T0 });
    const early = cache.get("u");
    cache.forget("u");
    const late = cache.get("u");
    reads[1].resolve({ role: "ORGANIZER" });
    await late;
    reads[0].resolve({ role: "STUDENT" });
    await early;
    assert.equal((await cache.get("u")).role, "ORGANIZER");
    assert.equal(n, 2);
  });

  it("does not remember errors or missing accounts", async () => {
    const answers = [() => Promise.reject(new Error("down")), async () => null, async () => ({ ok: 1 })];
    const cache = createAccountCache({ load: () => answers.shift()(), now: () => T0 });
    await assert.rejects(cache.get("u"), /down/);
    assert.equal(await cache.get("u"), null);
    await tick();
    assert.deepEqual(await cache.get("u"), { ok: 1 });
  });
});

describe("students leaderboard", () => {
  const row = (n, name, totalPoints) => ({ userId: uuid(n), name, totalPoints });

  it("shares ranks between equal totals and lists them by name", () => {
    assert.deepEqual(
      rankStudents([row(1, "bob", 10), row(2, "Alice", 10), row(3, "Zed", 30), row(4, "Eve", 5)]).map(
        (e) => [e.rank, e.name]
      ),
      [[1, "Zed"], [2, "Alice"], [2, "bob"], [4, "Eve"]]
    );
  });

  function setup() {
    const state = { reads: 0, clock: T0, points: 10 };
    state.service = createLeaderboardService({
      getDb: async () => ({
        $queryRaw: async () => {
          state.reads += 1;
          return [row(1, "Asha", state.points), row(2, "Rohan", 5)];
        },
      }),
      now: () => new Date(state.clock),
    });
    return state;
  }

  it("reads the database once for many requests, and again after 15 seconds", async () => {
    const s = setup();
    const pages = await Promise.all(
      Array.from({ length: 20 }, () => s.service.getStudentsLeaderboard({ limit: 1, userId: uuid(2) }))
    );
    assert.equal(s.reads, 1);
    assert.equal(pages[0].items.length, 1);
    assert.equal(pages[0].me.rank, 2);
    assert.deepEqual(pages[0].pagination, { limit: 1, offset: 0, total: 2, hasMore: true });
    s.clock += 15_001;
    await s.service.getStudentsLeaderboard();
    assert.equal(s.reads, 2);
  });

  it("shows a user their own new points at once", async () => {
    const s = setup();
    await s.service.getStudentsLeaderboard({ userId: uuid(1) });
    s.points = 25;
    pointsChanged(uuid(1));
    assert.equal((await s.service.getStudentsLeaderboard({ userId: uuid(1) })).me.totalPoints, 25);
    assert.equal(s.reads, 2);
  });

  it("tries again after a failed read", async () => {
    let fail = true;
    const service = createLeaderboardService({
      getDb: async () => ({
        $queryRaw: async () => {
          if (fail) throw new Error("down");
          return [];
        },
      }),
    });
    await assert.rejects(service.getStudentsLeaderboard(), /down/);
    fail = false;
    assert.deepEqual((await service.getStudentsLeaderboard()).items, []);
  });
});

describe("config", () => {
  const secret = "s".repeat(48);
  const env = { NODE_ENV: "test", JWT_ACCESS_SECRET: secret };

  it("uses a different key for each purpose, and an own one when it is set", () => {
    const config = loadAuthConfig(env);
    assert.equal(new Set([secret, config.emailCodeSecret, config.deviceTokenSecret]).size, 3);
    assert.equal(loadAuthConfig(env).deviceTokenSecret, config.deviceTokenSecret);
    assert.equal(loadAuthConfig({ ...env, EMAIL_CODE_SECRET: "e".repeat(40) }).emailCodeSecret, "e".repeat(40));
    assert.throws(() => loadAuthConfig({ ...env, DEVICE_TOKEN_SECRET: "short" }), /DEVICE_TOKEN_SECRET/);
  });

  it("limits the database pool", () => {
    assert.equal(loadDbConfig({}).max, 20);
    assert.equal(loadDbConfig({ DB_POOL_MAX: "7" }).max, 7);
    assert.throws(() => loadDbConfig({ DB_POOL_MAX: "0" }), /DB_POOL_MAX/);
  });
});

describe("cleanup", () => {
  it("deletes expired tokens, keeps recently revoked ones", async () => {
    const calls = [];
    const table = (name) => ({
      deleteMany: async ({ where }) => {
        calls.push([name, where]);
        return { count: 1 };
      },
    });
    const now = new Date(T0);
    const db = { refreshToken: table("token"), emailCode: table("code") };
    assert.deepEqual(await deleteExpiredSignInData(db, now), { refreshTokens: 1, emailCodes: 1 });
    assert.deepEqual(calls, [
      ["token", { OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: new Date(T0 - 7 * 864e5) } }] }],
      ["code", { expiresAt: { lt: new Date(T0 - 864e5) } }],
    ]);
  });
});

describe("input limits", () => {
  it("accepts only web addresses as a club logo", () => {
    assert.equal(validateAddClubBody({ name: "ACM", logoUrl: "https://x.co/a.png" }).logoUrl, "https://x.co/a.png");
    for (const logoUrl of ["javascript:alert(1)", "data:text/html,x", "logo", `https://x.co/${"a".repeat(500)}`]) {
      assert.throws(() => validateAddClubBody({ name: "ACM", logoUrl }), status(400));
    }
  });

  it("limits the number of winners and team members", () => {
    const teams = (count, members) =>
      validateDeclareResultsBody({
        mode: "EQUAL",
        winners: Array.from({ length: count }, (_, t) => ({
          teamName: `T${t}`,
          userIds: Array.from({ length: members }, (_, m) => uuid(t * 100 + m)),
        })),
      });
    assert.equal(teams(2, 20).winners[0].userIds.length, 20);
    assert.throws(() => teams(2, 21), status(400));
    assert.throws(() => teams(51, 2), status(400));
  });

  it("refuses anything but a hex color in a QR image", () => {
    assert.match(renderQrSvg("hi"), /^<svg/);
    assert.throws(() => renderQrSvg("hi", { darkColor: '"/><script>' }), /colors/);
  });

  it("pages managed events only when asked", () => {
    assert.deepEqual(validateManagedEventsQuery({}), { limit: undefined, cursor: undefined });
    assert.equal(validateManagedEventsQuery({ limit: "5" }).limit, 5);
    assert.throws(() => validateManagedEventsQuery({ limit: "0" }), status(400));
  });
});
