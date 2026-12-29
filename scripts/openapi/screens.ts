/**
 * `docs/api/SCREENS.md` — each screen of the web, and what it calls.
 *
 * Read from the pages: every one is followed through the components it imports
 * to the `/api` addresses written in them, so an app developer building the
 * same screen starts from the calls the web really makes.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import type { AppName } from "./operations";

/** `any`: the address is handed to a component that reads and writes it. */
type Call = { url: string; method: string };
/** `from`: the file a name is passed on from (`export { X } from "./x"`). */
type Module = { imports: string[]; from: Map<string, string>; calls: Call[] };

const ROOT = process.cwd();
const AREAS: { folder: string; app: AppName; title: string }[] = [
  { folder: "(patient)", app: "patient", title: "The patient app" },
  { folder: "(dashboard)", app: "provider", title: "The provider app" },
];
/** On every page of an area, through its frame: said once, above the list. */
const FRAME: Record<AppName, string> = {
  patient: "The header reads `get /api/v1/me` and `get /api/v1/me/notifications` on every screen.",
  provider: "The header reads `get /api/partners/me` and the notifications on every screen.",
};

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

function resolveImport(from: string, name: string): string | null {
  const base = name.startsWith("@/") ? join(ROOT, "src", name.slice(2)) : name.startsWith(".") ? resolve(dirname(from), name) : null;
  if (!base) return null;
  return ["", ".tsx", ".ts", "/index.ts", "/index.tsx"].map((end) => base + end).find(isFile) ?? null;
}

/**
 * The data layer and the routes hold addresses a screen does not call. A server
 * file that draws one (`.tsx`) is part of the screen.
 */
const isScreen = (file: string) => !/\/src\/app\/api\//.test(file) && (file.endsWith(".tsx") || !/\/src\/server\//.test(file));

const modules = new Map<string, Module>();

function readModule(file: string): Module {
  const known = modules.get(file);
  if (known) return known;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Module = { imports: [], from: new Map(), calls: [] };
  modules.set(file, found);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      const target = resolveImport(file, (node.moduleSpecifier as ts.StringLiteral).text);
      if (target && isScreen(target)) {
        // Only the file each imported name comes from, not all that the door
        // it came through leads to.
        const { from } = readModule(target);
        const names = node.importClause?.namedBindings;
        const imported = names && ts.isNamedImports(names) ? names.elements.map((e) => (e.propertyName ?? e.name).text) : [];
        found.imports.push(target, ...imported.flatMap((name) => from.get(name) ?? []));
      }
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      const target = resolveImport(file, (node.moduleSpecifier as ts.StringLiteral).text);
      if (target && isScreen(target)) for (const e of node.exportClause.elements) found.from.set(e.name.text, target);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = ts.isTemplateExpression(node)
        ? node.head.text + node.templateSpans.map((s) => `{}${s.literal.text}`).join("")
        : node.text;
      if (text.startsWith("/api/")) {
        // The method sits in the options of the call the address is passed to.
        let at: ts.Node = node;
        while (at.parent && !ts.isCallExpression(at.parent) && !ts.isStatement(at.parent)) at = at.parent;
        const call = at.parent && ts.isCallExpression(at.parent) ? at.parent.getText(source) : "";
        const method = ts.isJsxAttribute(node.parent)
          ? "any"
          : (call.match(/method:\s*["'](\w+)["']/)?.[1].toLowerCase() ?? "get");
        // `/api/products${filter}`: what is glued to the last word is a query.
        found.calls.push({ url: text.split("?")[0].replace(/(\w)\{\}$/, "$1").replace(/\/$/, ""), method });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function callsOf(page: string): Call[] {
  const seen = new Set<string>();
  const queue = [resolve(page)];
  const calls: Call[] = [];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const { imports, calls: here } = readModule(file);
    queue.push(...imports);
    calls.push(...here);
  }
  return calls;
}

const pagesIn = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return pagesIn(path);
    return entry === "page.tsx" ? [path] : [];
  });

const addressOf = (page: string) =>
  "/" + page.replace("src/app/", "").replace(/\/?page\.tsx$/, "").replace(/\([^)]*\)\/?/g, "");

const listed = (operations: Map<string, string>) =>
  [...operations].sort(([a], [b]) => a.localeCompare(b)).map(([key, summary]) => `- \`${key}\` — ${summary}`);

/** `operations` is what each app's document holds: `get /api/orders/{id}` and its summary. */
export function screensMarkdown(operations: Record<AppName, Map<string, string>>): string {
  const out = [
    "# The screens, and what each one calls",
    "",
    "Written by `npm run openapi` from the pages of the web. The body, the reply and the roles of each call are in the OpenAPI files; how the calls fit together is in [README.md](README.md).",
  ];
  for (const { folder, app, title } of AREAS) {
    out.push("", `## ${title}`, "", FRAME[app]);
    const known = [...operations[app]].map(([key, summary]) => {
      const [method, path] = key.split(" ");
      return { key, method, summary, matches: new RegExp(`^${path.replace(/\{\w+\}/g, "[^/]+")}$`) };
    });
    const onScreen = new Set<string>();
    for (const page of pagesIn(`src/app/${folder}`).sort((a, b) => addressOf(a).localeCompare(addressOf(b)))) {
      const used = new Map<string, string>();
      for (const { url, method } of callsOf(page)) {
        for (const op of known) {
          if (op.matches.test(url.replace(/\{\}/g, "x")) && (method === "any" || op.method === method)) used.set(op.key, op.summary);
        }
      }
      if (used.size === 0) continue;
      for (const key of used.keys()) onScreen.add(key);
      out.push("", `### \`${addressOf(page)}\``, "", ...listed(used));
    }
    // Sign-in, tokens and the calls only an app needs: the web has its own way.
    const rest = new Map([...operations[app]].filter(([key]) => !onScreen.has(key)));
    out.push("", "### On no screen of the web", "", ...listed(rest));
  }
  return out.join("\n") + "\n";
}
