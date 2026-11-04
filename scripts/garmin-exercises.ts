// Check the Liftosaur <-> Garmin FIT exercise mapping, in both directions.
//
// Usage (from this repo's root):
//   pnpm --dir scripts exec tsx garmin-exercises.ts                 print the Garmin category -> names as JSON
//   pnpm --dir scripts exec tsx garmin-exercises.ts --check         check the mapping; exit 1 on any problem
//   pnpm --dir scripts exec tsx garmin-exercises.ts --write-backlog rewrite mappings/garmin-backlog.txt
//
// Options:
//   --types <file>    Garmin SDK types.d.ts. Without it, the SDK is cloned at the pin in mappings/sources.toml
//                     into a temporary directory that is deleted afterwards.
//   --mapping <file>  default mappings/exercises.toml
//   --export <file>   default mappings/liftosaur-exercises.json (written by export-liftosaur-exercises.ts)
//   --backlog <file>  default mappings/garmin-backlog.txt
//
// Liftosaur side: every base exercise is in exactly one of [exact], [approximate] or [unknown].names, and
// every key is a base exercise, or "<base>, <equipment name>" for a base and equipment from the export.
//
// Garmin side: every Garmin CATEGORY.NAME is the target of a mapping entry, matched by an [garmin] ignore
// rule (each with a reason), or listed in the backlog file. A name in none of those fails the check, and so
// does a backlog entry that is now mapped or gone from the SDK.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "smol-toml";
import { readSources, repoRoot, withClone } from "./lib/upstream";

type Garmin = Record<string, string[]>;

interface Target {
  category?: string;
  exercise?: string;
}

interface MappingData {
  exact?: Record<string, Target>;
  approximate?: Record<string, Target>;
  unknown?: { names?: string[] };
  garmin?: {
    ignore_categories?: Record<string, string>;
    ignore_patterns?: Record<string, string>;
    ignore?: Record<string, string>;
  };
}

interface Export {
  source: { commit: string };
  base: string[];
  equipment: { id: string; name: string }[];
}

const TIERS = ["exact", "approximate"] as const;

function screaming(pascal: string): string {
  return pascal
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toUpperCase();
}

// Garmin's SDK declares one union type per category: `export type BenchPressExerciseName = number | "x" | ...`.
function extract(typesText: string): Garmin {
  const categories: Garmin = {};
  const enumRe = /export type (\w+)ExerciseName = number(.*?);/gs;
  const valueRe = /\|\s*"(\w+)"\s*(\/\*\*(.*?)\*\/)?/g;
  for (const match of typesText.matchAll(enumRe)) {
    const names = new Set<string>();
    for (const value of match[2].matchAll(valueRe)) {
      // Values marked "Deprecated do not use" are left out.
      const note = value[3] ?? "";
      if (!note.includes("Deprecated")) names.add(screaming(value[1]));
    }
    categories[screaming(match[1])] = [...names].sort();
  }
  if (Object.keys(categories).length === 0) throw new Error("no *ExerciseName types found in the Garmin SDK types");
  return Object.fromEntries(Object.entries(categories).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// Shell-style glob for ignore_patterns, where * matches any run of characters and ? one character.
function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

const repr = (value: unknown): string => `'${String(value)}'`;

function checkTarget(label: string, target: Target, garmin: Garmin, problems: string[]): void {
  if (target.category === undefined || !(target.category in garmin)) {
    problems.push(`${label}: unknown category ${repr(target.category)}`);
    return;
  }
  const { category } = target;
  if (target.exercise !== undefined && !garmin[category].includes(target.exercise)) {
    problems.push(`${label}: ${repr(target.exercise)} is not a ${category} exercise`);
  }
}

// A key "<base>, <equipment name>" overrides one exercise with one equipment choice.
function isVariantKey(key: string, exported: Export): boolean {
  const separator = key.lastIndexOf(", ");
  if (separator === -1) return false;
  const base = key.slice(0, separator);
  const equipment = key.slice(separator + 2);
  return new Set(exported.base).has(base) && exported.equipment.some(e => e.name === equipment);
}

function checkLiftosaur(data: MappingData, exported: Export, garmin: Garmin, problems: string[]): Record<string, number> {
  const bases = new Set(exported.base);
  const seen = new Map<string, string>();

  for (const tier of TIERS) {
    for (const [key, target] of Object.entries(data[tier] ?? {})) {
      const label = `[${tier}] ${repr(key)}`;
      if (bases.has(key)) {
        if (seen.has(key)) problems.push(`${label}: already classified in ${seen.get(key)}`);
        seen.set(key, `[${tier}]`);
      } else if (!isVariantKey(key, exported)) {
        problems.push(`${label}: not a base exercise, or a base with a known equipment name, in the export`);
      }
      checkTarget(label, target, garmin, problems);
    }
  }

  for (const name of data.unknown?.names ?? []) {
    const label = `[unknown] ${repr(name)}`;
    if (!bases.has(name)) {
      problems.push(`${label}: not a base exercise in the export`);
    } else if (seen.has(name)) {
      problems.push(`${label}: already classified in ${seen.get(name)}`);
    } else {
      seen.set(name, "[unknown]");
    }
  }

  for (const name of [...bases].sort()) {
    if (!seen.has(name)) problems.push(`${repr(name)}: not classified in exact, approximate or unknown`);
  }

  const counts: Record<string, number> = { exact: 0, approximate: 0, unknown: 0 };
  for (const tier of [...seen.values()]) {
    const key = tier.slice(1, -1);
    counts[key] += 1;
  }
  return counts;
}

// Garmin CATEGORY.NAME refs that are neither the target of a mapping nor matched by an ignore rule.
function garminUncovered(data: MappingData, garmin: Garmin, problems: string[]): { uncovered: string[]; mapped: number; ignoredByRule: number } {
  const referenced = new Set<string>();
  for (const tier of TIERS) {
    for (const target of Object.values(data[tier] ?? {})) {
      if (target.exercise !== undefined) referenced.add(`${target.category}.${target.exercise}`);
    }
  }
  const rules = data.garmin ?? {};
  const ignoreCategories = rules.ignore_categories ?? {};
  const ignorePatterns = Object.keys(rules.ignore_patterns ?? {}).map(globToRegExp);
  const ignore = rules.ignore ?? {};
  const allRefs = Object.entries(garmin).flatMap(([c, names]) => names.map((e) => `${c}.${e}`));

  for (const category of Object.keys(ignoreCategories)) {
    if (!(category in garmin)) problems.push(`[garmin.ignore_categories] ${repr(category)} is not a Garmin category`);
  }
  for (const name of Object.keys(ignore)) {
    const [category, exercise] = [name.slice(0, name.indexOf(".")), name.slice(name.indexOf(".") + 1)];
    if (!garmin[category]?.includes(exercise)) problems.push(`[garmin.ignore] ${repr(name)} is not a Garmin exercise`);
  }
  for (const ref of referenced) {
    const [category, exercise] = [ref.slice(0, ref.indexOf(".")), ref.slice(ref.indexOf(".") + 1)];
    if (!garmin[category]?.includes(exercise)) problems.push(`mapping targets ${repr(ref)}, which is not a Garmin exercise`);
  }
  for (const pattern of Object.keys(rules.ignore_patterns ?? {})) {
    const regex = globToRegExp(pattern);
    if (!allRefs.some((ref) => regex.test(ref))) problems.push(`[garmin.ignore_patterns] ${repr(pattern)} matches no Garmin exercise`);
  }

  const uncovered: string[] = [];
  let ignoredByRule = 0;
  for (const ref of allRefs) {
    const category = ref.slice(0, ref.indexOf("."));
    if (referenced.has(ref)) continue;
    if (category in ignoreCategories || ref in ignore || ignorePatterns.some((r) => r.test(ref))) {
      ignoredByRule += 1;
      continue;
    }
    uncovered.push(ref);
  }
  return { uncovered, mapped: referenced.size, ignoredByRule };
}

function checkGarmin(data: MappingData, garmin: Garmin, backlog: Set<string>, problems: string[], notes: string[]): void {
  const { uncovered, mapped, ignoredByRule } = garminUncovered(data, garmin, problems);
  const uncoveredSet = new Set(uncovered);
  for (const ref of [...uncovered].filter((r) => !backlog.has(r)).sort()) {
    problems.push(`Garmin ${ref}: not mapped, not ignored, not in the backlog (map it, add a rule, or run --write-backlog)`);
  }
  for (const ref of [...backlog].filter((r) => !uncoveredSet.has(r)).sort()) {
    problems.push(`backlog entry ${repr(ref)} is mapped, ignored or gone from the SDK; remove it`);
  }
  const total = Object.values(garmin).reduce((sum, names) => sum + names.length, 0);
  notes.push(`Garmin: ${total} names; ${mapped} mapped, ${ignoredByRule} ignored by rule, ${uncovered.length} in the backlog`);
}

function check(garmin: Garmin, data: MappingData, exported: Export, backlog: Set<string>): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  const counts = checkLiftosaur(data, exported, garmin, problems);
  checkGarmin(data, garmin, backlog, problems, notes);
  notes.unshift(
    `${exported.base.length} base exercises: ${counts.exact} exact, ${counts.approximate} approximate, ` +
      `${counts.unknown} unknown; ${exported.equipment.length} equipment in the export`,
  );
  return { problems, notes };
}

function option(argv: string[], flag: string, fallback: string): string {
  const index = argv.indexOf(flag);
  if (index === -1) return resolve(repoRoot, fallback);
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} needs a path`);
  return resolve(repoRoot, value);
}

function readTypes(argv: string[]): Garmin {
  if (argv.includes("--types")) return extract(readFileSync(option(argv, "--types", ""), "utf8"));
  // The clone is removed as soon as the types are read.
  return withClone("garmin-fit-sdk", readSources().garmin, (dir) =>
    extract(readFileSync(resolve(dir, "src/types/types.d.ts"), "utf8")),
  );
}

function readBacklog(path: string): Set<string> {
  if (!existsSync(path)) return new Set();
  return new Set(readFileSync(path, "utf8").split("\n").map((line: string) => line.trim()).filter(Boolean));
}

function main(argv: string[]): number {
  const garmin = readTypes(argv);
  const mappingPath = option(argv, "--mapping", "mappings/exercises.toml");
  const exportPath = option(argv, "--export", "mappings/liftosaur-exercises.json");
  const backlogPath = option(argv, "--backlog", "mappings/garmin-backlog.txt");

  if (argv.includes("--write-backlog")) {
    const data = parse(readFileSync(mappingPath, "utf8")) as MappingData;
    const { uncovered } = garminUncovered(data, garmin, []);
    writeFileSync(backlogPath, uncovered.sort().join("\n") + "\n");
    console.error(`wrote ${uncovered.length} backlog entries to ${backlogPath}`);
    return 0;
  }
  if (!argv.includes("--check")) {
    console.log(JSON.stringify(garmin, null, 2));
    return 0;
  }

  const data = parse(readFileSync(mappingPath, "utf8")) as MappingData;
  const exported = JSON.parse(readFileSync(exportPath, "utf8")) as Export;
  const { problems, notes } = check(garmin, data, exported, readBacklog(backlogPath));
  for (const note of notes) console.error(`note: ${note}`);
  for (const problem of problems) console.error(`error: ${problem}`);
  console.error(`${problems.length} problem(s)`);
  return problems.length > 0 ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
