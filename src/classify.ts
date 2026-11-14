import { createRequire } from "node:module";
import type { Agent } from "./model.js";

interface AgentData {
  trailers: { agent: string; pattern: string }[];
  authors: { agent: string; pattern: string }[];
  reviewBots: string[];
}

const data = createRequire(import.meta.url)("../../data/agents.json") as AgentData;
const TRAILERS = data.trailers.map((t) => ({ agent: t.agent, re: new RegExp(t.pattern, "im") }));
const AUTHORS = data.authors.map((a) => ({ agent: a.agent, re: new RegExp(a.pattern, "i") }));
export const REVIEW_BOTS = new Set(data.reviewBots.map((b) => b.toLowerCase()));

/**
 * Whether a commit was written by a coding agent, from its metadata only (never from the code's text):
 * an agent trailer in the message, an agent account as author, or a git-ai attribution note.
 */
export function classify(commit: { message: string; authorName: string; authorEmail: string; note?: string }): Agent | null {
  for (const a of AUTHORS) {
    if (a.re.test(commit.authorName) || a.re.test(commit.authorEmail)) return { name: a.agent, confidence: "high", signal: `author ${commit.authorName}` };
  }
  for (const t of TRAILERS) {
    const m = t.re.exec(commit.message);
    if (m) return { name: t.agent, confidence: m[0].startsWith("aider:") ? "medium" : "high", signal: m[0].trim().slice(0, 120) };
  }
  // git-ai (https://github.com/acunniffe/git-ai) records attribution in refs/notes/ai.
  if (commit.note && /\b(?:agent|ai|model|tool)\b/i.test(commit.note)) return { name: "git-ai note", confidence: "high", signal: "refs/notes/ai" };
  return null;
}

/** A pull request participant who counts as a person: a GitHub User that isn't a known review bot. */
export function isHuman(login: string | undefined, type: string | undefined, extraBots: string[]): boolean {
  if (!login || type !== "User") return false;
  const l = login.toLowerCase();
  return !REVIEW_BOTS.has(l) && !extraBots.some((b) => b.toLowerCase() === l) && !l.endsWith("[bot]");
}
