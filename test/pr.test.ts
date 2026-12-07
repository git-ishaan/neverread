import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { PR_MARKER } from "../src/pr.js";
import { CLAUDE, cleanup, fakeGraphQL, lines, Repo, run, tempDir } from "./helpers.js";

after(cleanup);

/** main: a human-written app and auth file. feature: an agent edits auth (sensitive) and util (not sensitive). */
function prRepo(): Repo {
  const repo = new Repo();
  repo.commit("Initial", { "src/app.ts": lines("a", 20), "src/auth/session.ts": lines("s", 10), "src/util.ts": lines("u", 5) }, "2026-01-01T00:00:00Z");
  repo.git("checkout", "-q", "-b", "feature");
  repo.commit(`Speed up sessions\n\n${CLAUDE}`, { "src/auth/session.ts": lines("s", 10) + lines("fast", 12), "src/util.ts": lines("u", 5) + lines("v", 3) }, "2026-01-02T00:00:00Z");
  return repo;
}

describe("neverread pr (pre-merge warning)", () => {
  it("warns about unread agent lines on sensitive paths, comments once, and clears when a person reviews", async () => {
    const api = await fakeGraphQL();
    try {
      const repo = prRepo();
      const env = { GITHUB_TOKEN: "t", GITHUB_GRAPHQL_URL: api.url, GITHUB_API_URL: api.restUrl, NEVERREAD_CACHE: join(tempDir(), "c.db") };
      api.pulls.set(7, { number: 7, additions: 15, readyAt: "2026-01-02T10:00:00Z", reviews: [{ login: "bob", state: "APPROVED", submittedAt: "2026-01-02T10:00:20Z" }] });

      const first = await run(["pr", "--pr", "7", "--base", "main", "--comment", "--fail"], repo.dir, env);
      assert.equal(first.code, 1, first.stdout + first.stderr);
      assert.match(first.stdout, /UNREAD {2}src\/auth\/session\.ts {2}\(auth, 12 lines\)/);
      assert.doesNotMatch(first.stdout, /util\.ts/, "util.ts isn't a sensitive path");
      const posted = api.comments.get(7) ?? [];
      assert.equal(posted.length, 1);
      assert.ok(posted[0]?.body.startsWith(PR_MARKER));
      assert.match(posted[0]?.body ?? "", /adds \*\*12 agent-written lines\*\* to sensitive paths, and no person has read it yet: approved after 20s \(needs 2m for 15 lines\)/);
      assert.match(posted[0]?.body ?? "", /\| `src\/auth\/session\.ts` \| auth \| 12 \|/);

      const again = await run(["pr", "--pr", "7", "--base", "main", "--comment"], repo.dir, env);
      assert.equal(again.code, 0, "without --fail it never fails");
      assert.match(again.stdout, /Comment unchanged on #7/);
      assert.equal(api.comments.get(7)?.length, 1, "a re-run edits, never adds");

      api.pulls.set(7, { number: 7, additions: 15, readyAt: "2026-01-02T10:00:00Z", reviews: [{ login: "carol", state: "APPROVED", submittedAt: "2026-01-02T10:05:00Z" }] });
      const cleared = await run(["pr", "--pr", "7", "--base", "main", "--comment", "--fail"], repo.dir, env);
      assert.equal(cleared.code, 0, cleared.stdout + cleared.stderr);
      assert.match(cleared.stdout, /^  read +src\/auth\/session\.ts/m);
      assert.equal(api.comments.get(7)?.length, 1);
      assert.match(api.comments.get(7)?.[0]?.body ?? "", /### neverread: reviewed/);
    } finally {
      await api.close();
    }
  });

  it("says an open pull request has no review yet, not that it merged without one", async () => {
    const api = await fakeGraphQL();
    try {
      const repo = prRepo();
      api.pulls.set(10, { number: 10, additions: 15, mergedAt: null });
      const env = { GITHUB_TOKEN: "t", GITHUB_GRAPHQL_URL: api.url, GITHUB_API_URL: api.restUrl, NEVERREAD_CACHE: ":memory:" };
      const r = await run(["pr", "--pr", "10", "--base", "main", "--json"], repo.dir, env);
      const out = JSON.parse(r.stdout) as { rule: string; markdown: string };
      assert.equal(out.rule, "no review yet");
      assert.match(out.markdown, /no person has read it yet: no review yet/);
      assert.doesNotMatch(out.markdown, /merged/);
    } finally {
      await api.close();
    }
  });

  it("posts nothing when there's nothing to warn about", async () => {
    const api = await fakeGraphQL();
    try {
      const repo = new Repo();
      repo.commit("Initial", { "src/util.ts": lines("u", 5) }, "2026-01-01T00:00:00Z");
      repo.git("checkout", "-q", "-b", "feature");
      repo.commit(`Tidy\n\n${CLAUDE}`, { "src/util.ts": lines("w", 9) }, "2026-01-02T00:00:00Z");
      const env = { GITHUB_TOKEN: "t", GITHUB_GRAPHQL_URL: api.url, GITHUB_API_URL: api.restUrl, NEVERREAD_CACHE: ":memory:" };
      const r = await run(["pr", "--pr", "8", "--base", "main", "--comment", "--fail"], repo.dir, env);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /no agent-written lines on sensitive paths/);
      assert.equal(api.comments.get(8), undefined);
    } finally {
      await api.close();
    }
  });

  it("reads the pull request from the GitHub Actions event, and applies CODEOWNERS strict mode", async () => {
    const api = await fakeGraphQL();
    try {
      const repo = prRepo();
      repo.commit("Owners", { ".github/CODEOWNERS": "src/auth/ @sec\n" }, "2026-01-03T00:00:00Z");
      const event = join(tempDir(), "event.json");
      writeFileSync(event, JSON.stringify({ pull_request: { number: 9, base: { sha: repo.git("rev-parse", "main") }, head: { sha: repo.git("rev-parse", "HEAD") } } }));
      api.pulls.set(9, { number: 9, additions: 15, readyAt: "2026-01-02T10:00:00Z", reviews: [{ login: "carol", state: "APPROVED", submittedAt: "2026-01-02T10:05:00Z" }] });
      const env = { GITHUB_TOKEN: "t", GITHUB_GRAPHQL_URL: api.url, GITHUB_API_URL: api.restUrl, GITHUB_EVENT_PATH: event, NEVERREAD_CACHE: ":memory:" };

      const normal = await run(["pr", "--fail"], repo.dir, env);
      assert.equal(normal.code, 0, "carol's slow approval reads it");
      const strict = await run(["pr", "--codeowners", "--fail", "--json"], repo.dir, env);
      assert.equal(strict.code, 1);
      const r = JSON.parse(strict.stdout) as { number: number; files: { path: string; owners: string[]; read: boolean }[]; markdown: string };
      assert.equal(r.number, 9);
      assert.deepEqual(r.files, [{ path: "src/auth/session.ts", sensitive: "auth", agentLines: 12, owners: ["@sec"], read: false }]);
      assert.match(r.markdown, /it was read, but not by a code owner/);
    } finally {
      await api.close();
    }
  });

  it("explains a missing base and a comment without a token", async () => {
    const repo = prRepo();
    const noBase = await run(["pr", "--base", "nope"], repo.dir, { NEVERREAD_CACHE: ":memory:" });
    assert.equal(noBase.code, 2);
    assert.match(noBase.stderr, /Can't find the base "nope" locally/);
    const noToken = await run(["pr", "--base", "main", "--comment"], repo.dir, { NEVERREAD_CACHE: ":memory:" });
    assert.equal(noToken.code, 2);
    assert.match(noToken.stderr, /--comment needs GITHUB_TOKEN/);
    const offline = await run(["pr", "--base", "main"], repo.dir, { NEVERREAD_CACHE: ":memory:" });
    assert.equal(offline.code, 0);
    assert.match(offline.stdout, /Review: not checked/);
  });
});
