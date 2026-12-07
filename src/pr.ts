import { readFileSync } from "node:fs";
import { type AnalyzeOptions, openContext, sensitiveOf } from "./analyze.js";
import { classify } from "./classify.js";
import { loadCodeowners, ownedByReader, ownersOf } from "./codeowners.js";
import { DEFAULT_IGNORE, globToRegExp, loadIgnore } from "./config.js";
import { blame, changedBetween, commits, commitsBetween, defaultBranch, filesAt, head, mergeBase, resolveRev } from "./git.js";
import { HostError } from "./github.js";
import { type PullEvidence, type ReadStatus, UserError } from "./model.js";
import { evaluate, requiredDwell } from "./review.js";

/** Marks neverread's comment, so re-runs edit it instead of adding another. */
export const PR_MARKER = "<!-- neverread:pr -->";

export interface PrOptions extends AnalyzeOptions {
  /** Pull request number; read from the GitHub Actions event when omitted. */
  pr?: number;
  /** What the pull request merges into; the event's base, else origin's default branch. */
  base?: string;
  /** Post or update the comment on the pull request. */
  comment?: boolean;
}

export interface PrFile {
  path: string;
  sensitive: string;
  /** Lines in this file, at the pull request's head, written by an agent in one of its commits. */
  agentLines: number;
  /** CODEOWNERS owners, in strict mode. */
  owners: string[];
  /** Whether review so far makes these lines read. */
  read: boolean;
}

export interface PrResult {
  number: number | null;
  base: string;
  head: string;
  files: PrFile[];
  /** The pull request's review state right now; "unknown" without a token or a number. */
  status: ReadStatus;
  rule: string;
  /** True when agent-written lines on sensitive paths aren't read yet. */
  warn: boolean;
  comment: "created" | "updated" | "unchanged" | "none";
  markdown: string;
  notes: string[];
}

interface PullEvent {
  number: number;
  base: string;
  head: string;
}

/** The pull request from the GitHub Actions event file (pull_request and pull_request_review events), if any. */
function readEvent(env: NodeJS.ProcessEnv): PullEvent | undefined {
  if (!env.GITHUB_EVENT_PATH) return undefined;
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as { pull_request?: { number: number; base: { sha: string }; head: { sha: string } } };
    const p = event.pull_request;
    return p ? { number: p.number, base: p.base.sha, head: p.head.sha } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The pre-merge warning: agent-written lines a pull request adds to sensitive paths, and whether a person has read
 * them yet by the same rules as the report (and CODEOWNERS strict mode, when on).
 */
export async function checkPullRequest(opts: PrOptions): Promise<PrResult> {
  const ctx = openContext(opts);
  try {
    const { root, cfg } = ctx;
    const event = readEvent(opts.env);
    const number = opts.pr ?? event?.number ?? null;
    const tip = (event && resolveRev(root, event.head)) ?? head(root);
    const baseRef = opts.base ?? event?.base ?? `origin/${defaultBranch(root)}`;
    const baseSha = resolveRev(root, baseRef);
    if (!baseSha) throw new UserError(`Can't find the base "${baseRef}" locally. Fetch it (actions/checkout with fetch-depth: 0), or pass --base <branch>.`);
    const from = mergeBase(root, baseSha, tip);
    if (!from) throw new UserError(`"${baseRef}" and HEAD share no history. Pass the branch this pull request merges into with --base.`);

    // Agent-written commits in the pull request, and the sensitive files it changes.
    const prShas = commitsBetween(root, from, tip);
    const meta = commits(root, prShas);
    const agent = new Set(prShas.filter((s) => {
      const c = meta.get(s);
      return c ? classify(c) !== null : false;
    }));
    const ignore = [...DEFAULT_IGNORE, ...loadIgnore(root), ...cfg.ignore].map(globToRegExp);
    const present = new Set(filesAt(root, tip));
    const candidates = changedBetween(root, from, tip).filter((f) => present.has(f) && !ignore.some((re) => re.test(f)) && sensitiveOf(f, cfg) !== null);
    const codeowners = cfg.codeowners ? loadCodeowners(root, tip) : null;
    const files: PrFile[] = [];
    for (const path of candidates) {
      const agentLines = agent.size === 0 ? 0 : (await blame(root, tip, path)).filter((s) => agent.has(s)).length;
      if (agentLines > 0) files.push({ path, sensitive: sensitiveOf(path, cfg) as string, agentLines, owners: codeowners ? ownersOf(codeowners.rules, path) : [], read: false });
    }

    // Review so far: always fetched fresh, never from the cache, since an open pull request keeps changing.
    let evidence: PullEvidence | undefined;
    let needed: number | undefined;
    if (files.length > 0 && ctx.gh && number !== null) {
      try {
        const raw = (await ctx.gh.pulls([number])).get(number);
        if (raw) {
          evidence = evaluate(raw, cfg);
          // The report only sees merged pull requests; this one is still open.
          if (raw.mergedAt === null && evidence.rule === "merged without review") evidence = { ...evidence, rule: "no review yet" };
          needed = requiredDwell(raw.additions + raw.deletions, cfg);
        } else ctx.notes.push(`Pull request #${number} wasn't found on GitHub.`);
      } catch (err) {
        if (!(err instanceof HostError)) throw err;
        ctx.notes.push(`Couldn't read the reviews (${err.message}).`);
      }
    } else if (files.length > 0) {
      ctx.notes.push(number === null ? "No pull request number (pass --pr <n> outside GitHub Actions), so reviews weren't checked." : `Reviews weren't checked (${ctx.offlineReason}).`);
    }
    for (const f of files) f.read = evidence?.status === "read" && (f.owners.length === 0 || ownedByReader(f.owners, evidence.readers, cfg.teams));
    const status: ReadStatus = evidence ? (files.every((f) => f.read) ? "read" : "unread") : "unknown";
    const warn = files.some((f) => !f.read);
    const markdown = render({ number, files, evidence, needed, warn, strict: codeowners !== null });

    let comment: PrResult["comment"] = "none";
    if (opts.comment) {
      if (!ctx.gh || number === null) throw new UserError("--comment needs GITHUB_TOKEN and a pull request (run it on a pull_request event, or pass --pr <n>).");
      try {
        // Warn by creating or updating the comment; once cleared, update an existing one but never post a new "all fine".
        if (warn) comment = await ctx.gh.upsertComment(number, PR_MARKER, markdown);
        else if (await ctx.gh.findComment(number, PR_MARKER)) comment = await ctx.gh.upsertComment(number, PR_MARKER, markdown);
      } catch (err) {
        if (err instanceof HostError) throw new UserError(`Couldn't comment on #${number}: ${err.message}.`);
        throw err;
      }
    }
    return { number, base: baseRef, head: tip, files, status, rule: evidence?.rule ?? "reviews not checked", warn, comment, markdown, notes: [...new Set(ctx.notes)] };
  } finally {
    ctx.cache.close();
  }
}

function minutes(seconds: number): string {
  return seconds < 120 ? `${seconds}s` : `${Math.round(seconds / 60)} min`;
}

function render(r: { number: number | null; files: PrFile[]; evidence: PullEvidence | undefined; needed: number | undefined; warn: boolean; strict: boolean }): string {
  const lines = r.files.reduce((s, f) => s + f.agentLines, 0);
  const footer = "<sub>Posted by [neverread](https://github.com/git-ishaan/neverread); this comment updates itself.</sub>";
  if (!r.warn) {
    return [PR_MARKER, "### neverread: reviewed", "", `The agent-written code this pull request adds to sensitive paths has been read by a person (${r.evidence?.rule ?? "reviewed"}).`, "", footer].join("\n");
  }
  const table = ["| File | Sensitive | Agent-written lines |" + (r.strict ? " Owners |" : ""), "|---|---|---|" + (r.strict ? "---|" : ""), ...r.files.filter((f) => !f.read).map((f) => `| \`${f.path}\` | ${f.sensitive} | ${f.agentLines} |` + (r.strict ? ` ${f.owners.join(" ") || "any"} |` : ""))];
  const state = r.evidence ? (r.evidence.status === "read" ? "it was read, but not by a code owner" : `no person has read it yet: ${r.evidence.rule}`) : "its reviews couldn't be checked";
  const how = `It counts as read once a person other than the author leaves a review comment on the changes, requests changes, approves after reading${r.needed ? ` (at least ${minutes(r.needed)} for this size)` : ""}, or adds a commit by hand.${r.strict ? " On files with CODEOWNERS owners, that person must be an owner." : ""}`;
  return [PR_MARKER, "### neverread: unreviewed agent code on sensitive paths", "", `This pull request adds **${lines} agent-written line${lines === 1 ? "" : "s"}** to sensitive paths, and ${state}.`, "", ...table, "", how, "", footer].join("\n");
}

/** Terminal summary of a check. */
export function renderPr(r: PrResult): string {
  const out = [`neverread pr${r.number === null ? "" : ` #${r.number}`}: ${r.files.length === 0 ? "no agent-written lines on sensitive paths" : `${r.files.reduce((s, f) => s + f.agentLines, 0)} agent-written lines on ${r.files.length} sensitive file${r.files.length === 1 ? "" : "s"}`}`];
  for (const f of r.files) out.push(`  ${f.read ? "read  " : "UNREAD"}  ${f.path}  (${f.sensitive}, ${f.agentLines} lines${f.owners.length ? `, owners ${f.owners.join(" ")}` : ""})`);
  if (r.files.length > 0) out.push(`  Review: ${r.status === "unknown" ? "not checked" : r.rule}`);
  if (r.comment !== "none") out.push(`  Comment ${r.comment} on #${r.number}.`);
  for (const n of r.notes) out.push(`  ${n}`);
  return out.join("\n");
}
