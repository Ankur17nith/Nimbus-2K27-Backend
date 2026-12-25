// Student addresses are the roll number, such as 21bce001@nith.ac.in. Staff use names.
const STUDENT_EMAIL = /^(\d{2}[a-z]{3}\d{3})@nith\.ac\.in$/i;

/**
 * The roll number inside a college email, or null for any other address.
 * @param {string | null | undefined} email
 */
export function rollNumberFromEmail(email) {
  return STUDENT_EMAIL.exec(String(email ?? "").trim())?.[1].toUpperCase() ?? null;
}

/**
 * Saves the roll number of a signed-in student. The college gave them the address
 * and they proved they own it, so the number counts as verified.
 * @param {any} tx
 * @param {{ id: string, email: string, emailVerified: boolean }} user
 */
export async function saveRollNumber(tx, user) {
  const rollNumber = user.emailVerified ? rollNumberFromEmail(user.email) : null;
  if (!rollNumber) return;

  const current = await tx.studentProfile.findUnique({
    where: { userId: user.id },
    select: { verificationStatus: true },
  });
  if (current?.verificationStatus === "VERIFIED") return;

  const holder = await tx.studentProfile.findUnique({
    where: { rollNumber },
    select: { userId: true, verificationStatus: true },
  });
  if (holder && holder.userId !== user.id) {
    if (holder.verificationStatus === "VERIFIED") return;
    // Someone typed in a number that is not theirs. Its owner gets it back.
    await tx.studentProfile.update({
      where: { userId: holder.userId },
      data: { rollNumber: null },
    });
  }

  const data = { rollNumber, verificationStatus: "VERIFIED" };
  if (current) {
    await tx.studentProfile.update({ where: { userId: user.id }, data });
  } else {
    // Two sign-ins at the same moment must not fail each other.
    await tx.studentProfile.createMany({
      data: [{ userId: user.id, ...data }],
      skipDuplicates: true,
    });
  }
}
