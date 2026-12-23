import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { hashPassword } from "../src/utils/password.js";

// Dev-only password for every seeded account (override with SEED_PASSWORD).
export const DEFAULT_SEED_PASSWORD = "Nimbus#Dev2K27";

async function seedUsers() {
  const passwordHash = await hashPassword(
    process.env.SEED_PASSWORD || DEFAULT_SEED_PASSWORD
  );
  const adminEmail =
    process.env.POINTS_ADMIN_EMAIL || "admin@nimbus.local";

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      role: "ADMIN",
      isActive: true,
      emailVerified: true,
    },
    create: {
      email: adminEmail,
      passwordHash,
      emailVerified: true,
      name: "Nimbus Points Admin",
      role: "ADMIN",
      googleSub: null,
    },
  });

  const organizer = await prisma.user.upsert({
    where: { email: "organizer@nimbus.local" },
    update: { role: "ORGANIZER", isActive: true },
    create: {
      email: "organizer@nimbus.local",
      passwordHash,
      emailVerified: true,
      name: "Event Organizer",
      role: "ORGANIZER",
      googleSub: null,
    },
  });

  const student1 = await prisma.user.upsert({
    where: { email: "student1@nimbus.local" },
    update: { role: "STUDENT", isActive: true },
    create: {
      email: "student1@nimbus.local",
      passwordHash,
      emailVerified: true,
      name: "Aarav Sharma",
      role: "STUDENT",
      googleSub: null,
      studentProfile: {
        create: {
          rollNumber: "24BCE001",
          department: "CSE",
          yearOfStudy: 2,
          verificationStatus: "VERIFIED",
        },
      },
    },
  });

  const student2 = await prisma.user.upsert({
    where: { email: "student2@nimbus.local" },
    update: { role: "STUDENT", isActive: true },
    create: {
      email: "student2@nimbus.local",
      passwordHash,
      emailVerified: true,
      name: "Diya Verma",
      role: "STUDENT",
      googleSub: null,
      studentProfile: {
        create: {
          rollNumber: "24BEC014",
          department: "ECE",
          yearOfStudy: 2,
          verificationStatus: "PENDING",
        },
      },
    },
  });

  return { admin, organizer, student1, student2 };
}

async function seedClubsAndMemberships({ organizer, student1, student2 }) {
  const robotics = await prisma.club.upsert({
    where: { name: "Robotics Club" },
    update: { isActive: true },
    create: {
      name: "Robotics Club",
      description: "Autonomous bots, embedded systems, and hardware sprints.",
    },
  });

  const aiClub = await prisma.club.upsert({
    where: { name: "AI & ML Club" },
    update: { isActive: true },
    create: {
      name: "AI & ML Club",
      description: "Applied machine learning, data pipelines, and model labs.",
    },
  });

  const designClub = await prisma.club.upsert({
    where: { name: "Design Collective" },
    update: { isActive: true },
    create: {
      name: "Design Collective",
      description: "UI/UX, brand systems, and interactive media.",
    },
  });

  const memberships = [
    { clubId: robotics.id, userId: organizer.id, memberRole: "LEAD" },
    { clubId: robotics.id, userId: student1.id, memberRole: "MEMBER" },
    { clubId: aiClub.id, userId: student2.id, memberRole: "MEMBER" },
  ];

  for (const m of memberships) {
    await prisma.clubMembership.upsert({
      where: { clubId_userId: { clubId: m.clubId, userId: m.userId } },
      update: { status: "ACTIVE", memberRole: m.memberRole },
      create: {
        clubId: m.clubId,
        userId: m.userId,
        status: "ACTIVE",
        memberRole: m.memberRole,
      },
    });
  }

  return { robotics, aiClub, designClub };
}

async function seedEvents({ organizer, robotics }) {
  const eventId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

  const event = await prisma.event.upsert({
    where: { id: eventId },
    update: {
      status: "PUBLISHED",
      pointTier: "FLAGSHIP",
    },
    create: {
      id: eventId,
      title: "Nimbus Flagship Hackathon",
      type: "hackathon",
      description: "24-hour inter-club build sprint.",
      venue: "Main Auditorium",
      startTime: new Date("2026-11-10T09:00:00.000Z"),
      endTime: new Date("2026-11-11T09:00:00.000Z"),
      pointTier: "FLAGSHIP",
      status: "PUBLISHED",
      clubId: robotics.id,
      createdById: organizer.id,
      publishedAt: new Date("2026-11-01T10:00:00.000Z"),
    },
  });

  await prisma.eventOrganizer.upsert({
    where: { eventId_userId: { eventId: event.id, userId: organizer.id } },
    update: {},
    create: {
      eventId: event.id,
      userId: organizer.id,
    },
  });

  return event;
}

async function seedStudentPoints({ admin, student1, student2, event }) {
  const entries = [
    {
      idempotencyKey: "seed:points:student1:hackathon",
      userId: student1.id,
      amount: 60,
      reason: "WINNER_BONUS",
      note: "Seeded hackathon rank 1 winner bonus",
      eventId: event.id,
      awardedById: admin.id,
    },
    {
      idempotencyKey: "seed:points:student2:hackathon",
      userId: student2.id,
      amount: 40,
      reason: "WINNER_BONUS",
      note: "Seeded hackathon rank 2 winner bonus",
      eventId: event.id,
      awardedById: admin.id,
    },
  ];

  for (const entry of entries) {
    await prisma.pointsLedger.upsert({
      where: { idempotencyKey: entry.idempotencyKey },
      update: {},
      create: entry,
    });
  }
}

async function seedEventClubRankings({ admin, event, robotics, aiClub, designClub }) {
  const standings = [
    { clubId: aiClub.id, rank: 1 },
    { clubId: robotics.id, rank: 2 },
    { clubId: designClub.id, rank: 3 },
  ];

  for (const row of standings) {
    await prisma.eventClubRanking.upsert({
      where: { eventId_clubId: { eventId: event.id, clubId: row.clubId } },
      update: {
        rank: row.rank,
        updatedById: admin.id,
      },
      create: {
        eventId: event.id,
        clubId: row.clubId,
        rank: row.rank,
        updatedById: admin.id,
      },
    });
  }
}

async function main() {
  const users = await seedUsers();
  const clubs = await seedClubsAndMemberships(users);
  const event = await seedEvents({ organizer: users.organizer, robotics: clubs.robotics });

  await seedStudentPoints({
    admin: users.admin,
    student1: users.student1,
    student2: users.student2,
    event,
  });

  await seedEventClubRankings({
    admin: users.admin,
    event,
    robotics: clubs.robotics,
    aiClub: clubs.aiClub,
    designClub: clubs.designClub,
  });

  console.log("Seed completed successfully.");
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
