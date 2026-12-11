import { PrismaClient } from "@prisma/client";

declare global {
  var __rentigoPrisma: PrismaClient | undefined;
}

export function getPrismaClient(): PrismaClient | null {
  if (!process.env.DATABASE_URL) {
    return null;
  }
  if (!global.__rentigoPrisma) {
    global.__rentigoPrisma = new PrismaClient({
      log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    });
  }
  return global.__rentigoPrisma;
}

export async function checkDatabaseReady(): Promise<{
  connected: boolean;
  latencyMs: number;
  error?: string;
}> {
  const start = Date.now();
  const client = getPrismaClient();
  if (!client) {
    return {
      connected: false,
      latencyMs: Date.now() - start,
      error: "DATABASE_URL is not configured",
    };
  }
  try {
    await client.$queryRaw`SELECT 1`;
    return {
      connected: true,
      latencyMs: Math.max(1, Date.now() - start),
    };
  } catch (err: any) {
    return {
      connected: false,
      latencyMs: Math.max(1, Date.now() - start),
      error: err?.message || "PostgreSQL connection failed",
    };
  }
}

export function isProductionWithoutDb(): boolean {
  return process.env.NODE_ENV === "production" && !process.env.DATABASE_URL;
}
