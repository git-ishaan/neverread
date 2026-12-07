# Phase 0 spike: blame → commit → pull request → reviews on a real repository

Exit criterion from the PRD: correct on 20 hand-checked lines. Run on 2026-11-14 by a one-off CI job (since removed; rerun locally with `scripts/phase0.mjs`), on a public repository pinned to one commit, with the workflow's read-only token. Per the PRD's ethics, this report covers correctness and speed, not that repository's unread score.

**The repository:** 46,804 analyzed lines, 857 commits (307 with a Claude Code trailer), 137 merged pull requests behind agent-written lines, squash merges.

**Speed:** first run 24 s on a GitHub-hosted runner (PRD target: under 3 minutes for 50,000 lines); re-run on the same HEAD 82 ms (A8: under 20 s). A full offline run of the 12-week trend took 5.8 s on an M4 Pro.

**The 20 lines:** the script samples 20 agent-written lines spread evenly over the files that have them and prints each line's commit, pull request and verdict. Each was then checked by hand:

| Check | How | Result |
|---|---|---|
| Line → commit | `git blame -w -L n,n` at the pinned commit | 20 of 20 match |
| Commit is agent-written | the commit message has a Claude Code trailer | 20 of 20 |
| Commit → pull request | the squash subject's `(#N)` matches GitHub's association | 20 of 20 |
| Verdict and rule | GitHub's REST API: author, size, ready-for-review event, every review with reviewer type and time, inline review commenters | 16 of 16 distinct pull requests correct |

Cases the hand check confirmed:

- Inline comments by a person who isn't the author make a pull request read; comments by the author or by claude[bot] don't.
- Dwell time is measured from the ready-for-review event, not creation: two pull requests sat as drafts for hours.
- The one unread pull request in the sample was approved 26 seconds after it was ready, for 317 changed lines (needs 3 minutes).
- A 150-line pull request approved after 139 seconds is read (needs 120 s): the boundary is applied correctly.
- Copilot's review bot is listed but not counted.

**Assumptions from the PRD:**

- *The commits-to-pulls association works for squash, merge and rebase merges:* confirmed for squash on real data; merge and rebase are covered by the GraphQL association and by tests with a fake API.
- *Trailer conventions of current agent versions:* Claude Code (`Co-Authored-By: Claude <model> <noreply@anthropic.com>`, both capitalizations), Cursor (`Co-authored-by: Cursor <cursoragent@cursor.com>`) and the Copilot coding agent (`copilot-swe-agent[bot]`) were confirmed on real public commits. The others in data/agents.json follow each tool's documentation and are marked unverified.

**Open question for the owner:** the default dwell threshold (60 s per 100 lines, 2 minutes minimum) flagged one too-fast approval out of 16 in this well-reviewed repository, which looks reasonable. It's configurable either way.
