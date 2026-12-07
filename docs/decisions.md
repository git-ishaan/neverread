# Decisions

One line each: decision — reason — date.

- Require Node 22.18+, not the PRD's 20+ — `node:sqlite` needs 22.13+, and Node 20 is end-of-life; same as the other projects — 2026-11-14
- Agent detection from commit metadata only (trailers, agent author accounts, refs/notes/ai), listed in data/agents.json with a "verified" flag — the PRD's non-goal: not an AI-text detector; Claude Code, Cursor and Copilot-agent markers were checked on real public commits, the rest follow the tools' docs — 2026-11-14
- Trailer patterns are anchored to the start of a line — an email address mentioned in prose ("noreply@anthropic.com is their address") must not make a commit agent-written — 2026-11-14
- Review evidence through batched GraphQL (50 commits or 20 pull requests per request), not REST — 1,000 PRs need about 5,000 REST calls (an hour's limit) but about 70 GraphQL requests — 2026-11-14
- Cache in the user cache folder (~/.cache/neverread), not `.neverread/cache.db` as the PRD suggests — a run must not leave untracked files in the repository; only `ack` writes there, on purpose — 2026-11-14
- Cache merged-PR data, commit → PR links and blame-at-commit until --refresh — merged pull requests and history at a commit don't change; makes a cached re-run take under a second (A8) and the trend reuse PRs (A11) — 2026-11-14
- The PR author doesn't count as a reviewer for comments or approvals, but a person's hand-written commits in the PR do count (rule 4) — the PRD says "at least one human"; the author can't review their own PR on GitHub, and their manual edits mean they read that code — 2026-11-14
- A person = GitHub `User` type, not in the review-bot list or the config's bots, login not ending in [bot] — Copilot's reviewer and CodeRabbit appear as Bot or as known logins; both are listed but never counted (A4) — 2026-11-14
- Dwell time measured from the last ready-for-review event, or creation when there is none — Phase 0: PR #2009 and #698 sat as drafts for hours; measuring from creation would credit draft time as reading time — 2026-11-14
- Without a token, results are partial: direct pushes are unread, pull request lines are "unknown" (never counted as read) — the PRD's F11; an unknown review mustn't make the score look better than it is — 2026-11-14
- Unread share is over all analyzed lines; human-written lines count as read by their author — the PRD's "% of current lines that are agent-written and have no meaningful human review" — 2026-11-14
- Risk = unread lines × 3 for sensitive paths × (1 + min(churn, 10) / 10), churn over the 90 days before HEAD's date — the PRD's sensitive-path and churn weighting, made concrete; measuring from HEAD's date keeps results reproducible — 2026-11-14
- An ack covers lines whose commit is reachable from the commit acked at; later agent changes to the file are unread again — "I read this file" can only vouch for the code that existed then — 2026-11-14
- Trend points: the newest first-parent commit at or before each week's end, measured from HEAD's commit date — reproducible, and first-parent history is what was on the branch that week — 2026-11-14
- The card hides the repository name unless --show-repo; the default view never names reviewers — PRD constraints (A7, "never label individual people") — 2026-11-14
- Phase 0 runs in CI on a pinned public repository with the workflow token, and the docs report correctness and timing, not that repository's score — reproducible without a personal token; the PRD's ethics: no unread scores for other organizations' repositories without consent — 2026-11-14
- Phase 3 (F12 slopfix sub-score, F13 GitHub App, GitLab/Bitbucket, org dashboard) not built — the PRD marks it "Later" — 2026-11-14
- The phase0 job is removed from CI and the script no longer prints the score — CI logs are public once the repo is, and they would publish another project's unread score, which the PRD's ethics forbid; the Phase 0 results are recorded in docs/phase0.md — 2026-12-08
- Default dwell threshold stays at the PRD value, 60 s per 100 changed lines with a 2-minute minimum (owner decision): Phase 0 showed it flags 1 of 16 well-reviewed pull requests; configurable in neverread.json — 2026-12-08
- Incremental blame reuses an earlier commit's blame only for files no commit in between touched (log -m plus the endpoint diff), never by comparing content alone — a change and its revert leave equal content but move the blame; a test covers revert and merge cases — 2026-12-08
- Treemap palette: blue for read, one orange hue stepping in lightness for unread share, a hatch for unknown — the old green/orange/red failed simulated deuteranopia (ΔE 2.3); the new one is ΔE ≥ 14 on every pair (dataviz validator), and ordered levels follow the one-hue rule — 2026-12-08
- CODEOWNERS strict mode is per file, on top of the normal read rule; team owners count only through `teams` in .neverread.yml — fetching team membership needs a read:org token the default workflow token doesn't have — 2026-12-08
- `neverread pr` reads the open pull request's reviews fresh, never from the cache, and posts a comment only when there is something to warn about (then edits it to "reviewed"); exit 1 only with --fail — owner picked the pre-merge warning (SF2) and CODEOWNERS mode (SF1) before release — 2026-12-08
