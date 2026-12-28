import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadDbConfig } from "../config/db.config.js";
import { PrismaClient } from "../generated/prisma/client.js";

const globalForPrisma = globalThis;

const adapter = new PrismaPg(loadDbConfig());

export const prisma =
  globalForPrisma.prisma ?? new PrismaClient({ adapter });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
