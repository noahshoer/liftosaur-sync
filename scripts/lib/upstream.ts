// Shared helpers for the exercise scripts: the pinned upstream sources and a temporary shallow clone
// that is deleted when the work is done, whether it succeeds or throws.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";

export const repoRoot = resolve(__dirname, "..", "..");

export interface UpstreamSource {
  repo: string;
  ref: string;
}

export interface Sources {
  liftosaur: UpstreamSource;
  garmin: UpstreamSource;
}

export function readSources(): Sources {
  const sources = parse(readFileSync(resolve(repoRoot, "mappings/sources.toml"), "utf8")) as unknown as Sources;
  const slug = (url: string): string => url.replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "");
  return {
    liftosaur: { ...sources.liftosaur, repo: slug(sources.liftosaur.repo) },
    garmin: { ...sources.garmin, repo: slug(sources.garmin.repo) },
  };
}

export function run(command: string, args: string[], cwd: string): void {
  console.log(`\n$ ${command} ${args.join(" ")}   (in ${cwd})`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit ${result.status ?? result.signal}`);
  }
}

// Clones `source` at its pinned ref into a new temporary directory, runs `work` with that path, and removes
// the directory afterwards. The clone is shallow and never pushed to.
export function withClone<T>(label: string, source: UpstreamSource, work: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), `${label}-`));
  try {
    run("git", ["init", "-q"], dir);
    run("git", ["remote", "add", "origin", `https://github.com/${source.repo}`], dir);
    run("git", ["fetch", "-q", "--depth", "1", "origin", source.ref], dir);
    run("git", ["checkout", "-q", "FETCH_HEAD"], dir);
    return work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    console.log(`removed ${dir}`);
  }
}
