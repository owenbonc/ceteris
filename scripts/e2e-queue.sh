#!/bin/sh
# Runs its command once no other end-to-end suite on this machine holds the lock: parallel suites time each other out.
set -u
tmp="${TMPDIR:-/tmp}"
lock="${CETERIS_E2E_LOCK:-${tmp%/}/ceteris-e2e.lock}"
held=''
release() {
  [ -n "$held" ] && rm -rf "$lock"
}
trap release EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

waited=''
until mkdir "$lock" 2>/dev/null; do
  holder="$(cat "$lock/pid" 2>/dev/null)"
  # An empty pid is a holder between its mkdir and its write; a pid that is gone left the lock behind.
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
    # shortcut: two waiters finding the same stale lock at once can both take it; a lock per kernel (flock) if that bites.
    rm -rf "$lock"
    continue
  fi
  if [ -z "$waited" ]; then
    echo "e2e: waiting for the suite already running on this machine (pid ${holder:-starting}) to finish"
    waited=1
  fi
  sleep 2
done
held=1
echo $$ >"$lock/pid"
"$@"
