#!/usr/bin/env tsx
/**
 * Write the API documents an app developer builds from.
 *
 *   npm run openapi
 *
 *   docs/api/openapi.patient.json    the patient app
 *   docs/api/openapi.provider.json   doctor, lab, pharmacy, radiology, nurse, driver
 *   docs/api/openapi.json            every endpoint, the owner's and the employee's too
 *   docs/api/SCREENS.md              each screen of the web, and what it calls
 *
 * Nothing in them is remembered by hand except each operation's purpose:
 *
 *   - paths, methods, inputs and allowed roles are read from the route files;
 *   - replies are read from the types of what each handler sends;
 *   - the examples are what a server really answered, recorded by
 *     `scripts/capture-mobile-samples.ts` and held against those types.
 *
 * It stops rather than publish an app operation with no purpose, no reply, or
 * an input it could not describe. Import the files into Postman or Swagger UI,
 * or give them to openapi-generator for a typed Swift or Kotlin client.
 */
import { writeFileSync } from "node:fs";
import { buildDocuments } from "./openapi/build";

async function main() {
  const { files, missing, screens } = await buildDocuments();
  if (missing.length > 0) {
    console.error(`Not written — ${missing.length} gap(s):\n  ${missing.join("\n  ")}`);
    process.exit(1);
  }
  for (const [name, doc] of Object.entries(files)) {
    writeFileSync(`docs/api/${name}`, JSON.stringify(doc, null, 2) + "\n");
    console.log(`docs/api/${name} — ${Object.values(doc.paths).flatMap(Object.keys).length} operations`);
  }
  writeFileSync("docs/api/SCREENS.md", screens);
  process.exit(0);
}

void main();
