#!/bin/sh
set -eu
base="${1:?usage: scripts/agent-setup.sh <base-ref>, e.g. origin/phase-1}"
if [ "$(git rev-parse --path-format=absolute --git-dir)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ] || [ -n "$(git status --porcelain)" ]; then
  echo 'agent-setup.sh resets to the base: run it first, in a clean agent worktree, never in the main checkout' >&2
  exit 1
fi

git -c credential.helper= -c credential.helper='!gh auth git-credential' fetch -q origin
git reset -q --hard "$base"
# Worktrees share one .git/config, and parallel writes to it fail on its lock.
[ "$(git config user.name)" = 'Owen Yan' ] || git config user.name 'Owen Yan'
[ "$(git config user.email)" = '100368790+owenbonc@users.noreply.github.com' ] || git config user.email '100368790+owenbonc@users.noreply.github.com'
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ceteris/engine-bridge fetch-pyodide
(cd engine && uv sync --frozen)
