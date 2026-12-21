import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  validateAssignOrganizerBody,
  validateCreateEventBody,
  validateUpdateEventBody,
} from "../src/validators/adminEvents.validator.js";
import { createAdminEventsService } from "../src/services/adminEvents.service.js";
import { createAdminEventsController } from "../src/controllers/adminEvents.controller.js";
import { HttpError } from "../src/utils/httpError.js";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const ASSIGNED_ID = "33333333-3333-4333-8333-333333333333";
const STUDENT_ID = "44444444-4444-4444-8444-444444444444";
const CLUB_ID = "55555555-5555-4555-8555-555555555555";

function makeAdminEventsDb() {
  let seq = 1;
  const users = new Map([
    [ADMIN_ID, { id: ADMIN_ID, name: "Admin", email: "admin@nith.ac.in", role: "ADMIN", isActive: true, deletedAt: null }],
    [ORG_ID, { id: ORG_ID, name: "Org", email: "org@nith.ac.in", role: "ORGANIZER", isActive: true, deletedAt: null }],
    [ASSIGNED_ID, { id: ASSIGNED_ID, name: "Helper", email: "helper@nith.ac.in", role: "ORGANIZER", isActive: true, deletedAt: null }],
    [STUDENT_ID, { id: STUDENT_ID, name: "Stu", email: "stu@nith.ac.in", role: "STUDENT", isActive: true, deletedAt: null }],
  ]);
  const clubs = new Map([
    [CLUB_ID, { id: CLUB_ID, name: "ACM", isActive: true, deletedAt: null }],
  ]);
  const events = new Map();
  const organizerLinks = [];
  const qrSessions = [];

  const db = {
    _store: { users, clubs, events, organizerLinks, qrSessions },
    club: {
      async findUnique({ where }) {
        return clubs.get(where.id) ?? null;
      },
    },
    user: {
      async findUnique({ where }) {
        return users.get(where.id) ?? null;
      },
    },
    eventOrganizer: {
      async upsert({ create }) {
        const existing = organizerLinks.find(
          (l) => l.eventId === create.eventId && l.userId === create.userId
        );
        if (existing) return existing;
        const row = { ...create, createdAt: new Date(T0) };
        organizerLinks.push(row);
        return row;
      },
      async deleteMany({ where }) {
        const before = organizerLinks.length;
        for (let i = organizerLinks.length - 1; i >= 0; i -= 1) {
          if (
            organizerLinks[i].eventId === where.eventId &&
            organizerLinks[i].userId === where.userId
          ) {
            organizerLinks.splice(i, 1);
          }
        }
        return { count: before - organizerLinks.length };
      },
    },
    qrSession: {
      async updateMany({ where, data }) {
        let count = 0;
        for (const s of qrSessions) {
          if (s.eventId === where.eventId && s.revokedAt === null) {
            Object.assign(s, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    event: {
      async findUnique({ where, select }) {
        const ev = events.get(where.id);
        if (!ev) return null;
        const out = { ...ev };
        if (select?.organizers) {
          const uid = select.organizers.where.userId;
          out.organizers = organizerLinks.filter(
            (l) => l.eventId === ev.id && l.userId === uid
          );
        }
        return out;
      },
      async findMany({ where }) {
        return [...events.values()].filter((ev) => {
          if (!where?.OR) return true;
          return (
            ev.createdById === ORG_ID ||
            organizerLinks.some((l) => l.eventId === ev.id && l.userId === ORG_ID)
          );
        });
      },
      async create({ data }) {
        const row = {
          id: `10000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
          type: null,
          description: null,
          venue: null,
          attendanceOpensAt: null,
          attendanceClosesAt: null,
          clubId: null,
          publishedAt: null,
          cancelledAt: null,
          createdAt: new Date(T0),
          updatedAt: new Date(T0),
          ...data,
        };
        events.set(row.id, row);
        return { ...row };
      },
      async update({ where, data }) {
        const ev = events.get(where.id);
        Object.assign(ev, data, { updatedAt: new Date(T0 + 1000) });
        return { ...ev };
      },
    },
    async $transaction(fn) {
      return fn(db);
    },
  };

  return db;
}

describe("adminEvents.validator", () => {
  it("validates create, update, and organizer assignment payloads", () => {
    const created = validateCreateEventBody({
      title: " Workshop ",
      startTime: "2026-12-21T10:00:00.000Z",
      endTime: "2026-12-21T12:00:00.000Z",
      points: 30,
      clubId: CLUB_ID,
    });
    assert.equal(created.title, "Workshop");
    assert.equal(created.points, 30);

    assert.throws(
      () =>
        validateCreateEventBody({
          title: "Bad",
          startTime: "2026-12-21T12:00:00.000Z",
          endTime: "2026-12-21T10:00:00.000Z",
        }),
      HttpError
    );

    assert.throws(
      () => validateUpdateEventBody({ status: "PUBLISHED" }),
      HttpError
    );
    assert.throws(() => validateUpdateEventBody({}), HttpError);
    assert.deepEqual(validateAssignOrganizerBody({ userId: ASSIGNED_ID }), {
      userId: ASSIGNED_ID,
    });
  });
});

describe("adminEvents.service", () => {
  it("creates draft events, enforces organizer permissions, publishes, and cancels with QR revocation", async () => {
    const db = makeAdminEventsDb();
    let clockMs = T0;
    const service = createAdminEventsService({
      getDb: async () => db,
      now: () => new Date(clockMs),
    });

    const org = { id: ORG_ID, role: "ORGANIZER" };
    const student = { id: STUDENT_ID, role: "STUDENT" };
    const assigned = { id: ASSIGNED_ID, role: "ORGANIZER" };

    await assert.rejects(
      service.createEvent(
        validateCreateEventBody({
          title: "Hack",
          startTime: "2026-12-21T10:00:00.000Z",
          endTime: "2026-12-21T12:00:00.000Z",
        }),
        student
      ),
      (e) => e instanceof HttpError && e.statusCode === 403
    );

    const { event: created } = await service.createEvent(
      validateCreateEventBody({
        title: "Hack",
        startTime: "2026-12-21T10:00:00.000Z",
        endTime: "2026-12-21T12:00:00.000Z",
        points: 50,
      }),
      org
    );
    assert.equal(created.status, "draft");

    // Assigned organizer cannot edit before assignment
    await assert.rejects(
      service.updateEvent(created.id, { title: "Hijack" }, assigned),
      (e) => e instanceof HttpError && e.statusCode === 403
    );

    // Assign helper organizer -> now allowed to edit & publish
    await service.assignOrganizer(created.id, ASSIGNED_ID, org);
    const { event: updated } = await service.updateEvent(
      created.id,
      { title: "Hack 2.0", points: 75 },
      assigned
    );
    assert.equal(updated.title, "Hack 2.0");
    assert.equal(updated.points, 75);

    clockMs += 5000;
    const { event: published } = await service.publishEvent(created.id, org);
    assert.equal(published.status, "published");
    assert.ok(published.publishedAt);

    // Simulate active QR session and verify cancelEvent revokes it
    db._store.qrSessions.push({
      id: "qr-1",
      eventId: created.id,
      revokedAt: null,
      revokedById: null,
    });
    clockMs += 5000;
    const { event: cancelled } = await service.cancelEvent(created.id, {
      id: ADMIN_ID,
      role: "ADMIN",
    });
    assert.equal(cancelled.status, "cancelled");
    assert.ok(db._store.qrSessions[0].revokedAt);

    // Cancelled events cannot be edited or published
    await assert.rejects(
      service.updateEvent(created.id, { title: "After cancel" }, org),
      (e) => e instanceof HttpError && e.statusCode === 409
    );
    await assert.rejects(
      service.publishEvent(created.id, org),
      (e) => e instanceof HttpError && e.statusCode === 409
    );

    const listed = await service.listManageableEvents(org);
    assert.equal(listed.items.length, 1);
  });

  it("adminEvents.controller handles create and status codes", async () => {
    const controller = createAdminEventsController({
      async listManageableEvents() {
        return { items: [] };
      },
      async createEvent(input) {
        return { event: input };
      },
      async updateEvent() {
        return {};
      },
      async publishEvent() {
        return {};
      },
      async cancelEvent() {
        return {};
      },
      async assignOrganizer() {
        return {};
      },
      async removeOrganizer() {
        return {};
      },
    });

    const res = {
      statusCode: 0,
      body: null,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(b) {
        this.body = b;
        return this;
      },
    };

    await controller.create(
      {
        user: { id: ORG_ID, role: "ORGANIZER" },
        body: {
          title: "Meetup",
          startTime: "2026-12-21T10:00:00.000Z",
          endTime: "2026-12-21T11:00:00.000Z",
        },
      },
      res,
      () => {}
    );
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.success, true);
  });
});
