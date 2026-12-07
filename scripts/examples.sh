#!/usr/bin/env bash
# Runs the commands documented in README.md and docs/guide.md on a throwaway repository (offline).
# CI runs this so documented behavior can't silently break.
set -euo pipefail
cd "$(dirname "$0")/.."
bin="$PWD/dist/src/bin.js"
neverread() { node "$bin" "$@"; }
expect_exit() {
  local want=$1
  shift
  set +e
  "$@" > /dev/null 2>&1
  local got=$?
  set -e
  if [ "$got" -ne "$want" ]; then
    echo "expected exit $want, got $got: $*" >&2
    exit 1
  fi
}
repo="$(mktemp -d)"
trap 'rm -rf "$repo"' EXIT
export NEVERREAD_CACHE="$repo/.cache.db"

neverread --help > /dev/null
neverread --version

cd "$repo"
git init -q -b main
git config user.email ci@example.com
git config user.name ci
mkdir -p src/auth
printf 'export const a = 1;\n' > src/a.ts
git add -A && git commit -qm "Initial"
printf 'export function login(user, password) {\n  return Boolean(user && password);\n}\n' > src/auth/session.ts
git add -A && git commit -qm "Add login" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"

neverread
neverread --details --plain
neverread --json | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); if (r.totals.unreadLines !== 3 || !r.partial) process.exit(1)'
neverread queue
neverread --html --card --badge --out-dir "$repo"
test -s neverread-report.html && test -s neverread-card.svg && test -s neverread-badge.json
neverread trend --plain
neverread ack src/auth/session.ts
neverread --json | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); if (r.totals.unreadLines !== 0) process.exit(1)'
printf '* @lead\n' > CODEOWNERS
git add -A && git commit -qm "Add owners"
neverread --codeowners --json > /dev/null
git checkout -q -b feature
printf 'export function logout() {\n  return true;\n}\n' >> src/auth/session.ts
git add -A && git commit -qm "Add logout" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
neverread pr --base main | grep -q "UNREAD  src/auth/session.ts"
expect_exit 1 neverread pr --base main --fail
git checkout -q main
expect_exit 2 neverread ack nope.ts
expect_exit 2 neverread dance
echo "examples: ok"
