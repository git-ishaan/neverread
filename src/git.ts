import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { UserError } from "./model.js";

const run = promisify(execFile);
const MAX_FILE = 1024 * 1024;

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args).trim();
  } catch {
    return undefined;
  }
}

export function repoRoot(cwd: string): string {
  const root = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) throw new UserError("Not inside a git repository. Run neverread from your project's folder.");
  return root;
}

export function head(root: string): string {
  const sha = tryGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (!sha) throw new UserError("This repository has no commits yet.");
  return sha;
}

export function remoteUrl(root: string): string | undefined {
  return tryGit(root, ["remote", "get-url", "origin"]) || tryGit(root, ["remote", "get-url", "upstream"]) || undefined;
}

/** The default branch's short name, for "direct push to main". */
export function defaultBranch(root: string): string {
  return tryGit(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])?.replace(/^origin\//, "") ?? tryGit(root, ["branch", "--show-current"]) ?? "main";
}

/** Files at a commit with their sizes; files over 1 MB are left out (generated data, not code to read). */
export function filesAt(root: string, rev: string): string[] {
  const out = git(root, ["ls-tree", "-r", "-l", "-z", rev]);
  const files: string[] = [];
  for (const entry of out.split("\0")) {
    const m = /^\d+ blob [0-9a-f]+\s+(\d+|-)\t(.+)$/.exec(entry);
    if (m && m[1] !== "-" && Number(m[1]) <= MAX_FILE) files.push(m[2] as string);
  }
  return files;
}

/** The commit that last changed each line of a file at `rev` (whitespace-only changes ignored). Empty for binary files. */
export async function blame(root: string, rev: string, file: string): Promise<string[]> {
  let out: string;
  try {
    ({ stdout: out } = await run("git", ["-c", "core.quotePath=false", "blame", "--porcelain", "-w", rev, "--", file], { cwd: root, maxBuffer: 256 * 1024 * 1024 }));
  } catch {
    return [];
  }
  const shas: string[] = [];
  let current = "";
  for (const line of out.split("\n")) {
    const h = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (h) current = h[1] as string;
    else if (line.startsWith("\t")) {
      if (line.includes("\0")) return []; // binary content
      shas.push(current);
    }
  }
  return shas;
}

/** A file's content at `rev`, or undefined when it doesn't exist there. */
export function showFile(root: string, rev: string, path: string): string | undefined {
  try {
    return git(root, ["show", `${rev}:${path}`]);
  } catch {
    return undefined;
  }
}

/** The best common ancestor of two commits, or undefined (unrelated histories, or a commit isn't fetched). */
export function mergeBase(root: string, a: string, b: string): string | undefined {
  return tryGit(root, ["merge-base", a, b]) || undefined;
}

/** Commits in `from..to`. */
export function commitsBetween(root: string, from: string, to: string): string[] {
  return git(root, ["rev-list", `${from}..${to}`]).split("\n").filter(Boolean);
}

/** Paths that differ between two commits (renames as add + delete). */
export function changedBetween(root: string, from: string, to: string): string[] {
  return git(root, ["diff", "--name-only", "--no-renames", from, to]).split("\n").filter(Boolean);
}

/** The full sha of a revision, or undefined when it isn't in the local repository. */
export function resolveRev(root: string, rev: string): string | undefined {
  return tryGit(root, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]) || undefined;
}

/** Whether `ancestor` is reachable from `rev` (or is it). */
export function isAncestor(root: string, ancestor: string, rev: string): boolean {
  try {
    git(root, ["merge-base", "--is-ancestor", ancestor, rev]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every path a commit in `from..to` touched (merges compared with each parent), plus the endpoint diff. A file
 * outside this set has the same content and the same history at both commits, so its blame can't differ.
 * Comparing only the endpoints isn't enough: a change and its revert leave the content equal but move the blame.
 */
export function touchedBetween(root: string, from: string, to: string): Set<string> {
  const out = new Set<string>();
  for (const args of [["log", "--format=", "--name-only", "--no-renames", "-m", `${from}..${to}`], ["diff", "--name-only", "--no-renames", from, to]]) {
    for (const line of git(root, args).split("\n")) if (line) out.add(line);
  }
  return out;
}

interface RawCommit {
  sha: string;
  date: string;
  authorName: string;
  authorEmail: string;
  subject: string;
  message: string;
  note: string;
}

/** Metadata for many commits in a few git calls, with any git-ai note (refs/notes/ai). */
export function commits(root: string, shas: string[]): Map<string, RawCommit> {
  const out = new Map<string, RawCommit>();
  for (let i = 0; i < shas.length; i += 400) {
    const chunk = shas.slice(i, i + 400);
    const text = git(root, ["log", "--no-walk=unsorted", "--notes=refs/notes/ai", "--format=%x01%H%x00%cI%x00%an%x00%ae%x00%s%x00%B%x00%N", ...chunk]);
    for (const block of text.split("\x01")) {
      const [sha, date = "", authorName = "", authorEmail = "", subject = "", message = "", note = ""] = block.split("\0");
      if (sha && /^[0-9a-f]{40}$/.test(sha)) out.set(sha, { sha, date, authorName, authorEmail, subject, message: message.trim(), note: note.trim() });
    }
  }
  return out;
}

/**
 * Pull request numbers from local history alone: a squash subject "Fix x (#12)", or the first-parent merge commit
 * ("Merge pull request #12 from …" or "Add x (#12)") that brought a commit into `rev`.
 */
export function prsFromHistory(root: string, rev: string): Map<string, number> {
  const out = new Map<string, number>();
  const merges = git(root, ["log", "--first-parent", "--merges", "--format=%H %P%x00%s", rev]);
  for (const line of merges.split("\n")) {
    const [ids = "", subject = ""] = line.split("\0");
    const n = prFromSubject(subject);
    const [merge, first, second] = ids.trim().split(" ");
    if (!n || !merge || !first || !second) continue;
    for (const sha of git(root, ["rev-list", `${first}..${second}`]).split("\n").filter(Boolean)) if (!out.has(sha)) out.set(sha, n);
    out.set(merge, n);
  }
  return out;
}

export function prFromSubject(subject: string): number | undefined {
  const m = /\(#(\d+)\)\s*$/.exec(subject) ?? /^Merge pull request #(\d+)/.exec(subject);
  return m ? Number(m[1]) : undefined;
}

/** How many commits touched each file in the 90 days before `rev`'s commit date (fixed, so results are reproducible). */
export function churn(root: string, rev: string): Map<string, number> {
  const date = git(root, ["show", "-s", "--format=%cI", rev]).trim();
  const since = new Date(Date.parse(date) - 90 * 86_400_000).toISOString();
  const out = new Map<string, number>();
  for (const line of git(root, ["log", `--since=${since}`, "--format=", "--name-only", rev]).split("\n")) if (line) out.set(line, (out.get(line) ?? 0) + 1);
  return out;
}

/** Every commit reachable from `sha`: lines last changed by one of them existed when `sha` was acked. */
export function reachable(root: string, sha: string): Set<string> {
  const out = tryGit(root, ["rev-list", sha]);
  return new Set(out ? out.split("\n") : []);
}

/** The newest first-parent commit on `rev` at or before `date`, or undefined if the history starts later. */
export function commitAt(root: string, rev: string, date: Date): string | undefined {
  return tryGit(root, ["rev-list", "--first-parent", "-n", "1", `--before=${date.toISOString()}`, rev]) || undefined;
}

export function commitDate(root: string, rev: string): Date {
  return new Date(git(root, ["show", "-s", "--format=%cI", rev]).trim());
}

export function userIdentity(root: string): string {
  const name = tryGit(root, ["config", "user.name"]);
  const email = tryGit(root, ["config", "user.email"]);
  if (!name) throw new UserError("git user.name isn't set; neverread records who read the file. Set it with git config user.name.");
  return email ? `${name} <${email}>` : name;
}
