import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { markSeen } from "@/server/services/last-seen";

/**
 * On 2027-01-02 the live site stopped answering: this write was started and not
 * awaited, the serverless instance froze after its reply, and the write kept its
 * connection and its row lock for twelve minutes.
 */
let id: string;
const read = async () => (await prisma.user.findUniqueOrThrow({ where: { id } })).lastSeenAt;

beforeAll(async () => {
  id = (await prisma.user.create({ data: { name: "آخر ظهور", phone: `test-seen-${Date.now()}`, role: "PATIENT" } })).id;
});
beforeEach(() => prisma.user.update({ where: { id }, data: { lastSeenAt: null } }));
afterAll(async () => {
  await prisma.user.delete({ where: { id } });
});

describe("last seen", () => {
  it("stamps the real time, and is finished when it returns", async () => {
    await markSeen(id, null);
    expect(Math.abs(Date.now() - (await read())!.getTime())).toBeLessThan(10_000);
  });

  it("asks the database nothing when the person was seen within the minute", async () => {
    const write = vi.spyOn(prisma, "$executeRaw");
    await markSeen(id, new Date(Date.now() - 30_000));
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
    expect(await read()).toBeNull();
  });

  it("writes once for a page whose calls arrive together", async () => {
    const first = new Date(Date.now() - 5 * 60_000);
    await prisma.user.update({ where: { id }, data: { lastSeenAt: first } });
    await markSeen(id, first);
    const stamped = (await read())!.getTime();
    await new Promise((r) => setTimeout(r, 20));
    await Promise.all(Array.from({ length: 12 }, () => markSeen(id, first)));
    expect((await read())!.getTime()).toBe(stamped);
  });

  it("does not fail the request it came with", async () => {
    const write = vi.spyOn(prisma, "$executeRaw").mockRejectedValueOnce(new Error("down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(markSeen(id, null)).resolves.toBeUndefined();
    write.mockRestore();
    log.mockRestore();
  });
});

it("no server code starts a database write without waiting for it", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
  const loose = files("src").filter((f) => /\bvoid\s+(prisma|tx)\b/.test(readFileSync(f, "utf8")));
  expect(loose).toEqual([]);
});
