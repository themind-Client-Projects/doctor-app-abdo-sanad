import { afterAll } from "vitest";
import { noticeCreated } from "@/server/services/patient-notices";

/**
 * The DB tests act on real seeded patients, and moving an order now writes a
 * notice into that patient's inbox. Removed by id, so nothing the test did not
 * cause is ever touched.
 */
const ids: string[] = [];
noticeCreated.listener = (id) => ids.push(id);

afterAll(async () => {
  if (ids.length === 0) return;
  const { prisma } = await import("@/lib/prisma");
  await prisma.notification.deleteMany({ where: { id: { in: ids } } });
});
