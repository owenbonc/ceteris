#!/bin/sh
set -u
cd "$(git rev-parse --show-toplevel)"
log="$(mktemp)"
failed=0

step() {
  name="$1"
  shift
  if "$@" >"$log" 2>&1; then
    printf '%-10s ok\n' "$name"
  else
    printf '%-10s FAIL\n' "$name"
    # CI has no terminal to scroll, and a second failure's summary pushes the first one's error out of a short tail.
    tail -n "$([ -n "${CI:-}" ] && echo 400 || echo 25)" "$log" | sed 's/^/    /'
    failed=1
  fi
}

history_paths() {
  grep -E -e '^diff --git ' "$@" "$history" | awk '/^diff --git /{sub(/.* b\//, ""); path = $0; next} {print path}' | sort -u
}

meta_commits() {
  awk '/^@@commit /{c = $2; next} {print c "\t" $0}' "$meta" | grep -E "$@" | cut -f1 | sort -u
}

# Scans every pushed change and the branch being pushed, because a key or a CV line deleted later still leaks once pushed.
# Prints paths and commits only, never the match itself.
scan_secrets() {
  # Other agents' local branches and the shared stash stay out: their fixtures must not block this push.
  refs='HEAD --remotes --tags'
  history="$(mktemp)"
  meta="$(mktemp)"
  git log $refs -p --diff-merges=first-parent --no-color --no-ext-diff --format= >"$history"
  git log $refs --format='@@commit %h%n%an <%ae>%n%cn <%ce>%n%B' >"$meta"
  keys='(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{40,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{80,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
  hits="$(history_paths -e "$keys")$(meta_commits -e "$keys")"
  envs="$(git log $refs --name-only --format= | grep -E '(^|/)\.env(\..+)?$' | grep -vE '\.(example|sample|template)$' | sort -u)"
  # The owner's own identifiers (email, phone, address): one extended regex per line, kept outside every repo.
  personal="${PERSONAL_PATTERNS:-$HOME/.config/personal-patterns}"
  mine=''
  if [ -f "$personal" ]; then
    patterns="$(mktemp)"
    grep -vE '^[[:space:]]*(#|$)' "$personal" >"$patterns" || true
    if [ -s "$patterns" ]; then
      mine="$(history_paths -i -f "$patterns")$(meta_commits -i -f "$patterns")"
    fi
    rm -f "$patterns"
  fi
  rm -f "$history" "$meta"
  [ -z "$hits$envs$mine" ] && return 0
  [ -n "$hits" ] && printf 'key-shaped strings in history (paths or commits):\n%s\n' "$hits"
  [ -n "$envs" ] && printf 'env files in history:\n%s\n' "$envs"
  [ -n "$mine" ] && printf 'personal data in history (paths or commits):\n%s\n' "$mine"
  return 1
}

engine_checks() (
  cd engine && uv run --frozen pytest -q && uv run --frozen ruff check && uv run --frozen ruff format --check
)

if [ "${1:-}" = secrets ]; then
  step secrets scan_secrets
else
  step typecheck pnpm typecheck
  step lint pnpm lint
  step engine engine_checks
  # The build fetches Pyodide, which the bridge's tests load.
  step build pnpm build
  # Parallel agents share the machine, so uncapped test workers time each other out.
  export VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-$(( ($(getconf _NPROCESSORS_ONLN) + 1) / 2 ))}"
  step test pnpm test
  step e2e pnpm --filter @ceteris/desktop e2e
  step secrets scan_secrets
fi
rm -f "$log"

if [ "$failed" -eq 0 ]; then
  echo READY
else
  echo 'NOT READY'
  exit 1
fi
