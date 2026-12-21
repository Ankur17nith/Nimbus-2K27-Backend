import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  validateManualAwardBody,
  validatePointsHistoryQuery,
  validateReversePointsBody,
} from "../src/validators/points.validator.js";
import { createPointsService } from "../src/services/points.service.js";
import { createPointsController } from "../src/controllers/points.controller.js";
import { HttpError } from "../src/utils/httpError.js";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const STUDENT_ID = "33333333-3333-4333-8333-333333333333";
const CLUB_ID = "44444444-4444-4444-8444-444444444444";
const EVENT_ID = "55555555-5555-4555-8555-555555555555";

function makePointsDb() {
  const users = new Map([
    [STUDENT_ID, { id: STUDENT_ID, isActive: true, deletedAt: null }],
  ]);
  const clubs = new Map([
    [CLUB_ID, { id: CLUB_ID, name: "ACM", isActive: true, deletedAt: null }],
  ]);
  const events = new Map([
    [EVENT_ID, { id: EVENT_ID, title: "Hackathon", createdById: ORG_ID, organizers: [] }],
  ]);
  const ledger = [];

  return {
    _store: { ledger },
    user: {
      async findUnique({ where }) {
        return users.get(where.id) ?? null;
      },
    },
    club: {
      async findUnique({ where }) {
        return clubs.get(where.id) ?? null;
      },
    },
    event: {
      async findUnique({ where }) {
        return events.get(where.id) ?? null;
      },
    },
    pointsLedger: {
      async findUnique({ where, select }) {
        let row = null;
        if (where.id !== undefined) {
          row = ledger.find((l) => l.id === where.id) ?? null;
        } else if (where.idempotencyKey !== undefined) {
          row = ledger.find((l) => l.idempotencyKey === where.idempotencyKey) ?? null;
        }
        if (!row) return null;
        const out = { ...row };
        if (select?.reversedBy) {
          out.reversedBy =
            ledger.find((l) => l.reversesEntryId === row.id) ?? null;
        }
        return out;
      },
      async findMany({ where, take = 20, skip = 0 }) {
        return ledger
          .filter((l) => {
            if (where.userId && l.userId !== where.userId) return false;
            if (where.clubId && l.clubId !== where.clubId) return false;
            return true;
          })
          .slice(skip, skip + take);
      },
      async create({ data }) {
        if (
          data.idempotencyKey &&
          ledger.some((l) => l.idempotencyKey === data.idempotencyKey)
        ) {
          const err = new Error("Unique violation");
          err.code = "P2002";
          throw err;
        }
        if (
          data.reversesEntryId &&
          ledger.some((l) => l.reversesEntryId === data.reversesEntryId)
        ) {
          const err = new Error("Unique violation");
          err.code = "P2002";
          throw err;
        }
        const row = {
          id: `00000000-0000-4000-8000-${String(ledger.length + 1).padStart(12, "0")}`,
          createdAt: new Date(T0 + ledger.length * 1000),
          event: data.eventId ? { id: data.eventId, title: "Hackathon" } : null,
          ...data,
        };
        ledger.push(row);
        return { ...row };
      },
      async aggregate({ where }) {
        const sum = ledger
          .filter((l) => {
            if (where.userId && l.userId !== where.userId) return false;
            if (where.clubId && l.clubId !== where.clubId) return false;
            return true;
          })
          .reduce((acc, l) => acc + l.amount, 0);
        return { _sum: { amount: sum } };
      },
    },
  };
}

describe("points.validator", () => {
  it("validates manual award, correction, reversal, and history queries", () => {
    const valid = validateManualAwardBody({
      recipientType: "club",
      recipientId: CLUB_ID,
      amount: 100,
      reason: "manual_award",
      note: " Winner prize ",
      idempotencyKey: "win-1",
    });
    assert.equal(valid.recipientType, "club");
    assert.equal(valid.reason, "MANUAL_AWARD");
    assert.equal(valid.note, "Winner prize");

    assert.throws(
      () =>
        validateManualAwardBody({
          recipientType: "user",
          recipientId: STUDENT_ID,
          amount: -10,
          reason: "MANUAL_AWARD",
          note: "bad",
        }),
      HttpError
    );

    const correction = validateManualAwardBody({
      recipientType: "user",
      recipientId: STUDENT_ID,
      amount: -10,
      reason: "CORRECTION",
      note: "Penalty",
    });
    assert.equal(correction.amount, -10);

    assert.deepEqual(validateReversePointsBody({ note: " Mistake " }), {
      note: "Mistake",
    });
    assert.deepEqual(validatePointsHistoryQuery({}), { limit: 20, offset: 0 });
  });
});

describe("points.service: manual awards, corrections, idempotency, and reversals", () => {
  it("awards points to students and clubs, enforces idempotency, and reverses without rewriting history", async () => {
    const db = makePointsDb();
    const service = createPointsService({ getDb: async () => db });
    const admin = { id: ADMIN_ID, role: "ADMIN" };
    const org = { id: ORG_ID, role: "ORGANIZER" };
    const student = { id: STUDENT_ID, role: "STUDENT" };

    // Students cannot award
    await assert.rejects(
      service.awardManualPoints(
        {
          recipientType: "user",
          recipientId: STUDENT_ID,
          amount: 50,
          reason: "MANUAL_AWARD",
          note: "Hack",
        },
        student
      ),
      (e) => e instanceof HttpError && e.statusCode === 403
    );

    // Organizers cannot issue corrections or awards without an event they manage
    await assert.rejects(
      service.awardManualPoints(
        {
          recipientType: "user",
          recipientId: STUDENT_ID,
          amount: 50,
          reason: "MANUAL_AWARD",
          note: "No event",
        },
        org
      ),
      (e) => e instanceof HttpError && e.statusCode === 403
    );

    // Organizer CAN award for an event they manage
    const orgAward = await service.awardManualPoints(
      {
        recipientType: "user",
        recipientId: STUDENT_ID,
        amount: 25,
        reason: "MANUAL_AWARD",
        note: "Best Pitch",
        eventId: EVENT_ID,
        idempotencyKey: "pitch-1",
      },
      org
    );
    assert.equal(orgAward.idempotent, false);
    assert.equal(orgAward.totalPoints, 25);

    // Retrying with the same idempotencyKey returns the existing entry without double-crediting
    const retry = await service.awardManualPoints(
      {
        recipientType: "user",
        recipientId: STUDENT_ID,
        amount: 25,
        reason: "MANUAL_AWARD",
        note: "Best Pitch",
        eventId: EVENT_ID,
        idempotencyKey: "pitch-1",
      },
      org
    );
    assert.equal(retry.idempotent, true);
    assert.equal(db._store.ledger.length, 1);

    // Admin awards points to a club
    const clubAward = await service.awardManualPoints(
      {
        recipientType: "club",
        recipientId: CLUB_ID,
        amount: 100,
        reason: "MANUAL_AWARD",
        note: "Event Host Bonus",
      },
      admin
    );
    assert.equal(clubAward.totalPoints, 100);

    // Admin reverses the student's award (append-only!)
    const reversed = await service.reversePointsEntry(
      orgAward.entry.id,
      { note: "Wrong recipient" },
      admin
    );
    assert.equal(reversed.reversal.amount, -25);
    assert.equal(reversed.reversal.reason, "reversal");
    assert.equal(reversed.totalPoints, 0);
    assert.equal(db._store.ledger.length, 3); // original + club + reversal

    // Cannot reverse the same entry twice or reverse a reversal
    await assert.rejects(
      service.reversePointsEntry(orgAward.entry.id, {}, admin),
      (e) => e instanceof HttpError && e.statusCode === 409
    );
    await assert.rejects(
      service.reversePointsEntry(reversed.reversal.id, {}, admin),
      (e) => e instanceof HttpError && e.statusCode === 409
    );

    const clubHistory = await service.getClubPointsHistory(CLUB_ID, {
      limit: 10,
      offset: 0,
    });
    assert.equal(clubHistory.totalPoints, 100);
    assert.equal(clubHistory.items.length, 1);
  });

  it("points.controller returns 201 on new award and 200 on idempotent replay", async () => {
    let call = 0;
    const controller = createPointsController({
      async awardManualPoints() {
        call += 1;
        return { entry: { id: "e1" }, idempotent: call > 1 };
      },
      async reversePointsEntry() {
        return { reversal: { id: "r1" } };
      },
      async getUserPointsHistory() {
        return { totalPoints: 0, items: [] };
      },
      async getClubPointsHistory() {
        return { totalPoints: 0, items: [] };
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

    const req = {
      user: { id: ADMIN_ID, role: "ADMIN" },
      body: {
        recipientType: "user",
        recipientId: STUDENT_ID,
        amount: 10,
        note: "Bonus",
      },
    };

    await controller.awardPoints(req, res, () => {});
    assert.equal(res.statusCode, 201);

    await controller.awardPoints(req, res, () => {});
    assert.equal(res.statusCode, 200);
  });
});
