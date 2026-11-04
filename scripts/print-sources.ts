// Print the pinned upstream sources from mappings/sources.toml as `key=value` lines, for the workflow to
// append to $GITHUB_OUTPUT.
//
// Usage (from this repo's root):
//   pnpm --dir scripts exec tsx print-sources.ts

import { readSources } from "./lib/upstream";

const { liftosaur, garmin } = readSources();
console.log(`liftosaur_repo=${liftosaur.repo}`);
console.log(`liftosaur_ref=${liftosaur.ref}`);
console.log(`garmin_repo=${garmin.repo}`);
console.log(`garmin_ref=${garmin.ref}`);
