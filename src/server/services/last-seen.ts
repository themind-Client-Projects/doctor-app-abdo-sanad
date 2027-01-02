import { prisma } from "@/lib/prisma";

const EVERY_MS = 60_000;

/**
 * «المستخدمون النشطون» — stamps a person as here now, at most once a minute.
 *
 * Await it. A serverless instance is frozen once its reply is sent: a write left
 * running then holds its connection, and the lock on the person's row, for
 * minutes — and a handful of those stop the whole site. For the same reason it
 * is ONE statement (Prisma's `updateMany` opens a transaction around itself),
 * and a page whose calls arrive together writes once: `seen` is the value just
 * read, and the condition is asked again in the database.
 *
 * Never throws: not being counted must not fail the request that carried it.
 */
export async function markSeen(userId: string, seen: Date | null): Promise<void> {
  const now = new Date();
  const due = new Date(now.getTime() - EVERY_MS);
  if (seen && seen > due) return;
  try {
    await prisma.$executeRaw`
      UPDATE "User" SET "lastSeenAt" = ${now}
      WHERE "id" = ${userId} AND ("lastSeenAt" IS NULL OR "lastSeenAt" <= ${due})`;
  } catch (error) {
    console.error("[last-seen]", error instanceof Error ? error.message : error);
  }
}
