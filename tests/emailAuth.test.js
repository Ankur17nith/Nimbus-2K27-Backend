import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { hashPassword, verifyPassword } from "../src/utils/password.js";
import { loadAuthConfig } from "../src/config/auth.config.js";
import { createAuthService } from "../src/services/auth.service.js";
import { createAuthController } from "../src/controllers/auth.controller.js";
import {
  validateEmailLoginBody,
  validateRegisterBody,
} from "../src/validators/auth.validator.js";
import { HttpError } from "../src/utils/httpError.js";
import { verifyAccessToken } from "../src/utils/jwt.js";

const T0 = new Date("2026-12-22T10:00:00.000Z");
const ADMIN_EMAIL = "points.admin@example.com";
const CONFIG = loadAuthConfig({
  JWT_ACCESS_SECRET: "x".repeat(40),
  POINTS_ADMIN_EMAIL: ADMIN_EMAIL,
  ADMIN_EMAIL: "Owner@Example.com",
});

function makeDb() {
  const users = [];
  const refreshTokens = [];
  const db = {
    _users: users,
    _refreshTokens: refreshTokens,
    async $transaction(fn) {
      return fn(db);
    },
    user: {
      async findUnique({ where }) {
        const u = users.find((x) =>
          where.email ? x.email === where.email : x.id === where.id
        );
        return u ? { ...u } : null;
      },
      async create({ data }) {
        if (users.some((u) => u.email === data.email)) {
          const e = new Error("unique");
          e.code = "P2002";
          throw e;
        }
        const row = {
          id: `00000000-0000-4000-8000-${String(users.length + 1).padStart(12, "0")}`,
          googleSub: null,
          pictureUrl: null,
          deletedAt: null,
          lastLoginAt: null,
          ...data,
        };
        users.push(row);
        return { ...row };
      },
      async update({ where, data }) {
        const u = users.find((x) => x.id === where.id);
        Object.assign(u, data);
        return { ...u };
      },
    },
    refreshToken: {
      async updateMany() {
       return { count: 0 };
     },
     async create({ data }) {
       refreshTokens.push(data);
       return data;
     },
      
    },
  };
  return db;
}

function makeService(db = makeDb(), config = CONFIG) {
  return createAuthService({ getDb: async () => db, now: () => T0, getConfig: () => config });
}

const is = (status, code) => (e) =>
  e instanceof HttpError && e.statusCode === status && (code === undefined || e.code === code);

describe("password hashing", () => {
  it("round-trips, salts every hash, and never stores the password", async () => {
    const h1 = await hashPassword("correct horse battery");
    const h2 = await hashPassword("correct horse battery");
    assert.notEqual(h1, h2);
    assert.ok(h1.startsWith("scrypt$"));
    assert.ok(!h1.includes("correct horse"));
    assert.equal(await verifyPassword("correct horse battery", h1), true);
    assert.equal(await verifyPassword("correct horse batterY", h1), false);
  });

  it("returns false (never throws) for malformed or hostile stored hashes", async () => {
    for (const bad of [null, undefined, "", "plain", "scrypt$1$2", "scrypt$abc$8$1$AA$BB", "scrypt$99999999999$8$1$AA$BB", "bcrypt$a$b$c$d$e"]) {
      assert.equal(await verifyPassword("whatever", bad), false);
    }
  });
});

describe("reserved admin emails (config)", () => {
  it("collects POINTS_ADMIN_EMAIL and ADMIN_EMAIL, lower-cased, ignoring blanks", () => {
    assert.deepEqual(CONFIG.reservedEmails, [ADMIN_EMAIL, "owner@example.com"]);
    assert.deepEqual(loadAuthConfig({}).reservedEmails, []);
    assert.deepEqual(loadAuthConfig({ ADMIN_EMAIL: "  " }).reservedEmails, []);
  });
});

describe("email auth validators", () => {
  it("normalises email and enforces password rules", () => {
    const ok = validateRegisterBody({ email: " Sita@Example.COM ", password: "longenough1", name: " Sita " });
    assert.deepEqual(ok, { email: "sita@example.com", password: "longenough1", name: "Sita" });

    for (const body of [
      null, {}, { email: "nope", password: "longenough1", name: "A" },
      { email: "a@b.co", password: "short", name: "A" },
      { email: "a@b.co", password: " ".repeat(10), name: "A" },
      { email: "a@b.co", password: "x".repeat(129), name: "A" },
      { email: "a@b.co", password: "longenough1", name: "  " },
      { email: "a@b.co", password: 12345678, name: "A" },
    ]) {
      assert.throws(() => validateRegisterBody(body), HttpError);
    }

    assert.deepEqual(validateEmailLoginBody({ email: "A@B.co", password: "x" }), { email: "a@b.co", password: "x", loginAs: "student" });
    assert.equal(validateEmailLoginBody({ email: "a@b.co", password: "x", loginAs: " Admin " }).loginAs, "admin");
    assert.throws(() => validateEmailLoginBody({ email: "a@b.co", password: "x", loginAs: "root" }), HttpError);
    assert.throws(() => validateEmailLoginBody({ email: "a@b.co", password: "x", loginAs: 5 }), HttpError);
    assert.throws(() => validateEmailLoginBody({ email: "a@b.co", password: "" }), HttpError);
  });
});

describe("auth.service: email register + login", () => {
  it("registers a STUDENT, hashes the password, and issues a working token pair", async () => {
    const db = makeDb();
    const service = makeService(db);
    const out = await service.registerWithEmail({ email: "sita@example.com", password: "longenough1", name: "Sita" });

    assert.equal(out.isNewUser, true);
    assert.equal(out.user.role, "STUDENT");
    assert.equal(out.user.emailVerified, false);
    assert.ok(!("passwordHash" in out.user));
    assert.equal(db._users[0].googleSub, null);
    assert.ok(db._users[0].passwordHash.startsWith("scrypt$"));
    assert.equal(db._refreshTokens.length, 1);
    const verified = verifyAccessToken(out.accessToken, { secret: CONFIG.accessSecret, issuer: CONFIG.issuer, nowMs: T0.getTime() });
    assert.equal(verified.ok, true);
    assert.equal(verified.payload.sub, db._users[0].id);
  });

  it("rejects a duplicate email with 409", async () => {
    const service = makeService();
    await service.registerWithEmail({ email: "a@b.co", password: "longenough1", name: "A" });
    await assert.rejects(
      service.registerWithEmail({ email: "a@b.co", password: "otherpass12", name: "B" }),
      is(409, "EMAIL_ALREADY_REGISTERED")
    );
  });

  it("refuses to self-register a reserved admin email, so nobody can claim it first", async () => {
    const db = makeDb();
    for (const email of [ADMIN_EMAIL, "owner@example.com"]) {
      await assert.rejects(
        makeService(db).registerWithEmail({ email, password: "longenough1", name: "Mallory" }),
        is(403, "RESERVED_EMAIL")
      );
    }
    assert.equal(db._users.length, 0);
  });

  it("admin login: an ADMIN with a password can use loginAs=admin; a student cannot", async () => {
    const db = makeDb();
    const service = makeService(db);
    await service.registerWithEmail({ email: "stu@b.co", password: "longenough1", name: "S" });
    await assert.rejects(
      service.loginWithEmail({ email: "stu@b.co", password: "longenough1", loginAs: "admin" }),
      is(403, "ADMIN_ACCESS_DENIED")
    );
    db._users[0].role = "ADMIN";
    const out = await service.loginWithEmail({ email: "stu@b.co", password: "longenough1", loginAs: "admin" });
    assert.equal(out.user.redirectTo, "admin_dashboard");
    // wrong password is still a 401 before any role information is revealed
    db._users[0].role = "STUDENT";
    await assert.rejects(
      service.loginWithEmail({ email: "stu@b.co", password: "wrongwrong1", loginAs: "admin" }),
      is(401, "INVALID_CREDENTIALS")
    );
  });

  it("linking Google to an unverified email account drops the password set at sign-up", async () => {
    const db = makeDb();
    const service = createAuthService({
      getDb: async () => db,
      now: () => T0,
      getConfig: () => loadAuthConfig({ JWT_ACCESS_SECRET: "x".repeat(40), GOOGLE_CLIENT_IDS: "cid" }),
      verifyGoogleToken: async () => ({
        ok: true,
        claims: { googleSub: "g-sub", email: "victim@b.co", emailVerified: true, name: "Victim", pictureUrl: null },
      }),
    });
    // attacker pre-registers the victim's address with their own password
    await service.registerWithEmail({ email: "victim@b.co", password: "attacker-pass1", name: "Attacker" });
    assert.ok(db._users[0].passwordHash);
    // the real owner later signs in with Google; the account is linked
    db.user.findUnique = (orig => async (args) => {
      if (args.where.googleSub) return null;
      return orig(args);
    })(db.user.findUnique);
    await service.loginWithGoogle({ idToken: "t" });
    assert.equal(db._users[0].googleSub, "g-sub");
    assert.equal(db._users[0].passwordHash, null, "attacker password must not survive");
  });

  it("enforces ALLOWED_EMAIL_DOMAINS when configured", async () => {
    const config = loadAuthConfig({ JWT_ACCESS_SECRET: "x".repeat(40), ALLOWED_EMAIL_DOMAINS: "nith.ac.in" });
    const service = makeService(makeDb(), config);
    await assert.rejects(service.registerWithEmail({ email: "a@gmail.com", password: "longenough1", name: "A" }), is(403, "DISALLOWED_EMAIL_DOMAIN"));
    await service.registerWithEmail({ email: "a@nith.ac.in", password: "longenough1", name: "A" });
  });

  it("logs in with the right password and gives the SAME generic error for unknown email and wrong password", async () => {
    const db = makeDb();
    const service = makeService(db);
    await service.registerWithEmail({ email: "a@b.co", password: "longenough1", name: "A" });

    const ok = await service.loginWithEmail({ email: "a@b.co", password: "longenough1" });
    assert.equal(ok.isNewUser, false);
    assert.equal(db._users[0].lastLoginAt.toISOString(), T0.toISOString());
    assert.equal(db._refreshTokens.length, 2);

    const wrong = await service.loginWithEmail({ email: "a@b.co", password: "WRONGwrong1" }).catch((e) => e);
    const unknown = await service.loginWithEmail({ email: "nobody@b.co", password: "longenough1" }).catch((e) => e);
    for (const e of [wrong, unknown]) {
      assert.ok(is(401, "INVALID_CREDENTIALS")(e));
      assert.equal(e.message, "Invalid email or password");
    }
  });

  it("does not let a Google-only or passwordless account log in by email", async () => {
    const db = makeDb();
    db._users.push({ id: "00000000-0000-4000-8000-0000000000aa", email: "g@b.co", googleSub: "sub", passwordHash: null, isActive: true, deletedAt: null, role: "STUDENT" });
    await assert.rejects(makeService(db).loginWithEmail({ email: "g@b.co", password: "anything123" }), is(401, "INVALID_CREDENTIALS"));
  });

  it("blocks inactive accounts only after the password is proven", async () => {
    const db = makeDb();
    const service = makeService(db);
    await service.registerWithEmail({ email: "a@b.co", password: "longenough1", name: "A" });
    db._users[0].isActive = false;
    await assert.rejects(service.loginWithEmail({ email: "a@b.co", password: "longenough1" }), is(403, "USER_INACTIVE"));
    await assert.rejects(service.loginWithEmail({ email: "a@b.co", password: "wrongwrong1" }), is(401, "INVALID_CREDENTIALS"));
  });
});

describe("auth.controller: register + login", () => {
  const res = () => ({
    statusCode: 0, body: null, headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  });

  it("returns 201 on register and 200 on login with no-store, and validates input", async () => {
    const calls = [];
    const controller = createAuthController({
      async registerWithEmail(i) { calls.push(["register", i]); return { accessToken: "t" }; },
      async loginWithEmail(i) { calls.push(["login", i]); return { accessToken: "t" }; },
    });
    const r1 = res();
    await controller.register({ body: { email: "A@B.co", password: "longenough1", name: "A" }, get: () => "ua" }, r1, (e) => { throw e; });
    assert.equal(r1.statusCode, 201);
    assert.equal(r1.headers["Cache-Control"], "no-store");
    assert.equal(calls[0][1].email, "a@b.co");

    const r2 = res();
    await controller.login({ body: { email: "a@b.co", password: "x" }, get: () => "ua" }, r2, (e) => { throw e; });
    assert.equal(r2.statusCode, 200);

    let err;
    await controller.login({ body: { email: "bad" }, get: () => null }, res(), (e) => { err = e; });
    assert.ok(err instanceof HttpError && err.statusCode === 400);
    assert.equal(calls.length, 2);
  });
});

describe("auth routes", () => {
  it("expose /register and /login with rate limits, and keep Google behind its own route", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../src/routes/auth.routes.js", import.meta.url), "utf8");
    assert.match(src, /router\.post\("\/register", authRateLimiter, register\)/);
    assert.match(src, /router\.post\("\/login", authRateLimiter, emailLoginRateLimiter, login\)/);
    assert.match(src, /router\.post\("\/google"/);
  });
});
