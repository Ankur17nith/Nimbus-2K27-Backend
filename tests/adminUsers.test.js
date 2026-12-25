import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { HttpError } from "../src/utils/httpError.js";
import {
  validateUpdateUserRoleBody,
  validateUpdateUserStatusBody,
} from "../src/validators/adminUsers.validator.js";
import { createAdminUsersService } from "../src/services/adminUsers.service.js";
import { createAdminUsersController } from "../src/controllers/adminUsers.controller.js";

const NOW = new Date("2026-12-25T12:00:00.000Z");
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const MISSING_ID = "33333333-3333-4333-8333-333333333333";

function makeDb() {
  const users = new Map([
    [ADMIN_ID, { id: ADMIN_ID, email: "admin@nith.ac.in", name: "Admin", role: "ADMIN", isActive: true, tokenVersion: 0, deletedAt: null, updatedAt: NOW }],
    [USER_ID, { id: USER_ID, email: "stu@nith.ac.in", name: "Stu", role: "STUDENT", isActive: true, tokenVersion: 2, deletedAt: null, updatedAt: NOW }],
  ]);
  const revoked = [];

  const db = {
    _users: users,
    _revoked: revoked,
    async $transaction(fn) { return fn(db); },
    user: {
      async findUnique({ where }) {
        const u = users.get(where.id);
        return u ? { ...u } : null;
      },
      async update({ where, data }) {
        const u = users.get(where.id);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in v) {
            u[k] += v.increment;
          } else {
            u[k] = v;
          }
        }
        u.updatedAt = NOW;
        return { ...u };
      },
    },
    refreshToken: {
      async updateMany({ where, data }) {
        revoked.push({ userId: where.userId, revokedAt: data.revokedAt });
        return { count: 1 };
      },
    },
  };
  return db;
}

describe("adminUsers", () => {
  it("validates role and status bodies", () => {
    assert.deepEqual(validateUpdateUserRoleBody({ role: "organizer" }), { role: "ORGANIZER" });
    assert.throws(() => validateUpdateUserRoleBody({ role: "ROOT" }), HttpError);
    assert.deepEqual(validateUpdateUserStatusBody({ isActive: false }), { isActive: false });
    assert.throws(() => validateUpdateUserStatusBody({ isActive: "false" }), HttpError);
  });

  it("changes roles and deactivates users while invalidating tokens", async () => {
    const db = makeDb();
    const service = createAdminUsersService({ getDb: async () => db, now: () => NOW });
    const admin = { id: ADMIN_ID, role: "ADMIN" };

    // Non-admin blocked
    await assert.rejects(
      service.updateUserRole(USER_ID, "ORGANIZER", { id: USER_ID, role: "STUDENT" }),
      (e) => e.statusCode === 403
    );
    // Self-change blocked
    await assert.rejects(
      service.updateUserRole(ADMIN_ID, "STUDENT", admin),
      (e) => e.statusCode === 409 && e.code === "SELF_MODIFICATION_FORBIDDEN"
    );
    await assert.rejects(
      service.updateUserStatus(ADMIN_ID, false, admin),
      (e) => e.statusCode === 409 && e.code === "SELF_MODIFICATION_FORBIDDEN"
    );
    // Missing user -> 404
    await assert.rejects(
      service.updateUserRole(MISSING_ID, "ORGANIZER", admin),
      (e) => e.statusCode === 404
    );

    // Promote STUDENT -> ORGANIZER bumps tokenVersion and revokes refresh tokens
    const promoted = await service.updateUserRole(USER_ID, "ORGANIZER", admin);
    assert.equal(promoted.user.role, "ORGANIZER");
    assert.equal(db._users.get(USER_ID).tokenVersion, 3);
    assert.equal(db._revoked.length, 1);

    // No-op role change leaves tokenVersion untouched
    await service.updateUserRole(USER_ID, "ORGANIZER", admin);
    assert.equal(db._users.get(USER_ID).tokenVersion, 3);
    assert.equal(db._revoked.length, 1);

    // Deactivate bumps tokenVersion and revokes refresh tokens
    const deactivated = await service.updateUserStatus(USER_ID, false, admin);
    assert.equal(deactivated.user.isActive, false);
    assert.equal(db._users.get(USER_ID).tokenVersion, 4);
    assert.equal(db._revoked.length, 2);

    // Reactivate restores access without extra revocation
    const reactivated = await service.updateUserStatus(USER_ID, true, admin);
    assert.equal(reactivated.user.isActive, true);
    assert.equal(db._users.get(USER_ID).tokenVersion, 4);
    assert.equal(db._revoked.length, 2);

    // Controller smoke check
    const controller = createAdminUsersController(service);
    const res = {
      statusCode: 0,
      body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await controller.updateRole(
      { params: { userId: USER_ID }, body: { role: "student" }, user: admin },
      res,
      (e) => { throw e; }
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.user.role, "STUDENT");
  });
});
