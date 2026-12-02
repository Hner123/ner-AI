import { z } from "zod";

import type { Prisma, PrismaClient } from "../../generated/prisma/client";

// No runtime database import: the UI can also reuse the limits and schemas.
export const MAX_INSTRUCTIONS_CHARS = 4000;
export const MAX_MEMORY_CHARS = 300;
export const MAX_MEMORIES = 50;

export const instructionsSchema = z.object({
  instructions: z.string().max(MAX_INSTRUCTIONS_CHARS).trim(),
});

export function cleanMemory(value: string): string {
  return value.replace(/\s+/gu, " ").replace(/\p{Cc}|\p{Cf}/gu, "").replace(/\s+/gu, " ").trim();
}

export const memoryFactSchema = z.string().transform(cleanMemory)
  .pipe(z.string().min(1).max(MAX_MEMORY_CHARS));

type MemoryDb = Pick<Prisma.TransactionClient, "botMemory">;

export function listMemories(db: MemoryDb, userId: string) {
  return db.botMemory.findMany({
    where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_MEMORIES, select: { id: true, content: true, createdAt: true },
  });
}

export function forgetMemory(db: MemoryDb, userId: string, id: string) {
  return db.botMemory.deleteMany({ where: { id, userId } });
}

export function clearMemories(db: MemoryDb, userId: string) {
  return db.botMemory.deleteMany({ where: { userId } });
}

export async function rememberFact(db: PrismaClient, userId: string, fact: string) {
  const parsed = memoryFactSchema.safeParse(fact);
  if (!parsed.success) return "invalid" as const;
  const content = parsed.data;
  return db.$transaction(async (tx) => {
    // Serialize count/check/insert across tool calls and worker processes.
    // Compatible with FK key-share locks; also coordinates with bot setup.
    const users = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    if (!users.length) return "unavailable" as const;
    if (await tx.botMemory.findFirst({ where: { userId, content }, select: { id: true } })) {
      return "exists" as const;
    }
    if (await tx.botMemory.count({ where: { userId } }) >= MAX_MEMORIES) return "full" as const;
    await tx.botMemory.create({ data: { userId, content } });
    return "saved" as const;
  }, { isolationLevel: "ReadCommitted" });
}

// References always resolve against a turn's original snapshot, never a fresh
// list whose numbering might have shifted after another tool call or deletion.
export function memoryAtRef<T>(memories: readonly T[], ref: number): T | undefined {
  return Number.isSafeInteger(ref) && ref > 0 ? memories[ref - 1] : undefined;
}

type MemoryCommand =
  | { kind: "new" | "memory" | "help" | "forget-all" | "forget-usage" }
  | { kind: "forget"; ref: number };

export function parseMemoryCommand(text: string): MemoryCommand | null {
  const [word, ...args] = text.trim().split(/\s+/u);
  switch (word.toLowerCase()) {
    case "/new": return { kind: "new" };
    case "/memory": return { kind: "memory" };
    case "/help": return { kind: "help" };
    case "/forget": {
      if (args.length === 1 && args[0].toLowerCase() === "all") return { kind: "forget-all" };
      if (args.length === 1 && /^[1-9]\d*$/u.test(args[0]) && Number.isSafeInteger(Number(args[0]))) {
        return { kind: "forget", ref: Number(args[0]) };
      }
      return { kind: "forget-usage" };
    }
    default: return null;
  }
}
