# neverread

**Map the code no human ever reviewed.** neverread finds lines a coding agent wrote that were merged without meaningful human review, and ranks them into a short reading list. The risk isn't that an agent wrote it; it's that nobody read it.

```
$ neverread

neverread: acme/api, 350 lines, 5 pull requests analyzed

  Never read by a human     30%   (105 lines)
  Agent-written             64%   (225 lines)
  Agent-written + read      34%

  Highest-risk unread code
    src/auth/session.ts      25 lines   direct push to main (auth)
    src/feature2.ts          50 lines   approved after 10s (needs 2m for 50 lines)
    src/feature3.ts          30 lines   reviewed by bots only (coderabbitai)

  Read queue: 3 files, about 7m               neverread queue
```

<sub>Real output on the test suite's labeled fixture repository.</sub>

<p align="center">
  <img src="docs/images/card.png" width="49%" alt="Share card: 30% of this repo has never been read by a human, 64% agent-written">
  <img src="docs/images/report.png" width="49%" alt="HTML report: a treemap of files colored by unread share">
</p>
<p align="center"><sub>The share card (<code>--card</code>, repository name hidden by default) and the offline HTML report (<code>--html</code>), from the same fixture.</sub></p>

```bash
npm install -g neverread     # Node 22.18+; or run once with: npx neverread
GITHUB_TOKEN=… neverread
```

## What it shows you

- **Never read by a human:** the share of current lines that an agent wrote and no person meaningfully reviewed. Not "how much AI wrote", but where the unreviewed risk is.
- **Why each file is unread:** "direct push to main", "approved after 10s (needs 2m)", "reviewed by bots only", "merged without review".
- **A ranked read queue** with reading time. Sensitive paths (auth, payments, crypto, migrations, infrastructure, permissions) and recently changed files come first.
- **`neverread ack <file>`** records that you read a file, in a committed file, so the score improves as the team reads.
- **A 12-week trend**, a single-file HTML treemap (colors safe for color-blind readers), and a share card that hides the repository name by default.
- **A pre-merge warning:** `neverread pr` comments on a pull request that adds agent-written code to sensitive paths before a person has read it, updates that one comment once someone has, and with `--fail` works as a required check.
- **CODEOWNERS strict mode** (`--codeowners`): on files with owners, only a review by one of them counts as read.

## What counts as "read"

A pull request counts as read when a person (a GitHub user that isn't a known review bot and isn't the PR's author) did at least one of these:

- left a review comment on the changed files;
- requested changes;
- approved at least 60 seconds per 100 changed lines after it was ready for review (2 minutes minimum);
- added commits to it by hand.

In **CODEOWNERS strict mode** (`--codeowners` or `codeowners: true`), a file that has owners in `CODEOWNERS` is read only when one of those people did the reviewing. Team owners count through the members you list under `teams`, since neverread doesn't fetch team membership.

Reviews by AI review bots (CodeRabbit, Copilot code review, Cursor Bugbot and others) are listed but never count as human. Every threshold and the bot list can be changed in `.neverread.yml`. `--details` shows the rule that decided each pull request.

**Agent-written** means the commit carries a known agent trailer (`Co-Authored-By: Claude … <noreply@anthropic.com>`, "Generated with Claude Code", Cursor, Copilot coding agent, Codex, Devin, Jules, Amp, Aider) or was authored by an agent account. It's read from commit metadata only, never guessed from the code. The list is in [data/agents.json](data/agents.json).

## Privacy

- Runs on your machine. It reads your git history and, with a token, your repository's pull requests and reviews through GitHub's API, read-only. No telemetry.
- The cache stays in `~/.cache/neverread`; nothing is written into your repository except `neverread ack`'s `.neverread/reads.json`.
- The default view never names who approved what: it shows files and reasons. `--details` adds pull request links.
- The HTML report is one file with no network requests. The share card hides the repository name unless you pass `--show-repo`.

## Supported

- **Hosts:** GitHub and GitHub Enterprise (`GITHUB_GRAPHQL_URL`). Without `GITHUB_TOKEN` (or `GH_TOKEN`), or with `--offline`, results are **partial**: only direct pushes count as unread, and pull request lines are "unknown".
- **Merge styles:** squash, merge and rebase, through GitHub's commit-to-PR association; offline, `(#12)` subjects and merge commits.
- **Files:** everything committed at HEAD, except lockfiles, generated and vendored code, build output, minified files, binaries and anything in `.neverreadignore`.

## Configuration

```yaml
# .neverread.yml
read:
  approvalMinSeconds: 120
  approvalSecondsPer100Lines: 60
bots: [our-review-bot]          # also treated as bots, on top of the built-in list
sensitive: ["src/ledger/**"]    # also weighted as sensitive
ignore: ["fixtures/**"]         # also skipped (or use .neverreadignore)
readingSpeed: 200               # lines per 10 minutes, for the read queue
codeowners: true                # CODEOWNERS strict mode
teams:                          # members of team owners in CODEOWNERS
  "@acme/security": [alice, bob]
```

Flags: `--details`, `--json`, `--html`, `--card`, `--show-repo`, `--badge`, `--out-dir`, `--offline`, `--refresh`, `--codeowners`, `--plain`. Commands: `queue`, `ack <file…>`, `trend [--weeks n]`, `pr`. Everything is in the [usage guide](docs/guide.md).

## Pre-merge warning

Add this workflow and neverread comments on pull requests that add agent-written code to sensitive paths (auth, payments, migrations, infrastructure and the rest of the list, plus your `sensitive` globs) until a person has read it. The comment is edited in place, never repeated, and says what would count as a read. `--fail` turns it into a check you can require.

```yaml
# .github/workflows/neverread-pr.yml
on:
  pull_request:
  pull_request_review:
    types: [submitted]
permissions:
  contents: read
  pull-requests: write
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
      - run: npx neverread pr --comment --fail
        env:
          GITHUB_TOKEN: ${{ github.token }}
```


## How it works

1. `git blame` on every analyzed file at HEAD finds the commit behind each line; commit trailers and author accounts say whether an agent wrote it.
2. For agent-written commits, batched GitHub GraphQL queries find the merged pull request and its reviews, review comments, commits and ready-for-review time (about one request per 20 pull requests). Answers are cached.
3. Each pull request gets a verdict from the rule above; lines from direct pushes are unread; acked lines are read. Lines add up to files, files to the report.

On a real 47,000-line repository with 137 pull requests, the first run took 24 seconds on a CI runner and a re-run on the same HEAD took under 0.1 seconds. Every one of 20 hand-checked lines had the right commit, pull request and verdict. Details are in [docs/phase0.md](docs/phase0.md), and design decisions in [docs/decisions.md](docs/decisions.md).

## Compared with alternatives

| Tool | What it does | What neverread adds |
|---|---|---|
| [ghostwrite](https://github.com/PuvaanRaaj/ghostwrite) | AI provenance from git history | Whether a person reviewed it, not only who wrote it |
| [Buildermark](https://www.producthunt.com/posts/buildermark) | Matches agent diffs to commits (desktop app) | Review evidence and a reading list, as a CLI |
| [git-pulse](https://pypi.org/project/gitpulse-ai/) | AI vs human rework and churn | The review dimension |
| [cubic AI coding analytics](https://www.cubic.dev/blog/coding-analytics-launch-week-03-day-5) | Line-level AI attribution (commercial) | Open source and local; unread risk instead of adoption |

From each project's own description; corrections welcome.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Agent identities live in [data/agents.json](data/agents.json): add the exact trailer or account your agent leaves, with a public example commit.

MIT licensed. neverread never ranks people; please don't use it to.
