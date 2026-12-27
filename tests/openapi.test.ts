import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDocuments } from "../scripts/openapi/build";

/**
 * The documents an app developer builds from say what the server does today.
 *
 * They had drifted: booking a visit was in neither, nine bodies were
 * undescribed, and an endpoint that did not exist was. A route that changes
 * now fails here until `npm run openapi` is run and the result committed.
 */
describe("docs/api", () => {
  it("describes every endpoint as the code serves it", async () => {
    const { files, missing, screens } = await buildDocuments();
    expect(missing).toEqual([]);
    for (const [name, doc] of Object.entries(files)) {
      const committed = JSON.parse(readFileSync(`docs/api/${name}`, "utf8"));
      expect(committed, `${name} is out of date — run: npm run openapi`).toEqual(JSON.parse(JSON.stringify(doc)));
    }
    expect(readFileSync("docs/api/SCREENS.md", "utf8"), "SCREENS.md is out of date — run: npm run openapi").toBe(screens);
  }, 60_000);
});
