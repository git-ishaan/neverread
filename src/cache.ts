import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export function defaultCachePath(env: NodeJS.ProcessEnv): string {
  if (env.NEVERREAD_CACHE) return env.NEVERREAD_CACHE;
  if (process.platform === "win32" && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, "neverread", "cache.db");
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "neverread", "cache.db");
}

/** node:sqlite prints an "experimental" warning on some Node versions; only that warning is filtered. */
function loadSqlite(): typeof import("node:sqlite") {
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite/i.test(text)) return;
    (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  } finally {
    process.emitWarning = original;
  }
}

/**
 * Local cache, outside the repository so a run never leaves files behind. Merged pull requests, commit → PR links
 * and blame at a given commit don't change, so they're kept until --refresh.
 */
export class Cache {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new (loadSqlite().DatabaseSync)(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS commit_pr (repo TEXT NOT NULL, sha TEXT NOT NULL, pr INTEGER, PRIMARY KEY (repo, sha));
      CREATE TABLE IF NOT EXISTS pull (repo TEXT NOT NULL, number INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (repo, number));
      CREATE TABLE IF NOT EXISTS blame (root TEXT NOT NULL, rev TEXT NOT NULL, path TEXT NOT NULL, shas TEXT NOT NULL, PRIMARY KEY (root, rev, path));
      CREATE TABLE IF NOT EXISTS blamed (root TEXT NOT NULL, rev TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (root, rev));
    `);
  }

  /** undefined: not looked up yet; null: no pull request. */
  commitPr(repo: string, sha: string): number | null | undefined {
    const row = this.db.prepare("SELECT pr FROM commit_pr WHERE repo = ? AND sha = ?").get(repo, sha) as { pr: number | null } | undefined;
    return row === undefined ? undefined : row.pr;
  }

  setCommitPr(repo: string, sha: string, pr: number | null): void {
    this.db.prepare("INSERT OR REPLACE INTO commit_pr (repo, sha, pr) VALUES (?, ?, ?)").run(repo, sha, pr);
  }

  pull<T>(repo: string, number: number): T | undefined {
    const row = this.db.prepare("SELECT data FROM pull WHERE repo = ? AND number = ?").get(repo, number) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }

  setPull(repo: string, number: number, data: unknown): void {
    this.db.prepare("INSERT OR REPLACE INTO pull (repo, number, data) VALUES (?, ?, ?)").run(repo, number, JSON.stringify(data));
  }

  blame(root: string, rev: string, path: string): string[] | undefined {
    const row = this.db.prepare("SELECT shas FROM blame WHERE root = ? AND rev = ? AND path = ?").get(root, rev, path) as { shas: string } | undefined;
    return row ? row.shas.split(",").filter(Boolean) : undefined;
  }

  setBlame(root: string, rev: string, path: string, shas: string[]): void {
    this.db.prepare("INSERT OR REPLACE INTO blame (root, rev, path, shas) VALUES (?, ?, ?, ?)").run(root, rev, path, shas.join(","));
  }

  /** Record that every file at `rev` is blamed in the cache, so later commits can reuse it. */
  markBlamed(root: string, rev: string): void {
    this.db.prepare("INSERT OR REPLACE INTO blamed (root, rev, at) VALUES (?, ?, ?)").run(root, rev, Date.now());
  }

  /** Commits whose blame is complete in the cache, most recent first. */
  blamedRevs(root: string, limit: number): string[] {
    return (this.db.prepare("SELECT rev FROM blamed WHERE root = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(root, limit) as { rev: string }[]).map((r) => r.rev);
  }

  /** Forget a repository's host answers (--refresh). Blame is keyed by commit and stays valid. */
  clearRepo(repo: string): void {
    this.db.prepare("DELETE FROM commit_pr WHERE repo = ?").run(repo);
    this.db.prepare("DELETE FROM pull WHERE repo = ?").run(repo);
  }

  transaction(work: () => void): void {
    this.db.exec("BEGIN");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
