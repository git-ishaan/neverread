import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULTS } from "../src/config.js";
import type { RawPull } from "../src/github.js";
import type { Report } from "../src/model.js";
import { badge, card, html, readingTime, renderTrend, TREEMAP } from "../src/report.js";
import { evaluate, requiredDwell } from "../src/review.js";

const report: Report = {
  version: "1.0.0",
  repo: "acme/secret-project",
  head: "a".repeat(40),
  mode: "online",
  partial: false,
  totals: { lines: 1000, agentLines: 630, unreadLines: 410, unknownLines: 0, readLines: 220, ackedLines: 0 },
  share: { unread: 0.41, agent: 0.63, agentRead: 0.22, unknown: 0 },
  files: [
    { path: "src/auth/session.ts", lines: 412, agentLines: 412, unreadLines: 412, unknownLines: 0, readLines: 0, ackedLines: 0, sensitive: "auth", churn: 3, risk: 1600, reason: "direct push to main", prs: [] },
    { path: "src/a<b>.ts", lines: 300, agentLines: 0, unreadLines: 0, unknownLines: 0, readLines: 0, ackedLines: 0, sensitive: null, churn: 0, risk: 0, reason: null, prs: [] },
    { path: "README.md", lines: 288, agentLines: 218, unreadLines: 0, unknownLines: 0, readLines: 218, ackedLines: 0, sensitive: null, churn: 0, risk: 0, reason: null, prs: [4] },
  ],
  prs: [],
  directPushes: [],
  queue: [],
  notes: [],
  durationMs: 10,
};

describe("HTML report (A6)", () => {
  const page = html(report);
  it("is a single file that makes no network requests", () => {
    assert.match(page, /^<!doctype html>/);
    assert.ok(!/<script[^>]+src=|<link[^>]+href=|@import|url\(\s*["']?https?:/i.test(page), "no external scripts, styles or images");
    assert.ok(!/(?:src|href)="https?:/i.test(page), "no remote src or href");
  });
  it("has a treemap with focusable boxes and a sortable table with the same data", () => {
    assert.match(page, /<svg viewBox="0 0 1000 560" role="img"/);
    assert.match(page, /<a href="#f-src-auth-session\.ts" tabindex="0" aria-label="src\/auth\/session\.ts: 412 of 412 lines unread, direct push to main">/);
    assert.match(page, /<tr id="f-src-auth-session\.ts"><td><code>src\/auth\/session\.ts<\/code><\/td><td>412<\/td>/);
    assert.match(page, /<th scope="col"><button type="button" data-k="3">Unread<\/button><\/th>/);
    assert.ok(page.includes("src/a&lt;b&gt;.ts") && !page.includes("src/a<b>.ts"), "file names are escaped");
  });
});

describe("treemap colors", () => {
  it("uses the color-blind-safe palette, a hatch for unknown, and readable label ink", () => {
    const page = html(report);
    for (const c of Object.values(TREEMAP)) assert.ok(page.includes(c), c);
    assert.ok(!/#f85149|#db6d28|#2ea043/.test(page), "the old red/orange/green fills are gone");
    assert.match(page, /<pattern id="unknown"/);
    assert.match(page, /class="cell" fill="#(0d1117|f0f6fc)"/);
  });
});

describe("card and badge (A7)", () => {
  it("hides the repository name unless asked", () => {
    const hidden = card(report, false);
    assert.ok(!hidden.includes("secret-project"));
    assert.match(hidden, />41%</);
    assert.match(hidden, />of this repo has never been</);
    assert.match(card(report, true), />of acme\/secret-project has never been</);
  });
  it("writes a shields.io endpoint badge for read coverage", () => {
    assert.deepEqual(badge(report), { schemaVersion: 1, label: "read coverage", message: "59%", color: "orange" });
    assert.equal(badge({ ...report, share: { ...report.share, unread: 0.05 } }).color, "brightgreen");
  });
});

describe("read rule edge cases", () => {
  const pull = (over: Partial<RawPull>): RawPull => ({ number: 1, title: "t", url: "u", mergedAt: "2026-01-02T00:00:00Z", createdAt: "2026-01-01T10:00:00Z", additions: 400, deletions: 0, author: { login: "dev", type: "User" }, readyAt: null, reviews: [], commenters: [], commits: [], ...over });

  it("scales the dwell time with size: 60s per 100 lines, at least 2 minutes", () => {
    assert.equal(requiredDwell(50, DEFAULTS), 120);
    assert.equal(requiredDwell(400, DEFAULTS), 240);
    assert.equal(evaluate(pull({ reviews: [{ login: "bob", type: "User", state: "APPROVED", submittedAt: "2026-01-01T10:03:00Z" }] }), DEFAULTS).status, "unread");
    assert.equal(evaluate(pull({ reviews: [{ login: "bob", type: "User", state: "APPROVED", submittedAt: "2026-01-01T10:04:00Z" }] }), DEFAULTS).status, "read");
  });

  it("measures from ready-for-review, not from when a draft was opened", () => {
    const p = pull({ createdAt: "2026-01-01T08:00:00Z", readyAt: "2026-01-01T10:00:00Z", reviews: [{ login: "bob", type: "User", state: "APPROVED", submittedAt: "2026-01-01T10:00:30Z" }] });
    assert.equal(evaluate(p, DEFAULTS).approvalAfterSeconds, 30);
  });

  it("doesn't count the author, bots, or configured bots as reviewers", () => {
    assert.equal(evaluate(pull({ commenters: [{ login: "dev", type: "User" }] }), DEFAULTS).status, "unread");
    assert.equal(evaluate(pull({ commenters: [{ login: "renovate[bot]", type: "Bot" }] }), DEFAULTS).status, "unread");
    assert.equal(evaluate(pull({ commenters: [{ login: "our-reviewer", type: "User" }] }), { ...DEFAULTS, bots: ["our-reviewer"] }).status, "unread");
    assert.equal(evaluate(pull({ reviews: [{ login: "alice", type: "User", state: "CHANGES_REQUESTED", submittedAt: "2026-01-01T10:00:05Z" }] }), DEFAULTS).rule, "changes requested by a person");
  });

  it("explains an unreviewed merge", () => {
    assert.equal(evaluate(pull({}), DEFAULTS).rule, "merged without review");
  });
});

describe("text helpers", () => {
  it("formats reading time and the trend", () => {
    assert.deepEqual([readingTime(7), readingTime(60), readingTime(130)], ["7m", "1h 00m", "2h 10m"]);
    assert.match(renderTrend([{ week: "2026-01-01", commit: "b".repeat(40), lines: 10, unread: 5, share: 0.5 }], true, false), /2026-01-01 +50% {2}#{30} {2}bbbbbbb/);
  });
});
