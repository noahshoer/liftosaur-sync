// Fail if the committed Liftosaur export lists different base exercises or equipment from a fresh export.
//
// The `source` commit is ignored, so an upstream commit that changes no exercises does not fail.
//
// Usage (from this repo's root):
//   pnpm --dir scripts exec tsx check-export-fresh.ts <committed.json> <fresh.json>

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Export } from "./export-liftosaur-exercises";

function read(path: string): Export {
  return JSON.parse(readFileSync(resolve(path), "utf8")) as Export;
}

function entries(exported: Export): Set<string> {
  return new Set([...exported.base, ...exported.equipment.map(e => `${e.id}=${e.name}`)]);
}

function missingFrom(from: Set<string>, other: Set<string>): string[] {
  return [...from].filter(name => !other.has(name)).sort();
}

const [committedPath, freshPath] = process.argv.slice(2);
if (!committedPath || !freshPath) {
  console.error("usage: check-export-fresh.ts <committed.json> <fresh.json>");
  process.exit(2);
}

const committed = read(committedPath);
const fresh = read(freshPath);
const oldEntries = entries(committed);
const newEntries = entries(fresh);
const added = missingFrom(newEntries, oldEntries);
const removed = missingFrom(oldEntries, newEntries);

if (added.length === 0 && removed.length === 0) {
  console.log(`export is current (liftosaur ${fresh.source.commit})`);
} else {
  for (const name of added) console.log(`added upstream: ${name}`);
  for (const name of removed) console.log(`removed upstream: ${name}`);
  console.log(`update mappings/liftosaur-exercises.json and classify the changes (liftosaur ${fresh.source.commit})`);
  process.exit(1);
}
