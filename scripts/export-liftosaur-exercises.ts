// Export liftosaur's base exercises and base equipment by reading the source. Nothing is executed and no
// dependencies are installed: the TypeScript parser reads the two literal lists the app defines.
//
//   base exercises: the keys of allExercisesList in src/models/exercise.ts, each one's `name`
//   equipment:      the ids in the `equipments` array in src/types.ts, and each one's display name
//                   from the switch in equipmentName() in src/models/exercise.ts
//
// Variants are not listed. Liftosaur lets any equipment go with any exercise, so a mapping keys on the
// base exercise and treats "<base>, <equipment name>" as an optional override.
//
// Usage (from this repo's root):
//   pnpm --dir scripts exec tsx export-liftosaur-exercises.ts <liftosaur checkout> [output.json]

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";

export interface Equipment {
  id: string;
  name: string;
}

export interface Export {
  source: { commit: string };
  base: string[];
  equipment: Equipment[];
}

function parse(path: string): ts.SourceFile {
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child: ts.Node) => walk(child, visit));
}

function findVariable(file: ts.SourceFile, name: string): ts.Expression {
  let found: ts.Expression | undefined;
  walk(file, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
      found = node.initializer;
    }
  });
  if (!found) throw new Error(`no variable ${name}`);
  return found;
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isAsExpression(current) || ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function stringProperty(object: ts.ObjectLiteralExpression, key: string): string | undefined {
  for (const property of object.properties as readonly ts.ObjectLiteralElementLike[]) {
    if (ts.isPropertyAssignment(property) && property.name.getText() === key) {
      const value = unwrap(property.initializer);
      if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
    }
  }
  return undefined;
}

function baseExercises(exerciseFile: ts.SourceFile): string[] {
  const list = unwrap(findVariable(exerciseFile, "allExercisesList"));
  if (!ts.isObjectLiteralExpression(list)) throw new Error("allExercisesList is not an object literal");
  const names: string[] = list.properties.map((property: ts.ObjectLiteralElementLike) => {
    if (!ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(unwrap(property.initializer))) {
      throw new Error(`unexpected entry in allExercisesList: ${property.getText()}`);
    }
    const name = stringProperty(unwrap(property.initializer) as ts.ObjectLiteralExpression, "name");
    if (name === undefined) throw new Error(`no name for ${property.getText()}`);
    return name;
  });
  return [...new Set(names)].sort();
}

function equipmentIds(typesFile: ts.SourceFile): string[] {
  const list = unwrap(findVariable(typesFile, "equipments"));
  if (!ts.isArrayLiteralExpression(list)) throw new Error("equipments is not an array literal");
  return list.elements.map((element: ts.Expression) => {
    if (!ts.isStringLiteral(element)) throw new Error(`unexpected equipment entry: ${element.getText()}`);
    return element.text;
  });
}

// Reads `case "barbell": return "Barbell"` pairs from equipmentName().
function equipmentNames(exerciseFile: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  walk(exerciseFile, node => {
    if (!ts.isFunctionDeclaration(node) || node.name?.text !== "equipmentName") return;
    walk(node, inner => {
      if (!ts.isCaseClause(inner) || !ts.isStringLiteral(inner.expression)) return;
      const ret = inner.statements.find(ts.isReturnStatement);
      if (ret?.expression && ts.isStringLiteral(ret.expression)) names.set(inner.expression.text, ret.expression.text);
    });
  });
  return names;
}

export function exportExercises(checkoutDir: string): Export {
  const exerciseFile = parse(resolve(checkoutDir, "src/models/exercise.ts"));
  const typesFile = parse(resolve(checkoutDir, "src/types.ts"));
  const names = equipmentNames(exerciseFile);

  const equipment = equipmentIds(typesFile).map(id => {
    const name = names.get(id);
    if (name === undefined) throw new Error(`equipment ${id} has no name in equipmentName()`);
    return { id, name };
  });

  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkoutDir }).toString().trim();
  return { source: { commit }, base: baseExercises(exerciseFile), equipment };
}

if (require.main === module) {
  const checkoutDir = resolve(process.argv[2] ?? ".");
  const outputPath = resolve(process.argv[3] ?? resolve(__dirname, "../mappings/liftosaur-exercises.json"));
  const exported = exportExercises(checkoutDir);
  writeFileSync(outputPath, JSON.stringify(exported, null, 2) + "\n");
  console.log(`${exported.base.length} base exercises, ${exported.equipment.length} equipment -> ${outputPath}`);
}
