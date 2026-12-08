#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const DASHBOARD = "apps/dashboard";
const DASHBOARD_ALIAS = "@/";
const EXTENSIONS = new Set([".ts", ".tsx"]);
const MODULE_EXTENSIONS = [".ts", ".tsx"];
const EFFECT_NAMES = new Set(["useEffect", "useLayoutEffect"]);
const REQUEST_PREFIX =
  /^(?:fetch|request|get|list|read|preview|load|save|create|delete|remove|revoke|restore|sign|continue|submit|issue|rotate|post|put|patch|resolve|update)(?:[A-Z]|$)/;

function isClientModule(specifier) {
  const base = specifier.split("/").pop() ?? "";
  return /(?:^|-)(?:client|api)\.tsx?$/.test(base);
}

function scriptKindOf(filename) {
  return path.extname(filename) === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function parse(filename, text) {
  return ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, scriptKindOf(filename));
}

function lineOf(text, pos) {
  let line = 1;
  const end = Math.min(pos, text.length);
  for (let index = 0; index < end; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

function importSpecifierOf(statement) {
  if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return null;
  return statement.moduleSpecifier.text;
}

function moduleCandidates(base) {
  if (/\.(?:m?tsx?|jsx?)$/.test(base)) return [base];
  return [
    ...MODULE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...MODULE_EXTENSIONS.map((extension) => path.join(base, `index${extension}`)),
  ];
}

function fileAt(candidates) {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function importedBindings(sourceFile) {
  const bindings = [];
  for (const statement of sourceFile.statements) {
    const specifier = importSpecifierOf(statement);
    if (specifier === null) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) bindings.push({ specifier, name: clause.name.text, namespaced: false });
    const named = clause.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const element of named.elements) {
        if (element.isTypeOnly) continue;
        bindings.push({ specifier, name: element.name.text, namespaced: false });
      }
    }
    if (named && ts.isNamespaceImport(named)) {
      bindings.push({ specifier, name: named.name.text, namespaced: true });
    }
  }
  return bindings;
}

function topLevelDeclarations(sourceFile) {
  const declared = [];
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      declared.push([statement.name.text, statement]);
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) {
        declared.push([declaration.name.text, declaration]);
      }
    }
  }
  return declared;
}

function isFunctionLike(node) {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function declaresName(name, nameNode) {
  if (ts.isIdentifier(nameNode)) return nameNode.text === name;
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === name) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(nameNode);
  return found;
}

function isDeclarationSite(identifier) {
  const parent = identifier.parent;
  if (parent === undefined) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === identifier) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === identifier) return true;
  if (ts.isVariableDeclaration(parent) && parent.name === identifier) return true;
  if (ts.isFunctionDeclaration(parent) && parent.name === identifier) return true;
  if (ts.isParameter(parent) && parent.name === identifier) return true;
  if (!ts.isImportSpecifier(parent) && !ts.isImportClause(parent)) return false;
  return true;
}

function isLogicalOperator(kind) {
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken
  );
}

function reachOf(sourceFile, filename, index, broad = false) {
  const imported = new Map();
  for (const binding of importedBindings(sourceFile)) {
    imported.set(
      binding.name,
      index.bindingNetworks(binding.specifier, binding.namespaced ? "*" : binding.name, filename),
    );
  }
  const memo = new Map();

  const declarationOf = (from, name) => {
    let current = from.parent;
    while (current !== undefined) {
      if (isFunctionLike(current)) {
        for (const parameter of current.parameters) {
          if (declaresName(name, parameter.name)) return { kind: "parameter" };
        }
      }
      const statements = Array.isArray(current.statements) ? current.statements : null;
      if (statements !== null) {
        for (const statement of statements) {
          if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
              if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
                return { kind: "declaration", node: declaration };
              }
            }
          }
          if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
            return { kind: "declaration", node: statement };
          }
        }
      }
      current = current.parent;
    }
    return null;
  };

  const nameReaches = (name, from, deep) => {
    if (name === "fetch") return true;
    if (imported.get(name) === true) return true;
    if (imported.has(name)) return false;
    const declaration = declarationOf(from, name);
    if (declaration === null || declaration.kind === "parameter") return false;
    return declarationReaches(declaration.node, deep);
  };

  const declarationReaches = (node, deep) => {
    const key = `${deep ? "deep" : "shallow"}:${node.pos}:${node.end}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    memo.set(key, false);
    const found = broad ? mentions(node) : valueReaches(node, deep);
    memo.set(key, found);
    return found;
  };

  const mentions = (node) => {
    let found = false;
    const visit = (current) => {
      if (found) return;
      if (ts.isIdentifier(current) && !isDeclarationSite(current) && nameReaches(current.text, current, true)) {
        found = true;
        return;
      }
      ts.forEachChild(current, visit);
    };
    visit(node);
    return found;
  };

  const calleeReaches = (call) => {
    const called = call.expression;
    if (ts.isIdentifier(called)) return nameReaches(called.text, called, true);
    if (!ts.isPropertyAccessExpression(called)) return false;
    const owner = rootIdentifierOf(called.expression);
    return owner === null ? false : nameReaches(owner.text, owner, false);
  };

  const callsReach = (node) => {
    let found = false;
    const visit = (current) => {
      if (found) return;
      if (ts.isCallExpression(current) || ts.isNewExpression(current)) {
        const called = current.expression;
        if (ts.isIdentifier(called) && nameReaches(called.text, called, true)) {
          found = true;
          return;
        }
        if (ts.isPropertyAccessExpression(called)) {
          const owner = rootIdentifierOf(called.expression);
          if (owner !== null && nameReaches(owner.text, owner, false)) {
            found = true;
            return;
          }
        }
      }
      ts.forEachChild(current, visit);
    };
    visit(node);
    return found;
  };

  const valueReaches = (node, deep) => {
    if (ts.isFunctionDeclaration(node)) return node.body !== undefined && callsReach(node.body);
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return false;
    return expressionReaches(node.initializer, deep);
  };

  const expressionReaches = (expression, deep) => {
    if (ts.isParenthesizedExpression(expression)) return expressionReaches(expression.expression, deep);
    if (ts.isIdentifier(expression)) return nameReaches(expression.text, expression, deep);
    if (ts.isPropertyAccessExpression(expression)) {
      const owner = rootIdentifierOf(expression.expression);
      return owner === null ? false : nameReaches(owner.text, owner, false);
    }
    if (ts.isConditionalExpression(expression)) {
      return expressionReaches(expression.whenTrue, deep) || expressionReaches(expression.whenFalse, deep);
    }
    if (ts.isBinaryExpression(expression) && isLogicalOperator(expression.operatorToken.kind)) {
      return expressionReaches(expression.left, deep) || expressionReaches(expression.right, deep);
    }
    if (ts.isCallExpression(expression) || ts.isNewExpression(expression)) return calleeReaches(expression);
    if (isFunctionLike(expression)) return callsReach(expression);
    return false;
  };

  return {
    identifierReaches: (identifier) => nameReaches(identifier.text, identifier, true),
    objectReaches: (identifier) => nameReaches(identifier.text, identifier, false),
    exportReaches: (node) => declarationReaches(node, true),
  };
}

function createNetworkIndex(root) {
  const known = new Map();
  const sourceRoot = path.join(root, DASHBOARD, "src");

  const resolveSpecifier = (specifier, fromFile) => {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      return fileAt(moduleCandidates(path.resolve(path.dirname(fromFile), specifier)));
    }
    if (specifier.startsWith(DASHBOARD_ALIAS)) {
      return fileAt(moduleCandidates(path.join(sourceRoot, specifier.slice(DASHBOARD_ALIAS.length))));
    }
    return null;
  };

  const exportedNetworks = (file) => {
    const cached = known.get(file);
    if (cached !== undefined) return cached;
    const names = new Set(["fetch"]);
    known.set(file, names);
    const sourceFile = parse(file, fs.readFileSync(file, "utf8"));
    const reach = reachOf(sourceFile, file, index, true);
    for (const [name, node] of topLevelDeclarations(sourceFile)) {
      if (reach.exportReaches(node)) names.add(name);
    }
    return names;
  };

  const index = {
    bindingNetworks: (specifier, name, fromFile) => {
      if (isClientModule(specifier)) return true;
      const resolved = resolveSpecifier(specifier, fromFile);
      if (resolved === null) return false;
      const exported = exportedNetworks(resolved);
      return name === "*" ? exported.size > 1 : exported.has(name);
    },
  };

  return index;
}

function isRequestName(name) {
  return name === "fetch" || REQUEST_PREFIX.test(name);
}

function rootIdentifierOf(expression) {
  let current = expression;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current : null;
}

function effectCallback(node) {
  if (!ts.isCallExpression(node)) return null;
  const called = node.expression;
  const name = ts.isIdentifier(called) ? called.text : ts.isPropertyAccessExpression(called) ? called.name.text : null;
  if (!name || !EFFECT_NAMES.has(name)) return null;
  const callback = node.arguments[0];
  if (!callback || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) return null;
  return callback;
}

function requestCallOf(call, reach) {
  const called = call.expression;
  if (ts.isIdentifier(called)) {
    if (called.text === "fetch") return "fetch()";
    if (!isRequestName(called.text) || !reach.identifierReaches(called)) return null;
    return `${called.text}()`;
  }
  if (!ts.isPropertyAccessExpression(called) || called.questionDotToken !== undefined) return null;
  const property = called.name.text;
  if (!isRequestName(property)) return null;
  const owner = rootIdentifierOf(called.expression);
  if (owner === null || !reach.objectReaches(owner)) return null;
  return `${owner.text}.${property}()`;
}

function callsInside(node, reach) {
  const found = [];
  const visit = (current) => {
    if (ts.isCallExpression(current)) {
      const label = requestCallOf(current, reach);
      if (label !== null) found.push({ name: label, pos: current.getStart() });
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function findingsInText(filename, text, network) {
  const sourceFile = parse(filename, text);
  const reach = reachOf(sourceFile, filename, network);
  const found = [];
  const visit = (node) => {
    const callback = effectCallback(node);
    if (callback) {
      for (const call of callsInside(callback, reach)) {
        found.push({ file: filename, line: lineOf(text, call.pos), name: call.name });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function trackedDashboardFiles(root) {
  const result = spawnSync("git", ["ls-files", DASHBOARD], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`check-effect-fetches: git ls-files failed: ${(result.stderr ?? "").trim()}`);
    process.exit(2);
  }
  return result.stdout
    .split("\n")
    .map((file) => file.trim())
    .filter((file) => file && EXTENSIONS.has(path.extname(file)))
    .map((file) => path.join(root, file));
}

function main() {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const network = createNetworkIndex(root);
  const requested = process.argv.slice(2);
  const files = requested.length > 0 ? requested.map((file) => path.resolve(file)) : trackedDashboardFiles(root);
  const findings = [];
  for (const file of files) {
    if (!fs.existsSync(file)) {
      console.error(`check-effect-fetches: file not found: ${file}`);
      process.exit(2);
    }
    const text = fs.readFileSync(file, "utf8");
    const display = requested.length > 0 ? path.basename(file) : path.relative(root, file);
    for (const finding of findingsInText(file, text, network)) {
      findings.push({ ...finding, file: display });
    }
  }
  findings.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line);
  if (findings.length > 0) {
    console.error(`check-effect-fetches: ${findings.length} fetch call(s) inside useEffect`);
    for (const finding of findings) {
      console.error(`  ${finding.file}:${finding.line}: ${finding.name}`);
    }
    process.exit(1);
  }
  console.log(`check-effect-fetches: no fetch inside useEffect in ${files.length} file(s)`);
}

main();
