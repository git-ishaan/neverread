import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const made: string[] = [];
export function cleanup(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}
export function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "neverread-test-"));
  made.push(d);
  return d;
}

export const CLAUDE = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";

export class Repo {
  readonly dir: string;
  constructor(dir = tempDir(), remote: string | null = "https://github.com/acme/api.git") {
    this.dir = dir;
    this.git("init", "-q", "-b", "main");
    this.git("config", "user.email", "dev@example.com");
    this.git("config", "user.name", "Dev");
    this.git("config", "commit.gpgsign", "false");
    if (remote) this.git("remote", "add", "origin", remote);
  }
  git(...args: string[]): string {
    return this.gitEnv({}, ...args);
  }
  gitEnv(env: NodeJS.ProcessEnv, ...args: string[]): string {
    return execFileSync("git", args, { cwd: this.dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } }).trim();
  }
  write(files: Record<string, string>): void {
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, p)), { recursive: true });
      writeFileSync(join(this.dir, p), t);
    }
  }
  /** Commits files; `date` sets both author and committer dates. */
  commit(message: string, files: Record<string, string>, date = "2026-01-01T00:00:00Z", author?: { name: string; email: string }): string {
    this.write(files);
    this.git("add", "-A");
    this.gitEnv({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, ...(author ? { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email } : {}) }, "commit", "-q", "-m", message);
    return this.git("rev-parse", "HEAD");
  }
}

/** n numbered lines, so line counts are exact. */
export const lines = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `export const ${prefix}${i} = ${i};`).join("\n") + "\n";

export interface FakePull {
  number: number;
  /** null for an open pull request; merged on 2026-01-02 when omitted. */
  mergedAt?: string | null;
  author?: string;
  additions: number;
  createdAt?: string;
  readyAt?: string | null;
  reviews?: { login: string; type?: string; state: string; submittedAt: string }[];
  commenters?: { login: string; type?: string }[];
  commits?: { message: string; name?: string; email?: string; login?: string }[];
}

export interface FakeGraphQL {
  url: string;
  /** REST base (GITHUB_API_URL) for pull request comments. */
  restUrl: string;
  comments: Map<number, { id: number; body: string }[]>;
  requests: string[];
  commitPrs: Map<string, number>;
  pulls: Map<number, FakePull>;
  close: () => Promise<void>;
}

/** Answers the batched queries neverread sends: commit → associatedPullRequests, and pullRequest(number). */
export async function fakeGraphQL(): Promise<FakeGraphQL> {
  const api: FakeGraphQL = { url: "", restUrl: "", comments: new Map(), requests: [], commitPrs: new Map(), pulls: new Map(), close: async () => {} };
  let nextId = 1;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const url = req.url ?? "";
      const list = /^\/rest\/repos\/acme\/api\/issues\/(\d+)\/comments/.exec(url);
      if (list) {
        const n = Number(list[1]);
        const items = api.comments.get(n) ?? [];
        if (req.method === "GET") return send(200, items);
        const item = { id: nextId++, body: (JSON.parse(raw) as { body: string }).body };
        api.comments.set(n, [...items, item]);
        return send(201, item);
      }
      const edit = /^\/rest\/repos\/acme\/api\/issues\/comments\/(\d+)$/.exec(url);
      if (edit && req.method === "PATCH") {
        const item = [...api.comments.values()].flat().find((c) => c.id === Number(edit[1]));
        if (!item) return send(404, {});
        item.body = (JSON.parse(raw) as { body: string }).body;
        return send(200, item);
      }
      const query = (JSON.parse(raw) as { query: string }).query;
      api.requests.push(query);
      const repository: Record<string, unknown> = {};
      for (const m of query.matchAll(/(c\d+): object\(oid: "([0-9a-f]{40})"\)/g)) {
        const pr = api.commitPrs.get(m[2] as string);
        repository[m[1] as string] = { associatedPullRequests: { nodes: pr ? [{ number: pr, mergedAt: "2026-01-02T00:00:00Z" }] : [] } };
      }
      for (const m of query.matchAll(/(p\d+): pullRequest\(number: (\d+)\)/g)) {
        const p = api.pulls.get(Number(m[2]));
        const actor = (login: string, type = "User") => ({ login, __typename: type });
        repository[m[1] as string] = p
          ? {
              number: p.number,
              title: `PR ${p.number}`,
              url: `https://github.com/acme/api/pull/${p.number}`,
              mergedAt: p.mergedAt === undefined ? "2026-01-02T00:00:00Z" : p.mergedAt,
              createdAt: p.createdAt ?? "2026-01-01T10:00:00Z",
              additions: p.additions,
              deletions: 0,
              author: actor(p.author ?? "dev"),
              reviews: { nodes: (p.reviews ?? []).map((r) => ({ author: actor(r.login, r.type), state: r.state, submittedAt: r.submittedAt })) },
              reviewThreads: { nodes: (p.commenters ?? []).map((c) => ({ comments: { nodes: [{ author: actor(c.login, c.type) }] } })) },
              commits: { nodes: (p.commits ?? [{ message: `x\n\n${CLAUDE}` }]).map((c) => ({ commit: { message: c.message, author: { name: c.name ?? "Dev", email: c.email ?? "dev@example.com", user: { login: c.login ?? "dev" } } } })) },
              timelineItems: { nodes: p.readyAt ? [{ createdAt: p.readyAt }] : [] },
            }
          : null;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { repository } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
  api.restUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rest`;
  api.close = () => new Promise((resolve) => server.close(() => resolve()));
  return api;
}

export async function run(argv: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  const { main } = await import("../src/cli.js");
  let stdout = "";
  let stderr = "";
  const code = await main(argv, { stdout: (s) => (stdout += `${s}\n`), stderr: (s) => (stderr += `${s}\n`), cwd, env, isTTY: false });
  return { code, stdout, stderr };
}
