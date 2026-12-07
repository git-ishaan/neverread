import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { analyze } from "../src/analyze.js";
import { ownedByReader, ownersOf, parseCodeowners } from "../src/codeowners.js";
import type { Report } from "../src/model.js";
import { CLAUDE, cleanup, type FakeGraphQL, fakeGraphQL, lines, Repo, run, tempDir } from "./helpers.js";

after(cleanup);

/**
 * The labeled fixture (A3). 350 lines; agent-written 225; unread 105 = 30.0%:
 *   #1 feature1   40 agent lines, review comment by a person                 → read
 *   #2 feature2   50 agent lines, approved 10s after ready (needs 120s)      → unread
 *   #3 feature3   30 agent lines, approved and commented by a review bot     → unread
 *   #4 refund     60 agent lines, approved after 10 minutes                   → read
 *   #5 feature5   20 agent lines, a person added a commit by hand             → read
 *   direct push   25 agent lines in src/auth/session.ts, no pull request      → unread
 *   app, util    125 human lines
 */
function labeledRepo(api: FakeGraphQL): Repo {
  const repo = new Repo();
  const week = (n: number) => new Date(Date.UTC(2026, 0, 1) - n * 7 * 86_400_000).toISOString();
  repo.commit("Initial", { "src/app.ts": lines("app", 100) }, week(11));
  const prs: [number, string, string, number, string][] = [
    [1, "Add feature1", "src/feature1.ts", 40, week(9)],
    [2, "Add feature2", "src/feature2.ts", 50, week(7)],
    [3, "Add feature3", "src/feature3.ts", 30, week(5)],
    [4, "Handle refunds", "src/billing/refund.ts", 60, week(4)],
    [5, "Add feature5", "src/feature5.ts", 20, week(3)],
  ];
  for (const [n, title, file, count, date] of prs) {
    const sha = repo.commit(`${title} (#${n})\n\n${CLAUDE}`, { [file]: lines(`f${n}_`, count) }, date);
    api.commitPrs.set(sha, n);
  }
  repo.commit(`Speed up sessions\n\n${CLAUDE}`, { "src/auth/session.ts": lines("s", 25) }, week(2));
  repo.commit("Add util", { "src/util.ts": lines("u", 25) }, week(0));
  api.pulls.set(1, { number: 1, additions: 40, commenters: [{ login: "alice" }] });
  api.pulls.set(2, { number: 2, additions: 50, readyAt: "2026-01-01T10:00:00Z", reviews: [{ login: "bob", state: "APPROVED", submittedAt: "2026-01-01T10:00:10Z" }] });
  api.pulls.set(3, { number: 3, additions: 30, reviews: [{ login: "coderabbitai", type: "Bot", state: "APPROVED", submittedAt: "2026-01-01T12:00:00Z" }], commenters: [{ login: "coderabbitai", type: "Bot" }] });
  api.pulls.set(4, { number: 4, additions: 60, readyAt: "2026-01-01T10:00:00Z", reviews: [{ login: "carol", state: "APPROVED", submittedAt: "2026-01-01T10:10:00Z" }] });
  api.pulls.set(5, { number: 5, additions: 20, commits: [{ message: `Add feature5\n\n${CLAUDE}` }, { message: "Fix naming", name: "Dana", email: "dana@example.com", login: "dana" }] });
  return repo;
}

describe("online, with a token (A1, A3, A4, A5)", () => {
  let api: FakeGraphQL;
  let repo: Repo;
  let report: Report;
  let env: NodeJS.ProcessEnv;
  before(async () => {
    api = await fakeGraphQL();
    repo = labeledRepo(api);
    env = { GITHUB_TOKEN: "test-token", GITHUB_GRAPHQL_URL: api.url, NEVERREAD_CACHE: join(tempDir(), "cache.db") };
    report = await analyze({ cwd: repo.dir, env });
  });
  after(() => api.close());

  it("matches the labeled unread share (A3)", () => {
    assert.equal(report.mode, "online");
    assert.equal(report.partial, false);
    assert.deepEqual(report.totals, { lines: 350, agentLines: 225, unreadLines: 105, unknownLines: 0, readLines: 120, ackedLines: 0 });
    assert.ok(Math.abs(report.share.unread * 100 - 30.0) <= 1, `${report.share.unread}`);
  });

  it("applies each read rule and says which one (A5)", () => {
    const rule = (n: number) => report.prs.find((p) => p.number === n);
    assert.deepEqual([1, 2, 3, 4, 5].map((n) => rule(n)?.status), ["read", "unread", "unread", "read", "read"]);
    assert.equal(rule(1)?.rule, "review comments by a person");
    assert.equal(rule(2)?.rule, "approved after 10s (needs 2m for 50 lines)");
    assert.equal(rule(4)?.rule, "approved by a person after 10m (needs 2m)");
    assert.equal(rule(5)?.rule, "a person added commits by hand");
  });

  it("lists review bots but never counts them as people (A4)", () => {
    const p3 = report.prs.find((p) => p.number === 3);
    assert.equal(p3?.status, "unread");
    assert.deepEqual(p3?.botReviewers, ["coderabbitai"]);
    assert.equal(p3?.humanReviews, 0);
    assert.match(p3?.rule ?? "", /^reviewed by bots only \(coderabbitai\)/);
  });

  it("ranks sensitive, unread files first, with the reason", () => {
    assert.deepEqual(report.files.slice(0, 3).map((f) => [f.path, f.unreadLines, f.reason]), [
      ["src/auth/session.ts", 25, "direct push to main"],
      ["src/feature2.ts", 50, "approved after 10s (needs 2m for 50 lines)"],
      ["src/feature3.ts", 30, "reviewed by bots only (coderabbitai)"],
    ]);
    assert.equal(report.files[0]?.sensitive, "auth");
    assert.equal(report.directPushes[0]?.agentLines, 25);
  });

  it("shows the rule for every pull request in --details, without naming reviewers by default (A5)", async () => {
    const plain = await run(["--plain"], repo.dir, env);
    assert.match(plain.stdout, /^neverread: acme\/api, 350 lines, 5 pull requests analyzed/);
    assert.match(plain.stdout, /Never read by a human +30% {3}\(105 lines\)/);
    assert.ok(!/bob|carol|alice|dana/.test(plain.stdout), "default view names no reviewers");
    const details = await run(["--details", "--plain"], repo.dir, env);
    for (const n of [1, 2, 3, 4, 5]) assert.match(details.stdout, new RegExp(`#${n} +(read|unread) +\\S`));
    assert.match(details.stdout, /#2 +unread +approved after 10s/);
    assert.match(details.stdout, /https:\/\/github\.com\/acme\/api\/pull\/3/);
  });

  it("re-runs on an unchanged HEAD from the cache, without asking GitHub again, in under 20s (A8)", async () => {
    const before = api.requests.length;
    const started = performance.now();
    const again = await analyze({ cwd: repo.dir, env });
    assert.ok(performance.now() - started < 20_000);
    assert.equal(api.requests.length, before, "no GitHub requests on a cached re-run");
    assert.deepEqual(again.totals, report.totals);
  });

  it("--json validates against the published schema", async () => {
    const schema = JSON.parse(readFileSync(fileURLToPath(new URL("../../schema/report.schema.json", import.meta.url)), "utf8"));
    const validate = new Ajv2020({ allErrors: true, validateFormats: false }).compile(schema);
    const out = await run(["--json"], repo.dir, env);
    assert.ok(validate(JSON.parse(out.stdout)), JSON.stringify(validate.errors));
  });

  it("estimates reading time at 200 lines per 10 minutes, configurable (A10)", async () => {
    assert.deepEqual(report.queue.map((q) => [q.path, q.minutes]), [["src/auth/session.ts", 2], ["src/feature2.ts", 3], ["src/feature3.ts", 2]]);
    repo.write({ ".neverread.yml": "readingSpeed: 25\n" });
    const slow = await analyze({ cwd: repo.dir, env });
    assert.deepEqual(slow.queue.map((q) => q.minutes), [10, 20, 12]);
    const q = await run(["queue"], repo.dir, env);
    assert.match(q.stdout, /^Read queue: 3 files, about 42m/);
    repo.write({ ".neverread.yml": "" });
  });

  it("outputs 12 weekly points from history without re-fetching cached pull requests (A11)", async () => {
    const pullQueriesBefore = api.requests.filter((q) => q.includes("pullRequest(")).length;
    const out = await run(["trend", "--json"], repo.dir, env);
    const t = JSON.parse(out.stdout) as { points: { week: string; share: number }[] };
    assert.equal(t.points.length, 12);
    assert.equal(t.points[0]?.share, 0, "only the human Initial commit 11 weeks ago");
    assert.ok(Math.abs((t.points.at(-1)?.share ?? 0) - 0.3) < 0.001);
    assert.equal(api.requests.filter((q) => q.includes("pullRequest(")).length, pullQueriesBefore, "cached pull requests aren't fetched again");
    assert.match((await run(["trend", "--plain"], repo.dir, env)).stdout, /^Unread over the last 12 weeks/);
  });
});

describe("offline, without a token (A1, A2)", () => {
  it("counts direct pushes as unread, pull request lines as unknown, and says it's partial", async () => {
    const api = await fakeGraphQL();
    const repo = labeledRepo(api);
    await api.close();
    const env = { NEVERREAD_CACHE: join(tempDir(), "cache.db") };
    const report = await analyze({ cwd: repo.dir, env });
    assert.equal(report.mode, "offline");
    assert.equal(report.partial, true);
    assert.deepEqual([report.totals.unreadLines, report.totals.unknownLines], [25, 200]);
    const text = await run(["--plain"], repo.dir, env);
    assert.match(text.stdout, /Never read by a human +7% {3}\(25 lines\) at least, see Partial below/);
    assert.match(text.stdout, /Partial: review evidence wasn't checked \(no GITHUB_TOKEN \(or GH_TOKEN\) set\)/);
    assert.match(text.stdout, /Agent-written, unknown +57%/);
  });

  it("finds pull requests from merge commits too", async () => {
    const repo = new Repo();
    repo.commit("Initial", { "a.ts": lines("a", 5) });
    repo.git("switch", "-qc", "feature");
    repo.commit(`Add b\n\n${CLAUDE}`, { "b.ts": lines("b", 10) });
    repo.git("switch", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "feature", "-m", "Merge pull request #7 from acme/feature");
    const report = await analyze({ cwd: repo.dir, env: { NEVERREAD_CACHE: ":memory:" }, offline: true });
    assert.deepEqual([report.totals.unreadLines, report.totals.unknownLines], [0, 10]);
  });
});

describe("ack (A9)", () => {
  it("counts acked lines as read immediately, keeps counting after a re-clone, and expires on new changes", async () => {
    const repo = new Repo(undefined, null);
    repo.commit("Initial", { "src/a.ts": lines("a", 5) });
    repo.commit(`Add session\n\n${CLAUDE}`, { "src/auth/session.ts": lines("s", 40) });
    const env = { NEVERREAD_CACHE: ":memory:" };
    assert.equal((await analyze({ cwd: repo.dir, env })).totals.unreadLines, 40);
    const ack = await run(["ack", "src/auth/session.ts"], repo.dir, env);
    assert.equal(ack.code, 0, ack.stderr);
    assert.match(ack.stdout, /Recorded 1 read at [0-9a-f]{7} in \.neverread\/reads\.json/);
    const record = JSON.parse(readFileSync(join(repo.dir, ".neverread/reads.json"), "utf8")).reads[0];
    assert.deepEqual([record.file, record.reviewer], ["src/auth/session.ts", "Dev <dev@example.com>"]);
    assert.equal((await analyze({ cwd: repo.dir, env })).totals.unreadLines, 0);

    repo.commit("Record read", {});
    const clone = tempDir();
    execFileSync("git", ["clone", "-q", repo.dir, clone]);
    const cloned = await analyze({ cwd: clone, env });
    assert.deepEqual([cloned.totals.unreadLines, cloned.totals.ackedLines], [0, 40]);

    // Lines an agent changes after the read are unread again.
    repo.commit(`Change session\n\n${CLAUDE}`, { "src/auth/session.ts": lines("s", 40).replace("export const s0 = 0;", "export const s0 = 99;") });
    assert.equal((await analyze({ cwd: repo.dir, env })).totals.unreadLines, 1);
  });

  it("rejects files that aren't committed", async () => {
    const repo = new Repo(undefined, null);
    repo.commit("Initial", { "a.ts": "1\n" });
    const r = await run(["ack", "nope.ts"], repo.dir, { NEVERREAD_CACHE: ":memory:" });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Not a committed file at HEAD: nope\.ts/);
  });
});

describe("what gets analyzed", () => {
  it("skips lockfiles, generated and vendored code, and .neverreadignore patterns", async () => {
    const repo = new Repo(undefined, null);
    repo.commit(`Add things\n\n${CLAUDE}`, { "src/a.ts": lines("a", 10), "package-lock.json": "{}\n", "vendor/x.js": lines("v", 5), "dist/app.min.js": "x\n", "src/gen/types.ts": lines("g", 5), ".neverreadignore": "src/gen/\n" });
    const report = await analyze({ cwd: repo.dir, env: { NEVERREAD_CACHE: ":memory:" } });
    assert.deepEqual(report.files.map((f) => f.path).sort(), [".neverreadignore", "src/a.ts"]);
  });

  it("detects agent accounts as authors, and ignores people as co-authors", async () => {
    const repo = new Repo(undefined, null);
    repo.commit("Fix", { "a.ts": lines("a", 3) }, undefined, { name: "Copilot", email: "198982749+Copilot@users.noreply.github.com" });
    repo.commit("Pair\n\nCo-authored-by: Sam <sam@example.com>", { "b.ts": lines("b", 4) });
    const report = await analyze({ cwd: repo.dir, env: { NEVERREAD_CACHE: ":memory:" } });
    assert.equal(report.totals.agentLines, 3);
  });

  it("explains a broken .neverread.yml", async () => {
    const repo = new Repo(undefined, null);
    repo.commit("Initial", { "a.ts": "1\n", ".neverread.yml": "readingSped: 10\n" });
    const r = await run([], repo.dir, { NEVERREAD_CACHE: ":memory:" });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Unknown key "readingSped" in \.neverread\.yml/);
  });
});

describe("incremental blame", () => {
  it("re-blames only files touched since the last run, with results identical to a cold run", async () => {
    const repo = new Repo(undefined, null);
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++) files[`src/f${i}.ts`] = lines(`f${i}_`, 8);
    repo.commit(`Add files\n\n${CLAUDE}`, files, "2026-01-01T00:00:00Z");
    const cache = join(tempDir(), "cache.db");
    const env = { NEVERREAD_CACHE: cache };
    await analyze({ cwd: repo.dir, env });

    // A change and its revert: equal content at both ends, but the blame moves to the revert.
    const original = files["src/f1.ts"] as string;
    repo.commit("Edit f1", { "src/f1.ts": `${original}export const extra = 1;\n` }, "2026-01-02T00:00:00Z");
    repo.commit("Revert f1", { "src/f1.ts": original }, "2026-01-03T00:00:00Z");
    // A side branch merged with --no-ff, touching f2.
    repo.git("checkout", "-q", "-b", "side");
    repo.commit(`Agent edit\n\n${CLAUDE}`, { "src/f2.ts": lines("g", 4) }, "2026-01-04T00:00:00Z");
    repo.git("checkout", "-q", "main");
    repo.gitEnv({ GIT_AUTHOR_DATE: "2026-01-05T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-05T00:00:00Z" }, "merge", "-q", "--no-ff", "-m", "Merge side", "side");

    const messages: string[] = [];
    const warm = await analyze({ cwd: repo.dir, env, onProgress: (m) => messages.push(m) });
    assert.ok(messages.includes(`reused blame for 4 of 6 files from ${repo.git("rev-list", "--max-parents=0", "HEAD").slice(0, 7)}`), messages.join("\n"));
    const cold = await analyze({ cwd: repo.dir, env: { NEVERREAD_CACHE: ":memory:" } });
    assert.deepEqual(warm.files, cold.files);
    assert.deepEqual(warm.totals, cold.totals);
  });
});

describe("CODEOWNERS strict mode", () => {
  it("parses CODEOWNERS like GitHub: last match wins, folders, anchors, rules without owners", () => {
    const rules = parseCodeowners("# owners\n*  @lead\n/docs/ @writer # inline comment\nsrc/billing/ @carol @acme/pay\n*.md\napps/*/config.ts dev@example.com\n");
    assert.deepEqual(ownersOf(rules, "src/app.ts"), ["@lead"]);
    assert.deepEqual(ownersOf(rules, "src/billing/refund.ts"), ["@carol", "@acme/pay"]);
    assert.deepEqual(ownersOf(rules, "docs/guide.txt"), ["@writer"]);
    assert.deepEqual(ownersOf(rules, "docs/guide.md"), [], "*.md with no owners comes last and wins");
    assert.deepEqual(ownersOf(rules, "apps/web/config.ts"), ["dev@example.com"]);
    assert.ok(ownedByReader(["@Carol"], ["carol"], {}));
    assert.ok(ownedByReader(["@acme/pay"], ["bob"], { "@acme/pay": ["@bob"] }));
    assert.ok(!ownedByReader(["@acme/pay"], ["bob"], {}));
    assert.ok(!ownedByReader(["dev@example.com"], ["dev"], {}));
  });

  it("counts a read pull request only on files one of its readers owns", async () => {
    const api = await fakeGraphQL();
    try {
      const repo = labeledRepo(api);
      repo.commit("Add owners", { ".github/CODEOWNERS": "*  @lead\nsrc/billing/ @carol\nsrc/feature1.ts @acme/core\n" }, "2026-01-02T00:00:00Z");
      const env = { GITHUB_TOKEN: "test-token", GITHUB_GRAPHQL_URL: api.url, NEVERREAD_CACHE: join(tempDir(), "cache.db") };
      const normal = await analyze({ cwd: repo.dir, env });
      assert.equal(normal.totals.unreadLines, 105, "strict mode is off by default");

      const strict = await analyze({ cwd: repo.dir, env, codeowners: true });
      const file = (p: string) => strict.files.find((f) => f.path === p);
      assert.equal(file("src/billing/refund.ts")?.readLines, 60, "carol owns billing and approved after 10 minutes");
      assert.equal(file("src/feature5.ts")?.unreadLines, 20);
      assert.equal(file("src/feature5.ts")?.reason, "read, but not by a code owner (@lead)");
      assert.equal(file("src/feature1.ts")?.unreadLines, 40, "alice isn't known to be in @acme/core");
      assert.ok(strict.notes.some((n) => n.includes("@acme/core") && n.includes("teams")));
      assert.deepEqual(strict.prs.find((p) => p.number === 1)?.readers, ["alice"]);

      repo.commit("Teams", { ".neverread.yml": "codeowners: true\nteams:\n  \"@acme/core\": [alice]\n" }, "2026-01-03T00:00:00Z");
      const withTeams = await analyze({ cwd: repo.dir, env });
      assert.equal(withTeams.files.find((f) => f.path === "src/feature1.ts")?.readLines, 40, "alice is in @acme/core per .neverread.yml");
    } finally {
      await api.close();
    }
  });
});
