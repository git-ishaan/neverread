import { classify, isHuman } from "./classify.js";
import type { Config } from "./config.js";
import type { RawPull } from "./github.js";
import type { PullEvidence } from "./model.js";

/** The approval dwell a pull request needs: max(min, perHundred × changed lines / 100) seconds. */
export const requiredDwell = (lines: number, cfg: Config) => Math.max(cfg.approvalMinSeconds, Math.round((cfg.approvalSecondsPer100Lines * lines) / 100));

/**
 * The PRD's "meaningful human review": read when a person other than the author did any of
 * 1. left a review comment on the changed files, 2. requested changes, 3. approved after the dwell time,
 * or when 4. a person authored a commit in the PR that no agent wrote (a follow-up by hand).
 * Review bots are listed, never counted as people.
 */
export function evaluate(p: RawPull, cfg: Config): PullEvidence {
  const author = p.author?.login.toLowerCase();
  const person = (login: string, type: string) => isHuman(login, type, cfg.bots) && login.toLowerCase() !== author;
  const changedLines = p.additions + p.deletions;
  const humanReviews = p.reviews.filter((r) => person(r.login, r.type));
  const botReviewers = [...new Set([...p.reviews, ...p.commenters].filter((r) => !isHuman(r.login, r.type, cfg.bots)).map((r) => r.login))].sort();
  const readyAt = Date.parse(p.readyAt ?? p.createdAt);
  const approvals = humanReviews.filter((r) => r.state === "APPROVED" && r.submittedAt).map((r) => (Date.parse(r.submittedAt as string) - readyAt) / 1000).sort((a, b) => a - b);
  const needed = requiredDwell(changedLines, cfg);
  const handWritten = p.commits.find((c) => !classify(c) && !/\[bot\]/i.test(c.authorName) && !(c.login ?? "").endsWith("[bot]"));
  // Everyone whose action alone would make it read: CODEOWNERS strict mode checks whether one of them owns a file.
  const readers = [
    ...p.commenters.filter((c) => person(c.login, c.type)).map((c) => c.login),
    ...humanReviews.filter((r) => r.state === "CHANGES_REQUESTED" || (r.state === "APPROVED" && r.submittedAt && (Date.parse(r.submittedAt) - readyAt) / 1000 >= needed)).map((r) => r.login),
    ...p.commits.filter((c) => c === handWritten && c.login).map((c) => c.login as string),
  ];
  const base = { number: p.number, title: p.title, url: p.url, changedLines, humanReviews: humanReviews.length, botReviewers, readers: [...new Set(readers)].sort(), approvalAfterSeconds: approvals[0] === undefined ? null : Math.round(approvals[0]), mergedAt: p.mergedAt };

  if (p.commenters.some((c) => person(c.login, c.type))) return { ...base, status: "read", rule: "review comments by a person" };
  if (humanReviews.some((r) => r.state === "CHANGES_REQUESTED")) return { ...base, status: "read", rule: "changes requested by a person" };
  const slowEnough = approvals.find((s) => s >= needed);
  if (slowEnough !== undefined) return { ...base, status: "read", rule: `approved by a person after ${duration(slowEnough)} (needs ${duration(needed)})` };
  if (handWritten) return { ...base, status: "read", rule: "a person added commits by hand" };

  // Unread: say which way it came closest, so the reason is useful.
  if (approvals.length > 0) return { ...base, status: "unread", rule: `approved after ${duration(approvals[0] as number)} (needs ${duration(needed)} for ${changedLines} lines)` };
  if (botReviewers.length > 0 && p.reviews.length > 0) return { ...base, status: "unread", rule: `reviewed by bots only (${botReviewers.join(", ")})` };
  if (humanReviews.length > 0) return { ...base, status: "unread", rule: "commented on by a person, without a review comment, change request or approval" };
  return { ...base, status: "unread", rule: "merged without review" };
}

function duration(seconds: number): string {
  if (seconds < 0) return "0s";
  if (seconds < 120) return `${Math.round(seconds)}s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3600)}h`;
}
