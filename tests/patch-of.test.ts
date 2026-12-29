import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseQuery, patchOf } from "@/lib/validation";

describe("patchOf — an edit writes only what it was sent", () => {
  const create = z.object({
    name: z.string().min(2),
    sortOrder: z.number().int().min(0).default(0),
    note: z.string().nullable().optional(),
    lines: z.array(z.string()).default([]),
  });
  const patch = patchOf(create);

  it("adds no defaults", () => {
    expect(patch.parse({ name: "اسم" })).toEqual({ name: "اسم" });
    // What `.partial()` does, and why this exists.
    expect(create.partial().parse({ name: "اسم" })).toEqual({ name: "اسم", sortOrder: 0, lines: [] });
  });

  it("still validates, still clears, still refuses unknown keys", () => {
    expect(patch.safeParse({ sortOrder: -1 }).success).toBe(false);
    expect(patch.parse({ note: null, lines: [] })).toEqual({ note: null, lines: [] });
    expect(patch.safeParse({ nope: 1 }).success).toBe(false);
  });
});

describe("parseQuery — «?status=» is no filter", () => {
  const schema = z.object({ status: z.enum(["new", "done"]).optional(), limit: z.coerce.number().min(1).default(20) });

  it("reads an empty value as one not sent", () => {
    expect(parseQuery(new URLSearchParams("status=&limit="), schema)).toEqual({ limit: 20 });
  });

  it("still refuses a wrong one", () => {
    expect(() => parseQuery(new URLSearchParams("status=foo"), schema)).toThrow();
  });
});
