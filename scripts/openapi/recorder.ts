/**
 * A phone, for the purpose of recording what the server answers it: a bearer
 * token, no cookie. Every successful reply is kept, and every answer that was
 * not the expected one is a problem to be read before anything is published.
 */
import { mismatches, toExample, type JsonSchema } from "./infer";

export type Obj = Record<string, unknown>;
type Json = Obj | unknown[] | string | number | boolean | null;
export type Reply = { status: number; body: Json };
export type Sample = { status: number; example: unknown };
export type Session = { accessToken: string; refreshToken: string; user: { id: string } };

/** What a reply carries, inside its envelope. */
export const data = <T = Obj>(r: Reply) => ((r.body as Obj | null)?.data ?? null) as T;

export class Recorder {
  /** Every successful reply, by `method /path/{param}`. */
  private kept = new Map<string, Reply[]>();
  readonly problems: string[] = [];

  constructor(
    private base: string,
    private password: string
  ) {}

  /** Printed at once: a journey that stops half way must still say why. */
  private problem(text: string) {
    this.problems.push(text);
    console.log(`  ${text}`);
  }

  has = (key: string) => this.kept.has(key);

  /** `key` is the operation; `url` the same path with its ids filled in. */
  async call(key: string, url: string, token?: string, body?: unknown, expected: number[] = [200, 201]): Promise<Reply> {
    const res = await fetch(this.base + url, {
      method: key.split(" ")[0].toUpperCase(),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: Json;
    try {
      parsed = JSON.parse(text) as Json;
    } catch {
      parsed = text.slice(0, 120);
      this.problem(`${key} did not answer JSON (${res.status})`);
    }
    if (!expected.includes(res.status)) this.problem(`${key} → ${res.status} ${JSON.stringify(parsed).slice(0, 220)}`);
    const reply = { status: res.status, body: parsed };
    if (res.ok) this.kept.set(key, [...(this.kept.get(key) ?? []), reply]);
    return reply;
  }

  /** `call` for a path with no ids in it, where the key says it all. */
  get = (path: string, token?: string) => this.call(`get ${path.split("?")[0]}`, path, token);

  async signIn(email: string, password = this.password): Promise<Session> {
    return data<Session>(
      await this.call("post /api/auth/token", "/api/auth/token", undefined, { grantType: "password", email, password })
    );
  }

  /** Hold every reply kept against what the documents say of it. */
  compare(schemas: Map<string, JsonSchema>) {
    for (const [key, replies] of this.kept) {
      const schema = schemas.get(key);
      if (!schema) continue;
      const wrong = new Set(replies.flatMap((r) => mismatches(schema, r.body)));
      for (const text of wrong) this.problem(`${key} differs from its type: ${text}`);
    }
  }

  /** One example per operation: the fullest reply. */
  samples(): Record<string, Sample> {
    return Object.fromEntries(
      [...this.kept.keys()].sort().map((key) => {
        const replies = this.kept.get(key)!;
        const fullest = replies.reduce((a, b) => (JSON.stringify(b.body).length > JSON.stringify(a.body).length ? b : a));
        return [key, { status: fullest.status, example: toExample(fullest.body) }];
      })
    );
  }
}
