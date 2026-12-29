import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import type { z } from "zod";
import type { Access } from "@/lib/api-auth";
import { readReplies, type ReplyShape } from "./replies";

/**
 * Every handler under `src/app/api`, read from the code that serves it.
 *
 * What it accepts comes from the schema it parses with, who may call it from
 * the wrapper it is exported in, and what it answers from the types of what it
 * sends (`replies.ts`), so none of them can drift from what the server does.
 */

const API_DIR = "src/app/api";
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export type Route = {
  /** `get /api/appointments/{id}` — the key everything else is filed under. */
  key: string;
  method: string;
  path: string;
  pathParams: string[];
  access: Access;
  /** The first line of the comment above the handler, if it has one. */
  comment: string | null;
  body: z.ZodType | null;
  query: z.ZodType | null;
  /** Query names read by hand, with no schema behind them. */
  looseQuery: string[];
  /** The handler reads a file from a multipart form. */
  upload: boolean;
  /** What it answers, read from the types of what it sends. */
  reply: ReplyShape;
};

export async function loadRoutes(): Promise<Route[]> {
  // Without the catch-alls: NextAuth's browser redirect flow, and the 404 an unknown address gets.
  const files = routeFiles(API_DIR).filter((file) => !file.includes("[...")).sort();
  const replies = readReplies(files);
  const routes: Route[] = [];
  for (const file of files) routes.push(...(await readRoute(file, replies)));
  return routes;
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return entry === "route.ts" ? [path] : [];
  });
}

async function readRoute(file: string, replies: Map<string, ReplyShape>): Promise<Route[]> {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const handlers = (await import(join(process.cwd(), file))) as Record<string, unknown>;
  const findSchema = await schemaFinder(source, handlers, file);

  const pathParams: string[] = [];
  const path = file
    .replace(/^src\/app/, "")
    .replace(/\/route\.ts$/, "")
    .replace(/\[([^\]]+)\]/g, (_, name: string) => {
      pathParams.push(name);
      return `{${name}}`;
    });

  return handlersOf(source).map(({ name, node, statement }) => {
    const parsed = readInputs(node, source);
    const method = name.toLowerCase();
    return {
      key: `${method} ${path}`,
      method,
      path,
      pathParams,
      access: (handlers[name] as { access?: Access }).access ?? "PUBLIC",
      comment: firstLine(text, statement),
      body: parsed.body ? findSchema(parsed.body) : null,
      query: parsed.query ? findSchema(parsed.query) : null,
      looseQuery: parsed.looseQuery,
      upload: parsed.upload,
      reply: replies.get(`${file} ${name}`)!,
    };
  });
}

type Handler = { name: string; node: ts.Node; statement: ts.Statement };

export function handlersOf(source: ts.SourceFile): Handler[] {
  const found: Handler[] = [];
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && METHODS.has(statement.name.text)) {
      found.push({ name: statement.name.text, node: statement, statement });
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const name = declaration.name.getText(source);
      if (METHODS.has(name) && declaration.initializer) found.push({ name, node: declaration.initializer, statement });
    }
  }
  return found;
}

/** The arguments of `parseBody`/`parseQuery`, and whatever is read by hand. */
function readInputs(handler: ts.Node, source: ts.SourceFile) {
  const inputs = { body: null as ts.Expression | null, query: null as ts.Expression | null, looseQuery: [] as string[], upload: false };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (callee === "parseBody") inputs.body = node.arguments[1];
      if (callee === "parseQuery") inputs.query = node.arguments[1];
      if (callee === "formFile") inputs.upload = true;
      if (callee.endsWith("searchParams.get")) inputs.looseQuery.push((node.arguments[0] as ts.StringLiteral).text);
      // The sign-in routes answer their own errors, so they parse for themselves.
      if (callee.endsWith("odySchema.safeParse") || callee === "sendSchema.safeParse") {
        inputs.body = (node.expression as ts.PropertyAccessExpression).expression;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(handler);
  return inputs;
}

/** Turn the schema named in a handler into the live Zod object. */
async function schemaFinder(source: ts.SourceFile, handlers: Record<string, unknown>, file: string) {
  const known = new Map<string, unknown>(Object.entries(handlers));
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const { propertyName, name } of statement.exportClause.elements) {
        if (propertyName) known.set(propertyName.text, handlers[name.text]);
      }
    }
    if (!ts.isImportDeclaration(statement)) continue;
    const from = (statement.moduleSpecifier as ts.StringLiteral).text;
    const names = statement.importClause?.namedBindings;
    if (!/^[@.]/.test(from) || !names || !ts.isNamedImports(names)) continue;
    const wanted = names.elements.filter((e) => /schema$/i.test(e.name.text));
    if (wanted.length === 0) continue;
    const target = from.startsWith("@/") ? join("src", from.slice(2)) : join(dirname(file), from);
    const imported = (await import(join(process.cwd(), target))) as Record<string, unknown>;
    for (const { name, propertyName } of wanted) known.set(name.text, imported[(propertyName ?? name).text]);
  }

  return (expression: ts.Expression): z.ZodType | null => {
    const name = expression.getText(source);
    // `z.object({}).strict()` written in place: a body that must be empty.
    if (!ts.isIdentifier(expression)) return null;
    const schema = known.get(name);
    if (!schema) throw new Error(`${file}: export ${name}, so the API document can describe what this route accepts`);
    return schema as z.ZodType;
  };
}

function firstLine(text: string, statement: ts.Statement): string | null {
  const ranges = ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? [];
  const comment = ranges
    .map((r) => text.slice(r.pos, r.end))
    .join("\n")
    .split("\n")
    .map((line) => line.replace(/^\s*(\/\*\*|\*\/|\*|\/\/)\s?/, "").trim())
    .find((line) => line.length > 0);
  return comment ?? null;
}
