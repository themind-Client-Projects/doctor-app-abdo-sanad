#!/usr/bin/env tsx
/**
 * Use the API the way the two phone apps will — a bearer token, no cookie — and
 * keep the real replies in `docs/api/mobile-samples.json`.
 *
 *   SAMPLE_PASSWORD=… npx tsx scripts/capture-mobile-samples.ts http://localhost:3006
 *
 * `generate-openapi.ts` publishes the shape and one example of each, so the
 * document shows what the server answers, not what somebody remembers.
 *
 * It BOOKS, PAYS, CANCELS and RATES as the seeded accounts, so it runs against
 * a local server on a seeded database and refuses any other address.
 */
import { writeFileSync } from "node:fs";
import { OPERATIONS } from "./openapi/operations";
import { patientJourney } from "./openapi/patient-journey";
import { providerJourney } from "./openapi/provider-journey";
import { Recorder } from "./openapi/recorder";

const FILE = "docs/api/mobile-samples.json";

async function main() {
  const base = process.argv[2] ?? "http://localhost:3006";
  const password = process.env.SAMPLE_PASSWORD;
  if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw new Error("This writes test bookings: a local server only.");
  if (!password) throw new Error("Set SAMPLE_PASSWORD to the seeded accounts' password.");

  const recorder = new Recorder(base, password);
  // One app at a time while working on a journey: `… provider`.
  const only = process.argv[3];
  if (only !== "provider") await patientJourney(recorder);
  if (only !== "patient") await providerJourney(recorder);

  const missing = Object.entries(OPERATIONS).filter(([key, op]) => op.apps.length > 0 && !recorder.has(key) && !op.noSample).map(([key]) => key);
  const wrong = recorder.problems.length;
  console.log(`${Object.keys(OPERATIONS).length} app operations — ${missing.length} without a reply, ${wrong} unexpected answers`);
  for (const key of missing) console.log(`  no reply: ${key}`);

  if (!only) writeFileSync(FILE, JSON.stringify(recorder.samples(), null, 1) + "\n");
  if (missing.length + wrong > 0) process.exitCode = 1;
}

void main();
