#!/bin/sh
set -u
cd "$(git rev-parse --show-toplevel)"
# Every temp file goes in here: the secrets part's hold a copy of the personal patterns, which must not outlive the run.
tmp="$(mktemp -d)" || exit 1
log="$tmp/log"
failed=0
# A second Ctrl-C would kill the rm.
trap 'trap "" HUP INT QUIT PIPE TERM; rm -rf "$tmp"' EXIT
# Without these, a signal skips the EXIT trap, and a part that handles Ctrl-C itself only fails and the next one starts.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 141' PIPE
trap 'exit 143' TERM

step() {
  name="$1"
  shift
  "$@" >"$log" 2>&1
  report "$?" "$name"
}

report() {
  name="$2"
  if [ "$1" -eq 0 ]; then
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
  history="$tmp/history"
  meta="$tmp/meta"
  git log $refs -p --diff-merges=first-parent --no-color --no-ext-diff --format= >"$history"
  git log $refs --format='@@commit %h%n%an <%ae>%n%cn <%ce>%n%B' >"$meta"
  keys='(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{40,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{80,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
  hits="$(history_paths -e "$keys")$(meta_commits -e "$keys")"
  envs="$(git log $refs --name-only --format= | grep -E '(^|/)\.env(\..+)?$' | grep -vE '\.(example|sample|template)$' | sort -u)"
  # The owner's own identifiers (email, phone, address): one extended regex per line, kept outside every repo.
  personal="${PERSONAL_PATTERNS:-$HOME/.config/personal-patterns}"
  mine=''
  if [ -f "$personal" ]; then
    patterns="$tmp/patterns"
    grep -vE '^[[:space:]]*(#|$)' "$personal" >"$patterns" || true
    if [ -s "$patterns" ]; then
      mine="$(history_paths -i -f "$patterns")$(meta_commits -i -f "$patterns")"
    fi
  fi
  [ -z "$hits$envs$mine" ] && return 0
  [ -n "$hits" ] && printf 'key-shaped strings in history (paths or commits):\n%s\n' "$hits"
  [ -n "$envs" ] && printf 'env files in history:\n%s\n' "$envs"
  [ -n "$mine" ] && printf 'personal data in history (paths or commits):\n%s\n' "$mine"
  return 1
}

# Six parts run side by side here and as a job each in CI: Stata export, Python export, the rest outside
# tests/regression, the exact-arithmetic tests of test_fit.py, the slowest other regression tests, and the rest.
engine_checks() (
  cd engine && uv sync --frozen || exit 1
  # On Linux, OpenBLAS's threads spin between these tests' tiny solves: twice the CPU for no speed, and the parts starve each other.
  export OPENBLAS_NUM_THREADS=1
  pids=''
  regression=tests/regression
  stata=tests/test_export_stata.py
  export_py=tests/test_export.py
  fit=$regression/test_fit.py
  wald="$regression/test_wald.py $regression/test_units.py $regression/test_influence.py"
  # A script's background command ignores Ctrl-C, so these parts would run on to their end.
  trap 'kill $pids; exit 130' INT
  for part in "$@"; do
    case "$part" in
      engine) set -- --ignore=$regression --ignore=$stata --ignore=$export_py ;;
      engine:stata) set -- $stata ;;
      engine:export) set -- $export_py ;;
      engine:regression) set -- $regression $(printf -- '--ignore=%s ' $fit $wald) ;;
      engine:wald) set -- $wald ;;
      engine:fit) set -- $fit ;;
    esac
    uv run --frozen pytest -q "$@" >"$tmp/$part" 2>&1 &
    pids="$pids $!"
    logs="${logs:-} $tmp/$part"
  done
  failed=0
  for pid in $pids; do wait "$pid" || failed=1; done
  cat $logs
  uv run --frozen ruff check && uv run --frozen ruff format --check && [ "$failed" -eq 0 ]
)

# Parallel agents share the machine, so uncapped test workers time each other out.
export VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-$(( ($(getconf _NPROCESSORS_ONLN) + 1) / 2 ))}"

# In order: the build fetches Pyodide, which the bridge's tests load, and makes the app the end-to-end suite packages.
all='typecheck lint engine engine:stata engine:export engine:regression engine:wald engine:fit build test e2e secrets'
engine=$(printf '%s\n' ${*:-$all} | grep -xE 'engine(:(stata|export|regression|wald|fit))?')
for part in ${*:-$all}; do
  case "$part" in
    typecheck | lint | build) step "$part" pnpm "$part" ;;
    test)
      pnpm exec scripts/test-queue.py --unit sh -c 'exec vitest run >&2' 2>"$log"
      report "$?" test
      ;;
    # Every engine part asked for runs beside the first.
    engine | engine:stata | engine:export | engine:regression | engine:wald | engine:fit)
      [ -n "$engine" ] && step "$part" engine_checks $engine
      engine=''
      ;;
    e2e) step e2e pnpm e2e ;;
    e2e:*) step "$part" env CETERIS_E2E_SHARD="${part#e2e:}" pnpm e2e ;;
    secrets) step secrets scan_secrets ;;
    *)
      echo "verify.sh has no part $part: name any of $all, or e2e:1/5 for a fifth of the end-to-end suite" >&2
      exit 64
      ;;
  esac
done

if [ "$failed" -ne 0 ]; then
  echo 'NOT READY'
  exit 1
elif [ $# -eq 0 ]; then
  echo READY
else
  echo "ok, but only: $*"
fi
