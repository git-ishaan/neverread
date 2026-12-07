/** Whether a pull request had meaningful human review. "unknown": the code host wasn't consulted. */
export type ReadStatus = "read" | "unread" | "unknown";

export interface Agent {
  name: string;
  /** high: a known trailer or agent account; medium: a weaker marker such as an "aider:" subject. */
  confidence: "high" | "medium";
  /** The marker that matched, e.g. "Co-Authored-By: Claude … <noreply@anthropic.com>". */
  signal: string;
}

export interface CommitInfo {
  sha: string;
  /** Committer date, ISO 8601. */
  date: string;
  subject: string;
  agent: Agent | null;
  pr: number | null;
  /** host: GitHub's commit → PR lookup; message: "(#12)" or a merge commit; none: no pull request (a direct push). */
  prSource: "host" | "message" | "none";
}

/** Review evidence for one merged pull request, and the rule that decided read or unread. */
export interface PullEvidence {
  number: number;
  title: string;
  url: string;
  status: ReadStatus;
  /** Why: "review comments by a person", "approved after 14s (needs 120s)", "approved by a bot only", … */
  rule: string;
  changedLines: number;
  humanReviews: number;
  /** Review bots that reviewed it: listed, never counted as people (A4). */
  botReviewers: string[];
  /** People whose review made it read (logins): commenters, change requesters, approvers after the dwell, hand commits. */
  readers: string[];
  /** Seconds from ready-for-review to the first human approval, if any. */
  approvalAfterSeconds: number | null;
  mergedAt: string | null;
}

export interface FileScore {
  path: string;
  lines: number;
  agentLines: number;
  /** Agent-written lines with no meaningful human review and no ack. */
  unreadLines: number;
  /** Agent-written lines whose review status couldn't be checked (offline). */
  unknownLines: number;
  /** Agent-written lines that were reviewed, or acked. */
  readLines: number;
  ackedLines: number;
  /** Matched sensitive-path pattern (auth, payments, migrations, …), or null. */
  sensitive: string | null;
  /** Commits touching the file in the 90 days before HEAD. */
  churn: number;
  risk: number;
  /** The most serious reason its unread lines are unread, e.g. "direct push to main". */
  reason: string | null;
  prs: number[];
}

export interface QueueItem {
  path: string;
  unreadLines: number;
  minutes: number;
  reason: string;
  sensitive: string | null;
}

export interface Totals {
  lines: number;
  agentLines: number;
  unreadLines: number;
  unknownLines: number;
  readLines: number;
  ackedLines: number;
}

export interface Report {
  version: string;
  /** owner/name from the GitHub remote, or null. */
  repo: string | null;
  head: string;
  mode: "online" | "offline";
  /** True when review evidence couldn't be checked for every pull request: results are a lower bound. */
  partial: boolean;
  totals: Totals;
  /** Shares of all analyzed lines, 0–1. */
  share: { unread: number; agent: number; agentRead: number; unknown: number };
  files: FileScore[];
  prs: PullEvidence[];
  directPushes: { sha: string; subject: string; agentLines: number }[];
  queue: QueueItem[];
  notes: string[];
  durationMs: number;
}

export interface TrendPoint {
  week: string;
  commit: string;
  lines: number;
  unread: number;
  share: number;
}

export class UserError extends Error {
  override name = "UserError";
}
