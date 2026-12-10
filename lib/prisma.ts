import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as typeof globalThis & {
  nexusPrisma?: PrismaClient;
};

function createPrismaClient() {
  const adapter = new PrismaBetterSqlite3({
    url: process.env.NEXUS_DATABASE_URL ?? "file:./data/nexus-workspace.sqlite",
  });

  return new PrismaClient({ adapter });
}

export const prisma = globalForPrisma.nexusPrisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.nexusPrisma = prisma;
}
