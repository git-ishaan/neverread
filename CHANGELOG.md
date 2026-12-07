# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/).

## [Unreleased]

### Added

- `neverread`: the share of lines an agent wrote that no person meaningfully reviewed, from commit trailers, agent accounts and GitHub review evidence (batched GraphQL, cached).
- A configurable read rule (review comment, change request, approval after a size-based dwell time, hand-written commits); review bots listed but never counted.
- Risk ranking with sensitive paths and churn; reasons per file; `--details` with the rule for every pull request.
- `neverread queue` with reading time, `neverread ack` with a committed reads file, `neverread trend` for 12 weeks.
- Offline mode, labeled partial; `--json` with schema, a single-file HTML treemap, a share card that hides the repository name, and a read-coverage badge.
- `neverread pr`: a pre-merge warning for pull requests that add agent-written code to sensitive paths before a person has read it, with one self-updating comment (`--comment`) and a required-check mode (`--fail`).
- CODEOWNERS strict mode (`--codeowners`, `codeowners: true`, `teams` for team owners): on files with owners, only an owner's review counts. Pull requests in `--json` list their `readers`.
- Incremental blame: files no commit touched since the last fully blamed commit reuse its blame (a run after 3 commits on a 47,000-line repository: 0.33 s instead of 0.80 s).
- The treemap uses a color-blind-safe palette (blue for read, one orange hue by unread share, a hatch for unknown) and picks label ink per cell.
