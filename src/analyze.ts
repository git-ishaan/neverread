import { Cache, defaultCachePath } from "./cache.js";
import { classify } from "./classify.js";
import { loadCodeowners, ownedByReader, ownersOf } from "./codeowners.js";
import { type Config, DEFAULT_IGNORE, globToRegExp, loadConfig, loadIgnore } from "./config.js";
import { blame, churn, commitAt, commitDate, commits, defaultBranch, filesAt, head, isAncestor, prFromSubject, prsFromHistory, reachable, remoteUrl, repoRoot, touchedBetween } from "./git.js";
import { GitHub, HostError, parseRemote, type RawPull } from "./github.js";
import type { CommitInfo, FileScore, PullEvidence, QueueItem, Report, TrendPoint } from "./model.js";
import { loadReads } from "./reads.js";
import { evaluate } from "./review.js";

export interface AnalyzeOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Never contact GitHub: direct pushes and trailers only, labeled partial. */
  offline?: boolean;
  /** Ignore cached GitHub answers. */
  refresh?: boolean;
  /** CODEOWNERS strict mode, on top of `codeowners: true` in .neverread.yml. */
  codeowners?: boolean;
  cache?: string;
  fetch?: typeof fetch;
  onProgress?: (message: string) => void;
}

/** Built-in sensitive paths: weighted 3× in the risk ranking. */
const SENSITIVE = /(?:^|\/)(auth\w*|login|session\w*|oauth|sso|passwords?|secrets?|tokens?|crypto\w*|encrypt\w*|cipher|payments?|billing|invoices?|refunds?|checkout|stripe|migrations?|infra\w*|terraform|k8s|kubernetes|helm|deploy\w*|\.github\/workflows|permissions?|acl|rbac|admin|security)(?:\/|\.|_|-|$)/i;
const SENSITIVE_WEIGHT = 3;
const BLAME_CONCURRENCY = 8;

/** Unread reasons, most serious first: the one shown for a file. */
const SEVERITY = [/^direct push/, /^merged without review/, /^reviewed by bots only/, /^approved after/, /^read, but not by a code owner/, /./];

/** The sensitive-path pattern a file matches (.neverread.yml's `sensitive` first, then the built-in list), or null. */
export function sensitiveOf(file: string, cfg: Config): string | null {
  return cfg.sensitive.map(globToRegExp).find((re) => re.test(file))?.source ?? SENSITIVE.exec(file)?.[1]?.toLowerCase() ?? null;
}

export interface Context {
  root: string;
  cfg: Config;
  cache: Cache;
  repo: string | null;
  gh: GitHub | undefined;
  notes: string[];
  offlineReason: string | undefined;
  onProgress: (m: string) => void;
}

export function openContext(opts: AnalyzeOptions): Context {
  const root = repoRoot(opts.cwd);
  const remote = parseRemote(remoteUrl(root), opts.env.GITHUB_GRAPHQL_URL, opts.env.GITHUB_API_URL);
  const token = opts.env.GITHUB_TOKEN || opts.env.GH_TOKEN || undefined;
  const cache = new Cache(opts.cache ?? defaultCachePath(opts.env));
  const repo = remote ? `${remote.owner}/${remote.name}` : null;
  let offlineReason: string | undefined;
  if (opts.offline) offlineReason = "--offline";
  else if (!remote) offlineReason = "no GitHub remote (origin)";
  else if (!token) offlineReason = "no GITHUB_TOKEN (or GH_TOKEN) set";
  if (repo && opts.refresh) cache.clearRepo(repo);
  const cfg = loadConfig(root);
  if (opts.codeowners) cfg.codeowners = true;
  return { root, cfg, cache, repo, gh: offlineReason || !remote || !token ? undefined : new GitHub(remote, token, opts.fetch), notes: [], offlineReason, onProgress: opts.onProgress ?? (() => {}) };
}

export async function analyze(opts: AnalyzeOptions): Promise<Report> {
  const ctx = openContext(opts);
  try {
    return await snapshot(ctx, head(ctx.root), { queue: true });
  } finally {
    ctx.cache.close();
  }
}

/** Unread share at the end of each of the last `weeks` weeks, from history (cached PR answers are reused). */
export async function trend(opts: AnalyzeOptions, weeks = 12): Promise<{ points: TrendPoint[]; partial: boolean; notes: string[] }> {
  const ctx = openContext(opts);
  try {
    const tip = head(ctx.root);
    const end = commitDate(ctx.root, tip);
    const points: TrendPoint[] = [];
    let partial = false;
    for (let i = weeks - 1; i >= 0; i--) {
      const weekEnd = new Date(end.getTime() - i * 7 * 86_400_000);
      const commit = commitAt(ctx.root, tip, weekEnd);
      if (!commit) continue;
      ctx.onProgress(`week ending ${weekEnd.toISOString().slice(0, 10)}`);
      const r = await snapshot(ctx, commit, { queue: false });
      partial ||= r.partial;
      points.push({ week: weekEnd.toISOString().slice(0, 10), commit, lines: r.totals.lines, unread: r.totals.unreadLines, share: r.share.unread });
    }
    return { points, partial, notes: [...new Set(ctx.notes)] };
  } finally {
    ctx.cache.close();
  }
}

async function snapshot(ctx: Context, rev: string, opts: { queue: boolean }): Promise<Report> {
  const started = performance.now();
  const { root, cfg, cache } = ctx;
  const ignore = [...DEFAULT_IGNORE, ...loadIgnore(root), ...cfg.ignore].map(globToRegExp);
  const files = filesAt(root, rev).filter((f) => !ignore.some((re) => re.test(f)));

  // 1. Blame every file. Cached by commit, so an unchanged HEAD costs nothing the second time; on a new commit,
  //    files no commit since an earlier fully blamed commit touched reuse that blame, so only changed files run git blame.
  const blamed = new Map<string, string[]>();
  const base = blameBase(ctx, rev);
  const reused: [string, string[]][] = [];
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: BLAME_CONCURRENCY }, async () => {
      for (let f = files[next++]; f !== undefined; f = files[next++]) {
        let shas = cache.blame(root, rev, f);
        if (!shas && base && !base.touched.has(f)) {
          shas = cache.blame(root, base.rev, f);
          if (shas) reused.push([f, shas]);
        }
        if (!shas) {
          shas = await blame(root, rev, f);
          cache.setBlame(root, rev, f, shas);
        }
        blamed.set(f, shas);
        if (++done % 200 === 0) ctx.onProgress(`blamed ${done}/${files.length} files`);
      }
    }),
  );
  cache.transaction(() => {
    for (const [f, shas] of reused) cache.setBlame(root, rev, f, shas);
    cache.markBlamed(root, rev);
  });
  if (base) ctx.onProgress(`reused blame for ${reused.length} of ${files.length} files from ${base.rev.slice(0, 7)}`);

  // 2. Who wrote each commit.
  const shas = [...new Set([...blamed.values()].flat())];
  const raw = commits(root, shas);
  const info = new Map<string, CommitInfo>();
  for (const sha of shas) {
    const c = raw.get(sha);
    if (c) info.set(sha, { sha, date: c.date, subject: c.subject, agent: classify(c), pr: null, prSource: "none" });
  }
  const agentShas = shas.filter((s) => info.get(s)?.agent);

  // 3. Which pull request each agent commit came in, and whether it was read.
  const evidence = new Map<number, PullEvidence>();
  let online = ctx.gh !== undefined && ctx.repo !== null;
  if (online) {
    try {
      await resolveOnline(ctx, agentShas, info, evidence);
    } catch (err) {
      if (!(err instanceof HostError)) throw err;
      ctx.notes.push(`GitHub stopped answering (${err.message}); the rest uses local history only.`);
      ctx.offlineReason ??= err.message;
      ctx.gh = undefined;
      online = false;
    }
  }
  if (!online) {
    const local = prsFromHistory(root, rev);
    for (const sha of agentShas) {
      const c = info.get(sha) as CommitInfo;
      if (c.prSource !== "none") continue;
      const n = local.get(sha) ?? prFromSubject(c.subject);
      if (n) {
        c.pr = n;
        c.prSource = "message";
      }
    }
  }

  // 4. Recorded reads (neverread ack).
  const reads = loadReads(root);
  const reach = new Map<string, Set<string>>();
  const acked = (file: string, sha: string) =>
    reads.some((r) => {
      if (r.file !== file) return false;
      if (!reach.has(r.commit)) reach.set(r.commit, reachable(root, r.commit));
      return reach.get(r.commit)?.has(sha) ?? false;
    });

  // 5. Lines → files. In CODEOWNERS strict mode, a read pull request only counts on files one of its readers owns.
  const codeowners = cfg.codeowners ? loadCodeowners(root, rev) : null;
  if (cfg.codeowners && !codeowners) ctx.notes.push("CODEOWNERS strict mode is on, but there's no CODEOWNERS file at this commit; the normal read rules apply.");
  if (codeowners) {
    const teams = [...new Set(codeowners.rules.flatMap((r) => r.owners).filter((o) => o.startsWith("@") && o.includes("/") && !cfg.teams[o.toLowerCase()]))];
    if (teams.length > 0) ctx.notes.push(`CODEOWNERS strict mode: list the members of ${teams.join(", ")} under teams in .neverread.yml; until then their reviews don't count as an owner's.`);
  }
  const branch = defaultBranch(root);
  const changes = churn(root, rev);
  const scores: FileScore[] = [];
  const direct = new Map<string, number>();
  let unknownSeen = false;
  for (const file of files) {
    const lines = blamed.get(file) ?? [];
    if (lines.length === 0) continue;
    const s: FileScore = { path: file, lines: lines.length, agentLines: 0, unreadLines: 0, unknownLines: 0, readLines: 0, ackedLines: 0, sensitive: null, churn: changes.get(file) ?? 0, risk: 0, reason: null, prs: [] };
    const reasons: string[] = [];
    for (const sha of lines) {
      const c = info.get(sha);
      if (!c?.agent) continue;
      s.agentLines++;
      if (acked(file, sha)) {
        s.ackedLines++;
        s.readLines++;
        continue;
      }
      if (c.pr !== null && !s.prs.includes(c.pr)) s.prs.push(c.pr);
      const e = c.pr !== null ? evidence.get(c.pr) : undefined;
      if (c.prSource === "none") {
        s.unreadLines++;
        direct.set(sha, (direct.get(sha) ?? 0) + 1);
        reasons.push(`direct push to ${branch}`);
      } else if (!e) {
        s.unknownLines++;
        unknownSeen = true;
      } else if (e.status === "read") {
        const owners = codeowners ? ownersOf(codeowners.rules, file) : [];
        if (owners.length > 0 && !ownedByReader(owners, e.readers, cfg.teams)) {
          s.unreadLines++;
          reasons.push(`read, but not by a code owner (${owners.join(" ")})`);
        } else s.readLines++;
      } else {
        s.unreadLines++;
        reasons.push(e.rule);
      }
    }
    s.sensitive = sensitiveOf(file, cfg);
    s.risk = Math.round(s.unreadLines * (s.sensitive ? SENSITIVE_WEIGHT : 1) * (1 + Math.min(s.churn, 10) / 10));
    s.reason = reasons.length === 0 ? null : (SEVERITY.map((re) => reasons.find((r) => re.test(r))).find(Boolean) ?? null);
    s.prs.sort((a, b) => a - b);
    scores.push(s);
  }
  scores.sort((a, b) => b.risk - a.risk || b.unreadLines - a.unreadLines || a.path.localeCompare(b.path));

  const totals = { lines: 0, agentLines: 0, unreadLines: 0, unknownLines: 0, readLines: 0, ackedLines: 0 };
  for (const s of scores) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += s[k];
  const share = (n: number) => (totals.lines === 0 ? 0 : Math.round((n / totals.lines) * 1000) / 1000);
  const partial = !online || unknownSeen;
  if (!online) ctx.notes.push(`Partial: review evidence wasn't checked (${ctx.offlineReason}). Only direct pushes count as unread; lines from pull requests are "unknown". Set GITHUB_TOKEN for the full picture.`);

  const queueItems: QueueItem[] = opts.queue
    ? scores
        .filter((s) => s.unreadLines > 0)
        .slice(0, 10)
        .map((s) => ({ path: s.path, unreadLines: s.unreadLines, minutes: Math.max(1, Math.ceil((s.unreadLines / cfg.readingSpeed) * 10)), reason: s.reason ?? "", sensitive: s.sensitive }))
    : [];
  return {
    version: "",
    repo: ctx.repo,
    head: rev,
    mode: online ? "online" : "offline",
    partial,
    totals,
    share: { unread: share(totals.unreadLines), agent: share(totals.agentLines), agentRead: share(totals.readLines), unknown: share(totals.unknownLines) },
    files: scores,
    prs: [...evidence.values()].sort((a, b) => a.number - b.number),
    directPushes: [...direct].map(([sha, agentLines]) => ({ sha, subject: info.get(sha)?.subject ?? "", agentLines })).sort((a, b) => b.agentLines - a.agentLines),
    queue: queueItems,
    notes: [...new Set(ctx.notes)],
    durationMs: Math.round(performance.now() - started),
  };
}

/** The most recent fully blamed commit that `rev` descends from, and the files touched since; undefined when none. */
function blameBase(ctx: Context, rev: string): { rev: string; touched: Set<string> } | undefined {
  for (const prev of ctx.cache.blamedRevs(ctx.root, 5)) {
    if (prev === rev) return undefined;
    if (isAncestor(ctx.root, prev, rev)) return { rev: prev, touched: touchedBetween(ctx.root, prev, rev) };
  }
  return undefined;
}

async function resolveOnline(ctx: Context, agentShas: string[], info: Map<string, CommitInfo>, evidence: Map<number, PullEvidence>): Promise<void> {
  const gh = ctx.gh as GitHub;
  const repo = ctx.repo as string;
  const uncached = agentShas.filter((s) => ctx.cache.commitPr(repo, s) === undefined);
  if (uncached.length > 0) {
    ctx.onProgress(`looking up pull requests for ${uncached.length} commits`);
    const found = await gh.pullsForCommits(uncached);
    ctx.cache.transaction(() => {
      for (const [sha, pr] of found) ctx.cache.setCommitPr(repo, sha, pr);
    });
  }
  for (const sha of agentShas) {
    const c = info.get(sha) as CommitInfo;
    const pr = ctx.cache.commitPr(repo, sha) ?? null;
    c.pr = pr;
    c.prSource = pr === null ? "none" : "host";
  }
  const numbers = [...new Set(agentShas.map((s) => info.get(s)?.pr).filter((n): n is number => typeof n === "number"))];
  const missing = numbers.filter((n) => !ctx.cache.pull(repo, n));
  if (missing.length > 0) {
    ctx.onProgress(`reading reviews of ${missing.length} pull requests`);
    const pulls = await gh.pulls(missing);
    ctx.cache.transaction(() => {
      for (const [n, p] of pulls) ctx.cache.setPull(repo, n, p);
    });
  }
  for (const n of numbers) {
    const p = ctx.cache.pull<RawPull>(repo, n);
    if (p) evidence.set(n, evaluate(p, ctx.cfg));
  }
}
