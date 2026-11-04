// Refresh mappings/liftosaur-exercises.json from the upstream liftosaur repo in mappings/sources.toml.
//
// Clones the upstream into a temporary directory (deleted when done), reads its base exercises and equipment
// from the source, and prints what changed before overwriting the committed snapshot. Nothing is installed
// or executed from the upstream clone.
//
// Run from this repo's root:
//   pnpm --dir scripts exec tsx refresh-liftosaur-export.ts
// Pass --check to see the changes without writing the snapshot.

import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readSources, repoRoot, withClone } from "./lib/upstream";
import { exportExercises, type Export } from "./export-liftosaur-exercises";

const snapshotPath = resolve(repoRoot, "mappings/liftosaur-exercises.json");
const checkOnly = process.argv.includes("--check");

type Snapshot = Export;

function diffExports(committed: Snapshot, fresh: Snapshot): { added: string[]; removed: string[] } {
  const equipment = (e: Snapshot) => e.equipment.map((x) => `${x.id}=${x.name}`);
  const added = [
    ...fresh.base.filter((n) => !committed.base.includes(n)),
    ...equipment(fresh).filter((n) => !equipment(committed).includes(n)),
  ];
  const removed = [
    ...committed.base.filter((n) => !fresh.base.includes(n)),
    ...equipment(committed).filter((n) => !equipment(fresh).includes(n)),
  ];
  return { added, removed };
}

function main(): void {
  const { liftosaur } = readSources();
  console.log(`upstream: https://github.com/${liftosaur.repo} @ ${liftosaur.ref}`);

  // The fresh export goes in its own temporary directory, removed with the clone.
  const workDir = mkdtempSync(join(tmpdir(), "liftosaur-export-"));
  const freshPath = join(workDir, "liftosaur-exercises.json");
  try {
    // Read-only: the export parses the source and runs none of it, so nothing is installed or executed.
    const fresh: Snapshot = withClone("liftosaur", liftosaur, (dir) => exportExercises(dir));
    writeFileSync(freshPath, JSON.stringify(fresh, null, 2) + "\n");
    const committed: Snapshot | undefined = existsSync(snapshotPath)
      ? JSON.parse(readFileSync(snapshotPath, "utf8"))
      : undefined;

    console.log(
      `\nexport at liftosaur ${fresh.source.commit}: ${fresh.base.length} base, ${fresh.equipment.length} equipment`,
    );
    if (committed) {
      const { added, removed } = diffExports(committed, fresh);
      if (added.length === 0 && removed.length === 0) {
        console.log("no exercise changes since the committed snapshot");
      } else {
        for (const name of added) console.log(`  + ${name}`);
        for (const name of removed) console.log(`  - ${name}`);
        console.log(`${added.length} added, ${removed.length} removed; classify the added names in mappings/exercises.toml`);
      }
    }

    if (checkOnly) {
      console.log("--check: snapshot not written");
      return;
    }
    writeFileSync(snapshotPath, readFileSync(freshPath, "utf8"));
    console.log(`wrote ${snapshotPath}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
