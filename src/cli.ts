import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze, type AnalyzeOptions, trend } from "./analyze.js";
import { head, repoRoot, userIdentity, filesAt } from "./git.js";
import { UserError } from "./model.js";
import { checkPullRequest, renderPr } from "./pr.js";
import { addReads, READS_PATH } from "./reads.js";
import { badge, card, html, renderQueue, renderText, renderTrend } from "./report.js";

export const VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

const HELP = `neverread: which code did an agent write that no person ever reviewed?

Usage
  neverread                  the report: unread share, highest-risk unread files
  neverread queue            the 10 files to read first, with reading time
  neverread ack <file…>      record that you read these files (in .neverread/reads.json; commit it)
  neverread trend            unread share at the end of each of the last 12 weeks
  neverread pr               pre-merge check: agent-written lines this pull request adds to sensitive paths,
                             and whether a person has read them yet (for a pull_request workflow)

Options
  --details        every risky file, every pull request with the rule that decided it, direct pushes
  --json           machine-readable report (schema/report.schema.json)
  --html           write neverread-report.html: a treemap and a sortable table, one offline file
  --card           write neverread-card.svg (the repository name is hidden unless --show-repo)
  --show-repo      put the repository name on the card
  --badge          write neverread-badge.json, a shields.io endpoint badge for read coverage
  --out-dir <dir>  where those files go (default: current folder)
  --offline        don't contact GitHub: direct pushes and trailers only, labeled partial
  --refresh        ignore cached GitHub answers
  --codeowners     strict mode: on files with CODEOWNERS owners, only an owner's review counts as read
  --weeks <n>      with trend: how many weeks (default 12)
  --comment        with pr: post or update one comment on the pull request (needs pull-requests: write)
  --fail           with pr: exit 1 while sensitive agent code is unread, to use it as a required check
  --pr <n>         with pr: the pull request number (read from the Actions event when omitted)
  --base <ref>     with pr: what it merges into (default: the event's base, else origin's default branch)
  --plain          no color or block characters
  --no-color       no color (NO_COLOR is respected too)
  -h, --help / -v, --version

Review evidence needs GITHUB_TOKEN (or GH_TOKEN) with read access to the repository; without one, results
are partial. Answers are cached in ~/.cache/neverread (NEVERREAD_CACHE to move it).
Exit codes: 0 done, 1 neverread pr --fail found unread sensitive agent code, 2 usage or runtime error.`;

const DEFINITION = 'Read = a person (not a bot, not the author) left a review comment, requested changes, approved after 60s per 100 lines (2 min minimum), or added commits by hand. Change it in .neverread.yml.';

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  fetch?: typeof fetch;
  now?: () => Date;
}

export async function main(argv: string[], io: CliIo): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        details: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        html: { type: "boolean", default: false },
        card: { type: "boolean", default: false },
        "show-repo": { type: "boolean", default: false },
        badge: { type: "boolean", default: false },
        "out-dir": { type: "string" },
        offline: { type: "boolean", default: false },
        refresh: { type: "boolean", default: false },
        codeowners: { type: "boolean", default: false },
        weeks: { type: "string" },
        comment: { type: "boolean", default: false },
        fail: { type: "boolean", default: false },
        pr: { type: "string" },
        base: { type: "string" },
        plain: { type: "boolean", default: false },
        "no-color": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (err) {
    return usage(io, (err as Error).message);
  }
  const v = args.values;
  if (v.help) return io.stdout(HELP), 0;
  if (v.version) return io.stdout(VERSION), 0;
  const [command, ...rest] = args.positionals;
  const color = io.isTTY && !v["no-color"] && !v.plain && !("NO_COLOR" in io.env);
  const progress = io.isTTY && !v.json ? (m: string) => io.stderr(`\x1b[2K\rneverread: ${m}`) : undefined;
  const opts: AnalyzeOptions = { cwd: io.cwd, env: io.env, offline: v.offline, refresh: v.refresh, codeowners: v.codeowners, ...(io.fetch ? { fetch: io.fetch } : {}), ...(progress ? { onProgress: progress } : {}) };
  const clear = () => progress && io.stderr("\x1b[2K\r\x1b[1A");

  try {
    if (command === "ack") {
      if (rest.length === 0) return usage(io, "Name the files you read: neverread ack src/auth/session.ts");
      const root = repoRoot(io.cwd);
      const sha = head(root);
      const tracked = new Set(filesAt(root, sha));
      // Real paths on both sides: git reports them (macOS /var is /private/var).
      const real = (p: string) => (existsSync(p) ? realpathSync.native(p) : p);
      const realRoot = real(root);
      const files = rest.map((f) => relative(realRoot, real(isAbsolute(f) ? f : resolve(io.cwd, f))).split("\\").join("/"));
      const unknown = rest.filter((_, i) => !tracked.has(files[i] as string));
      if (unknown.length > 0) return usage(io, `Not a committed file at HEAD: ${unknown.join(", ")}. neverread ack records reads of committed code.`);
      addReads(root, files, sha, userIdentity(root), io.now?.() ?? new Date());
      const r = await analyze({ ...opts, offline: true, ...(opts.onProgress ? {} : {}) });
      clear();
      io.stdout(`Recorded ${files.length} read${files.length === 1 ? "" : "s"} at ${sha.slice(0, 7)} in ${READS_PATH}. Commit it so the read counts for everyone.`);
      io.stdout(`Agent-written lines now read: ${r.totals.ackedLines} by ack. Run neverread for the updated report.`);
      return 0;
    }
    if (command === "pr") {
      if (rest.length > 0) return usage(io, `Unexpected argument "${rest[0]}".`);
      const pr = v.pr === undefined ? undefined : Number(v.pr);
      if (pr !== undefined && (!Number.isInteger(pr) || pr < 1)) return usage(io, "--pr takes a pull request number.");
      const r = await checkPullRequest({ ...opts, ...(pr ? { pr } : {}), ...(v.base ? { base: v.base } : {}), comment: v.comment });
      clear();
      io.stdout(v.json ? JSON.stringify({ version: VERSION, ...r }, null, 2) : renderPr(r));
      return v.fail && r.warn ? 1 : 0;
    }
    if (command === "trend") {
      if (rest.length > 0) return usage(io, `Unexpected argument "${rest[0]}".`);
      const weeks = v.weeks === undefined ? 12 : Number(v.weeks);
      if (!Number.isInteger(weeks) || weeks < 1 || weeks > 104) return usage(io, "--weeks takes a whole number from 1 to 104.");
      const t = await trend(opts, weeks);
      clear();
      io.stdout(v.json ? JSON.stringify({ version: VERSION, ...t }, null, 2) : renderTrend(t.points, v.plain, t.partial));
      return 0;
    }
    if (command !== undefined && command !== "queue") return usage(io, `Unknown command "${command}". Commands: queue, ack, trend, pr.`);
    if (rest.length > 0) return usage(io, `Unexpected argument "${rest[0]}".`);

    const report = { ...(await analyze(opts)), version: VERSION };
    clear();
    const outDir = v["out-dir"] ?? io.cwd;
    const written: string[] = [];
    const save = (name: string, content: string) => {
      const path = join(outDir, name);
      writeFileSync(path, content);
      written.push(path);
    };
    if (v.html) save("neverread-report.html", html(report));
    if (v.card) save("neverread-card.svg", card(report, v["show-repo"]));
    if (v.badge) save("neverread-badge.json", `${JSON.stringify(badge(report), null, 2)}\n`);

    if (v.json) io.stdout(JSON.stringify(report, null, 2));
    else if (command === "queue") io.stdout(renderQueue(report));
    else {
      io.stdout(renderText(report, { color, plain: v.plain, details: v.details }));
      if (!existsSync(join(report.repo === null ? io.cwd : repoRoot(io.cwd), ".neverread.yml"))) io.stdout(color ? `\x1b[2m  ${DEFINITION}\x1b[0m` : `  ${DEFINITION}`);
    }
    if (!v.json) for (const w of written) io.stdout(`Wrote ${w}`);
    return 0;
  } catch (err) {
    if (err instanceof UserError) {
      clear();
      io.stderr(err.message);
      return 2;
    }
    throw err;
  }
}

function usage(io: CliIo, message: string): number {
  io.stderr(`${message}\nRun neverread --help for usage.`);
  return 2;
}
