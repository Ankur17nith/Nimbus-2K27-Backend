import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";

/**
 * Seeds or promotes an ADMIN account using environment variables.
 * Never hardcodes credentials or secrets in source code.
 *
 * Required env vars:
 *   ADMIN_EMAIL=admin@example.com
 * Optional env vars:
 *   ADMIN_NAME="Nimbus Admin"
 *   ADMIN_GOOGLE_SUB="google-sub-..."
 */
async function main() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!email) {
    throw new Error("ADMIN_EMAIL environment variable is required to seed an admin");
  }

  const name = process.env.ADMIN_NAME?.trim() || "Nimbus Admin";
  const googleSub = process.env.ADMIN_GOOGLE_SUB?.trim() || null;

  const admin = await prisma.user.upsert({
    where: { email },
    update: {
      role: "ADMIN",
      isActive: true,
      deletedAt: null,
      ...(googleSub ? { googleSub } : {}),
    },
    create: {
      email,
      name,
      role: "ADMIN",
      emailVerified: true,
      isActive: true,
      ...(googleSub ? { googleSub } : {}),
    },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
    },
  });

  console.log("Seeded admin user:", admin);
}

main()
  .catch((err) => {
    console.error("Failed to seed admin:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
