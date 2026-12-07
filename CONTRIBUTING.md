# Contributing to neverread

Thanks for helping. Small, focused pull requests are easiest to review.

## Agent identities

[data/agents.json](data/agents.json) lists the trailers and accounts that mark a commit as agent-written. To add one, include a link to a public commit that shows it, and set `"verified": true` only with that link.

## Setup

Requires Node.js 22.18 or newer and git.

```bash
git clone https://github.com/git-ishaan/neverread.git
cd neverread
npm install                 # installs and builds
npm test                    # builds, then runs the suite (a fake GitHub GraphQL server, no network)
bash scripts/examples.sh    # runs every documented command offline
GITHUB_TOKEN=… node scripts/phase0.mjs   # the real-repository check (local only, prints no score)
```

## Project layout

```
data/agents.json   agent trailers and accounts, review bots
src/classify.ts    agent-written commits; who counts as a person
src/config.ts      .neverread.yml, .neverreadignore, glob matching
src/git.ts         blame, commit metadata, local PR detection, churn, reachability
src/github.ts      batched GraphQL for commit → PR and PR review evidence
src/cache.ts       the local SQLite cache
src/review.ts      the read rule
src/reads.ts       neverread ack's .neverread/reads.json
src/analyze.ts     lines → files → report; trend
src/report.ts      terminal, queue, trend, HTML treemap, card, badge
src/cli.ts         commands and flags
```

## Rules

- Read-only against git and GitHub; the only write is `ack` to `.neverread/reads.json`.
- Never rank or name individual people in default output.
- New dependencies need a reason in the pull request description.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages (`feat: detect Windsurf trailers`).
