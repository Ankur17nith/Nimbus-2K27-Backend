import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { rollNumberFromEmail, saveRollNumber } from "../src/services/rollNumber.service.js";

function makeTx(profiles = []) {
  const find = (where) => profiles.find((p) => Object.entries(where).every(([k, v]) => p[k] === v));
  return {
    profiles,
    studentProfile: {
      findUnique: async ({ where }) => find(where) ?? null,
      update: async ({ where, data }) => Object.assign(find(where), data),
      createMany: async ({ data }) => profiles.push(...data),
    },
  };
}
const user = { id: "me", email: "21bce001@nith.ac.in", emailVerified: true };

describe("roll number from the college email", () => {
  it("reads student addresses only", () => {
    assert.equal(rollNumberFromEmail("21bce001@nith.ac.in"), "21BCE001");
    assert.equal(rollNumberFromEmail(" 23BCS045@NITH.AC.IN "), "23BCS045");
    for (const email of [
      "asha@nith.ac.in",
      "21bce001@gmail.com",
      "21bce001@nith.ac.in.evil.com",
      "x21bce001@nith.ac.in",
      "21bce0011@nith.ac.in",
      null,
    ]) {
      assert.equal(rollNumberFromEmail(email), null, String(email));
    }
  });

  it("saves it as verified, for a new and an existing profile", async () => {
    const fresh = makeTx();
    await saveRollNumber(fresh, user);
    assert.deepEqual(fresh.profiles, [
      { userId: "me", rollNumber: "21BCE001", verificationStatus: "VERIFIED" },
    ]);

    const typed = makeTx([
      { userId: "me", rollNumber: "WRONG", department: "Civil", verificationStatus: "UNVERIFIED" },
    ]);
    await saveRollNumber(typed, user);
    assert.equal(typed.profiles[0].rollNumber, "21BCE001");
    assert.equal(typed.profiles[0].department, "Civil");
  });

  it("gives the number back to its owner, but never touches a verified one", async () => {
    const taken = makeTx([{ userId: "other", rollNumber: "21BCE001", verificationStatus: "UNVERIFIED" }]);
    await saveRollNumber(taken, user);
    assert.equal(taken.profiles[0].rollNumber, null);
    assert.equal(taken.profiles[1].rollNumber, "21BCE001");

    const locked = makeTx([{ userId: "other", rollNumber: "21BCE001", verificationStatus: "VERIFIED" }]);
    await saveRollNumber(locked, user);
    assert.equal(locked.profiles.length, 1);

    const corrected = makeTx([{ userId: "me", rollNumber: "21BCE999", verificationStatus: "VERIFIED" }]);
    await saveRollNumber(corrected, user);
    assert.equal(corrected.profiles[0].rollNumber, "21BCE999");
  });

  it("ignores an email nobody has verified", async () => {
    const tx = makeTx();
    await saveRollNumber(tx, { ...user, emailVerified: false });
    assert.equal(tx.profiles.length, 0);
  });
});
