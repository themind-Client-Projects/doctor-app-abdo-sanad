import { resolve } from "node:path";
import ts from "typescript";
import type { JsonSchema } from "./infer";
import { handlersOf } from "./routes";

/**
 * The shape of every reply, read from the types of the code that sends it.
 *
 * Samples alone could not say it: a field that is null for a new patient was
 * documented as always there, because the seeded patient had one, and the app's
 * generated client would have failed on the first real user. The compiler knows
 * every null, every absent key and every value of a status, so it is asked.
 *
 * What the compiler cannot know — a JSON column — comes out as `unknown`, and
 * `known-fields.ts` must name it.
 */
export type ReplyShape = {
  statuses: number[];
  schema: JsonSchema | null;
  /** Every status the handler refuses with, by its own hand. */
  refusals: number[];
};

const RESPONSES = "src/lib/api-response.ts";

/** Keyed by `src/app/api/…/route.ts GET`. */
export function readReplies(routeFiles: string[]): Map<string, ReplyShape> {
  const files = routeFiles.map((f) => resolve(f));
  const { config } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent({ ...config, include: [], files }, ts.sys, process.cwd());
  const program = ts.createProgram(files, { ...options, noEmit: true, incremental: false });
  const reader = new ReplyReader(program.getTypeChecker());

  const found = new Map<string, ReplyShape>();
  files.forEach((file, i) => {
    for (const { name, node } of handlersOf(program.getSourceFile(file)!)) found.set(`${routeFiles[i]} ${name}`, reader.read(node));
  });
  return found;
}

/** The types one part of a reply may have, over every `return` that sends it. */
type Parts = { statuses: Set<number>; refusals: Set<number>; data: ts.Type[]; meta: ts.Type[][]; summary: ts.Type[]; page: ts.Type[]; legacy: boolean[]; bare: ts.Type[] };

class ReplyReader {
  constructor(private checker: ts.TypeChecker) {}

  read(handler: ts.Node): ReplyShape {
    const parts: Parts = { statuses: new Set(), refusals: new Set(), data: [], meta: [], summary: [], page: [], legacy: [], bare: [] };
    this.collect(handler, parts, new Set());
    const statuses = [...parts.statuses].sort();
    const refusals = [...parts.refusals].sort();
    if (parts.bare.length > 0) return { statuses, refusals, schema: this.schemaOf(parts.bare, handler) };
    // A file's bytes: nothing to describe as JSON.
    if (parts.data.length === 0) return { statuses, refusals, schema: null };

    const meta = this.objectOf(parts.meta.map((types) => types.flatMap((t) => this.members(t))).flat(), handler, parts.meta.length);
    const properties: Record<string, JsonSchema> = { requestId: { type: "string" }, ...(meta.properties as Record<string, JsonSchema>) };
    const required = [...((meta.required as string[] | undefined) ?? [])];
    if (parts.page.length > 0) {
      properties.page = this.schemaOf(parts.page, handler);
      required.push("page");
    }
    if (parts.summary.length > 0) {
      properties.summary = this.schemaOf(parts.summary, handler);
      required.push("summary");
    }
    const totals = parts.legacy.some(Boolean) ? { total: INTEGER, page: INTEGER, pageSize: INTEGER, totalPages: INTEGER } : {};
    return {
      statuses,
      refusals,
      schema: {
        type: "object",
        properties: { data: this.schemaOf(parts.data, handler), meta: { type: "object", properties, ...(required.length > 0 ? { required } : {}) }, ...totals },
        required: ["data", "meta", ...(parts.legacy.every(Boolean) ? Object.keys(totals) : [])],
      },
    };
  }

  /** Every successful reply under a node, following the helpers it returns. */
  private collect(node: ts.Node, parts: Parts, seen: Set<ts.Node>) {
    const visit = (at: ts.Node): void => {
      if (ts.isCallExpression(at)) this.call(at, parts, seen);
      ts.forEachChild(at, visit);
    };
    visit(node);
  }

  private call(call: ts.CallExpression, parts: Parts, seen: Set<ts.Node>) {
    const signature = this.checker.getResolvedSignature(call);
    const declaration = signature?.declaration;
    if (!signature || !declaration) return;
    const from = declaration.getSourceFile().fileName;
    const name = call.expression.getText();

    if (from.endsWith(RESPONSES)) {
      if (name === "fail") {
        for (const type of this.members(this.checker.getTypeAtLocation(call.arguments[1]))) if (type.isNumberLiteral()) parts.refusals.add(type.value);
      }
      if (name !== "ok" && name !== "okList") return;
      const init = call.arguments[name === "ok" ? 1 : 2];
      const data = this.checker.getTypeOfSymbolAtLocation(signature.parameters[0], call);
      parts.data.push(data);
      parts.meta.push(this.option(init, "meta"));
      for (const status of this.statusOf(init)) parts.statuses.add(status);
      if (name === "okList") {
        parts.page.push(this.checker.getTypeOfSymbolAtLocation(signature.parameters[1], call));
        parts.summary.push(...this.option(init, "summary"));
        parts.legacy.push(this.option(init, "legacy").length > 0);
      }
      return;
    }
    if (name === "NextResponse.json") {
      const statuses = this.statusOf(call.arguments[1]);
      if (statuses.some((s) => s >= 400)) return;
      parts.bare.push(this.checker.getTypeAtLocation(call.arguments[0]));
      for (const status of statuses) parts.statuses.add(status);
      return;
    }
    // `return cancelOrder(…)`: the reply is written there.
    const body = (declaration as ts.FunctionLikeDeclaration).body;
    if (!body || seen.has(body) || !from.includes("/src/") || !/Response/.test(this.checker.typeToString(signature.getReturnType()))) return;
    seen.add(body);
    this.collect(body, parts, seen);
  }

  private option(init: ts.Expression | undefined, name: string): ts.Type[] {
    if (!init) return [];
    const type = this.checker.getTypeAtLocation(init);
    const property = type.getProperty(name);
    return property ? this.members(this.checker.getTypeOfSymbolAtLocation(property, init)) : [];
  }

  private statusOf(init: ts.Expression | undefined): number[] {
    if (!init || !ts.isObjectLiteralExpression(init)) return [200];
    const given = init.properties.find((p) => p.name?.getText() === "status");
    if (!given || !ts.isPropertyAssignment(given)) return [200];
    const types = this.members(this.checker.getTypeAtLocation(given.initializer));
    return types.every((t) => t.isNumberLiteral()) ? types.map((t) => (t as ts.NumberLiteralType).value) : [200];
  }

  private members = (type: ts.Type): ts.Type[] => (type.isUnion() ? type.types.flatMap(this.members) : [type]);

  /** One schema for a value that may be any of `types`. */
  schemaOf(given: ts.Type[], at: ts.Node, path: string[] = []): JsonSchema {
    const types = given.flatMap(this.members).filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never)));
    const values = types.filter((t) => !(t.flags & ts.TypeFlags.Null));
    const schema = this.valueSchema(values, at, path);
    if (values.length === types.length) return schema;
    if (schema.unknown || values.length === 0) return { ...schema, unknown: true, nullable: true };
    return { ...schema, type: [schema.type as string, "null"].flat(), ...(schema.enum ? { enum: [...(schema.enum as unknown[]), null] } : {}) };
  }

  private valueSchema(types: ts.Type[], at: ts.Node, path: string[]): JsonSchema {
    const { checker } = this;
    if (types.length === 0) return { unknown: true };
    if (types.some((t) => t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || isJson(t))) return { unknown: true };

    const every = (flag: ts.TypeFlags) => types.every((t) => t.flags & flag);
    if (types.every((t) => isNamed(t, "Decimal") || t.flags & ts.TypeFlags.NumberLike)) return { type: "number" };
    if (every(ts.TypeFlags.StringLike)) {
      const literals = types.filter((t) => t.isStringLiteral()).map((t) => t.value);
      return literals.length === types.length ? { type: "string", enum: [...new Set(literals)] } : { type: "string" };
    }
    if (every(ts.TypeFlags.BooleanLike)) return { type: "boolean" };
    if (types.every((t) => isNamed(t, "Date"))) return { type: "string", format: "date-time" };
    if (types.every((t) => checker.isArrayLikeType(t))) {
      return { type: "array", items: this.schemaOf(types.flatMap((t) => checker.getTypeArguments(t as ts.TypeReference)), at, path) };
    }
    if (every(ts.TypeFlags.Object | ts.TypeFlags.Intersection)) {
      const name = types.map((t) => checker.typeToString(t)).join("|");
      if (path.includes(name) && name.length > 0 && path.length > 12) return { unknown: true };
      return { type: "object", ...this.objectOf(types, at, types.length, [...path, name]) };
    }
    return { description: `One of: ${types.map((t) => checker.typeToString(t)).join(", ")}` };
  }

  /** Objects of several shapes become one: a key only some have is optional. */
  private objectOf(types: ts.Type[], at: ts.Node, of: number, path: string[] = []): JsonSchema {
    const { checker } = this;
    const indexed = types.map((t) => checker.getIndexTypeOfType(t, ts.IndexKind.String)).filter((t): t is ts.Type => t !== undefined);
    const names = [...new Set(types.flatMap((t) => checker.getPropertiesOfType(t).map((p) => p.name)))];
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const name of names) {
      const here = types.map((t) => checker.getPropertyOfType(t, name)).filter((p): p is ts.Symbol => p !== undefined);
      const its = here.map((p) => checker.getTypeOfSymbolAtLocation(p, at));
      if (its.every((t) => t.getCallSignatures().length > 0)) continue;
      const always = here.length === of && here.every((p) => !(p.flags & ts.SymbolFlags.Optional)) && its.every((t) => !this.members(t).some((m) => m.flags & ts.TypeFlags.Undefined));
      if (its.every((t) => this.members(t).every((m) => m.flags & ts.TypeFlags.Undefined))) continue;
      properties[name] = this.schemaOf(its, at, path);
      if (always) required.push(name);
    }
    return {
      ...(names.length > 0 || indexed.length === 0 ? { properties } : {}),
      ...(required.length > 0 ? { required } : {}),
      ...(indexed.length > 0 ? { additionalProperties: this.schemaOf(indexed, at, path) } : {}),
    };
  }
}

const INTEGER: JsonSchema = { type: "integer" };
const isNamed = (type: ts.Type, name: string) => type.symbol?.name === name;
/** A JSON column: anything at all, as far as the compiler can say. */
const isJson = (type: ts.Type) => /^(Input)?Json(Value|Object|Array)$/.test(type.aliasSymbol?.name ?? type.symbol?.name ?? "");
