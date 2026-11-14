# neverread usage guide

## 1. Install and requirements

- Node.js 22.18 or newer, and git.
- `npm install -g github:git-ishaan/neverread` (until the first npm release; then `npx neverread`).
- For review evidence: a GitHub remote named `origin` (or `upstream`) and `GITHUB_TOKEN` or `GH_TOKEN` with read access to the repository's pull requests. Any token with read access works, for example `GITHUB_TOKEN=$(gh auth token)`. GitHub's GraphQL API needs a token even for public repositories.

## 2. Quick start

```bash
cd your-repo
GITHUB_TOKEN=… neverread      # the report
neverread queue               # what to read first
neverread ack src/auth/session.ts   # after reading it; then commit .neverread/reads.json
```

Without a token neverread still runs, offline: direct pushes and agent trailers only, labeled **partial**.

## 3. Commands and flags

| Command | What it does |
|---|---|
| `neverread` | Unread share, agent-written share, the highest-risk unread files with reasons |
| `neverread queue` | The 10 riskiest unread files with estimated reading time |
| `neverread ack <file…>` | Records that you read these files as of HEAD, in `.neverread/reads.json`, with your git name and email. Commit the file so it counts for everyone |
| `neverread trend` | Unread share at the end of each of the last 12 weeks (`--weeks n`, up to 104) |

| Flag | Effect |
|---|---|
| `--details` | Up to 50 risky files, every pull request with its verdict and the rule that decided it, and direct pushes with agent-written lines |
| `--json` | Machine-readable report, matching [schema/report.schema.json](../schema/report.schema.json) (`trend --json` gives the weekly points) |
| `--html` | Writes `neverread-report.html`: a treemap of folders and files colored by unread share, and a sortable table with the same data. One file, no network requests |
| `--card` | Writes `neverread-card.svg`: "41% of this repo has never been read by a human". The repository name appears only with `--show-repo` |
| `--badge` | Writes `neverread-badge.json`, a shields.io endpoint badge for **read coverage** (100% minus unread) |
| `--out-dir <dir>` | Where those files go (default: current folder) |
| `--offline` | Don't contact GitHub |
| `--refresh` | Ignore cached GitHub answers for this repository |
| `--plain` / `--no-color` | No color or block characters / no color (`NO_COLOR` works too) |
| `-h`, `--help` / `-v`, `--version` | |

Exit codes: `0` done, `2` usage or runtime error.

### Reading the report

- **Never read by a human:** agent-written lines with no meaningful review and no ack, as a share of all analyzed lines. With **Partial**, it's a lower bound: lines from pull requests whose reviews weren't checked are counted as "unknown", not as read.
- **Agent-written + read:** agent-written lines from pull requests that passed the read rule, plus acked lines.
- **Highest-risk unread code:** unread lines × 3 for sensitive paths × (1 + recent churn), where churn is the number of commits touching the file in the 90 days before HEAD (capped at 10). The reason shown is the most serious one in the file: direct push, then merged without review, then bot-only review, then a too-fast approval.
- **An ack** covers the lines that existed when it was recorded. Lines an agent changes after the ack are unread again until someone acks the file again.

### The read rule

A pull request is **read** when a person who isn't its author did at least one of:

1. left a review comment on the changed files;
2. requested changes;
3. approved at least `max(approvalMinSeconds, approvalSecondsPer100Lines × changed lines / 100)` seconds after the pull request was ready for review (defaults: 120 and 60);
4. or a person added a commit to it that no agent wrote.

A person is a GitHub `User` account that isn't in the built-in review-bot list ([data/agents.json](../data/agents.json)), your `bots` list, or named `…[bot]`. Commits pushed straight to the default branch have no pull request and are always unread.

## 4. Supported inputs and formats

- **Agent detection** from commit metadata: trailers and agent author accounts listed in [data/agents.json](../data/agents.json), and git-ai notes in `refs/notes/ai`. Entries marked `verified` were checked against real public commits; the others follow each tool's documentation.
- **Pull requests:** GitHub's commit-to-PR association covers squash, merge and rebase merges. Offline, `(#12)` subjects and merge commits name the pull request, but its reviews are unknown.
- **Ignored by default:** lockfiles, `*.min.js`, source maps, snapshots, generated files, `node_modules/`, `vendor/`, `third_party/`, `dist/`, `build/`, binaries and files over 1 MB. Add patterns to `.neverreadignore` (one gitignore-style glob per line) or `ignore` in `.neverread.yml`.

### `.neverread.yml`

| Key | Default | |
|---|---|---|
| `read.approvalMinSeconds` | 120 | Minimum approval dwell time |
| `read.approvalSecondsPer100Lines` | 60 | Dwell time per 100 changed lines |
| `bots` | `[]` | More review-bot logins |
| `sensitive` | `[]` | More sensitive paths (globs) |
| `ignore` | `[]` | More ignored paths (globs) |
| `readingSpeed` | 200 | Lines read per 10 minutes, for the queue |

Unknown keys and wrong types are errors, so a typo can't silently change nothing.

## 5. CI and automation

Run it on a schedule and keep the outputs:

```yaml
# .github/workflows/neverread.yml
on:
  schedule: [{ cron: "0 6 * * 1" }]
permissions:
  contents: read
  pull-requests: read
jobs:
  neverread:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npx github:git-ishaan/neverread --html --badge --plain
        env:
          GITHUB_TOKEN: ${{ github.token }}
      - uses: actions/upload-artifact@v4
        with:
          name: neverread
          path: neverread-*
```

`fetch-depth: 0` is required: blame needs the full history.

## 6. Troubleshooting

| Message | Fix |
|---|---|
| `Partial: review evidence wasn't checked (no GITHUB_TOKEN (or GH_TOKEN) set).` | Set a token with read access to the repository |
| `Partial: … (no GitHub remote (origin)).` | Add the GitHub remote; other hosts are offline-only for now |
| `GitHub stopped answering (GitHub API rate limit reached …)` | Run again later; everything already fetched is cached |
| `Not a committed file at HEAD: …` | `ack` records reads of committed code; commit first, or check the path |
| `git user.name isn't set` | `git config user.name "Your Name"`: an ack records who read the file |
| `Unknown key "…" in .neverread.yml.` | Fix the key; the message lists the supported ones |
| Everything is "Agent-written 0%" | No commit has a known agent trailer or account. If your agent leaves a different marker, add it to data/agents.json and open a pull request |

## 7. FAQ

**Is this about catching people?** No. The default view shows files and reasons, never reviewer names. It's a reading list.

**Does it detect AI-written code from the code itself?** No. Only commit metadata: trailers, agent accounts and git-ai notes. Code an agent wrote without leaving a marker counts as human-written.

**Why does an approval sometimes not count?** An approval that came too soon after the pull request was ready (60 s per 100 changed lines, at least 2 minutes) is treated as a rubber stamp. Change the thresholds in `.neverread.yml` if your team reviews differently.

**Why is the cache outside my repository?** So running neverread never leaves files in your working tree. Only `ack` writes into the repository, on purpose.
