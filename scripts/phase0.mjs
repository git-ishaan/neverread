// Phase 0 check on a real repository: blame → commit → pull request → review evidence, for 20 sampled lines.
// Prints each line's commit, PR, verdict and rule so they can be checked by hand against GitHub.
// Run it locally; it is not part of CI, so no public log ever carries another project's results.
//   GITHUB_TOKEN=… node scripts/phase0.mjs [workdir]
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze, blame, Cache, classify, evaluate, loadConfig } from "../dist/src/index.js";

const REPO = "https://github.com/anthropics/claude-code-action.git";
const COMMIT = "9fa68854da5fadef4ed3dce240325a0dfe251880"; // pinned so the check is reproducible
const dir = process.argv[2] ?? join(tmpdir(), "neverread-phase0");
if (!existsSync(join(dir, ".git"))) execFileSync("git", ["clone", "-q", REPO, dir], { stdio: "inherit" });
execFileSync("git", ["-C", dir, "checkout", "-q", COMMIT]);
const cache = join(dir, "..", "neverread-phase0.db");

const started = performance.now();
const report = await analyze({ cwd: dir, env: { ...process.env, NEVERREAD_CACHE: cache } });
console.log(`first run: ${Math.round(performance.now() - started)} ms, mode ${report.mode}, ${report.totals.lines} lines, ${report.prs.length} PRs`);
const again = performance.now();
await analyze({ cwd: dir, env: { ...process.env, NEVERREAD_CACHE: cache } });
console.log(`cached re-run: ${Math.round(performance.now() - again)} ms`);
// The repository's unread score is deliberately not printed: per the PRD's ethics, this check covers correctness and speed only.

// 20 agent-written lines, evenly spaced over the files that have them.
const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const db = new Cache(cache);
const cfg = loadConfig(dir);
const files = report.files.filter((f) => f.agentLines > 0).map((f) => f.path).sort();
const picks = [];
for (let i = 0; i < 20 && files.length > 0; i++) picks.push(files[Math.floor((i * files.length) / 20)]);
for (const file of picks) {
  const shas = await blame(dir, head, file);
  const msg = (sha) => execFileSync("git", ["-C", dir, "show", "-s", "--format=%an%x00%ae%x00%B", sha], { encoding: "utf8" }).split("\0");
  const lineNo = shas.findIndex((s) => { const [n, e, m] = msg(s); return classify({ authorName: n, authorEmail: e, message: m }); });
  if (lineNo < 0) continue;
  const sha = shas[lineNo];
  const pr = db.commitPr(report.repo, sha);
  const raw = pr ? db.pull(report.repo, pr) : undefined;
  const e = raw ? evaluate(raw, cfg) : undefined;
  console.log(`${file}:${lineNo + 1}  ${sha.slice(0, 7)}  ${pr ? `#${pr}` : "direct push"}  ${e ? `${e.status}: ${e.rule}` : "no PR data"}`);
}
db.close();
