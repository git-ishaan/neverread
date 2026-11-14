# Security policy

## Reporting a vulnerability

Please **do not** open a public issue. Use GitHub's private vulnerability reporting: on the repository, go to **Security → Report a vulnerability**. You'll get a reply within a week.

## Scope

neverread reads git history and, with `GITHUB_TOKEN`/`GH_TOKEN`, calls GitHub's GraphQL API read-only for the repository's pull requests and reviews. Answers are cached locally in `~/.cache/neverread`. The only file it writes into a repository is `.neverread/reads.json`, when you run `neverread ack`.

Especially welcome: ways to leak the token or private pull request content beyond the local cache, to make the HTML report load anything from the network, or to make a run write elsewhere in the repository.

## Supported versions

Security fixes are released for the latest minor version.
