#!/usr/bin/env python3
"""usage: scripts/test-queue.py [--unit] command [argument ...]

Queue unit tests separately from end-to-end tests. Parallel runs of the same suite time each other out.
-h or --help prints this. So does any other option, or no command, with exit code 2.

The lock is a kernel flock on one file. The command inherits the locked descriptor, so the lock lasts exactly as long as
this queue or anything it started is alive, and the kernel drops it on any death, SIGKILL included.
"""

import fcntl
import os
import signal
import subprocess
import sys
import tempfile

unit = sys.argv[1:2] == ["--unit"]
if unit:
    del sys.argv[1]
if not sys.argv[1:] or sys.argv[1].startswith("-"):
    asked = sys.argv[1:2] in (["-h"], ["--help"])
    print(__doc__, file=sys.stdout if asked else sys.stderr)
    sys.exit(0 if asked else 2)

suite = "test" if unit else "e2e"
lock = os.environ.get("VERIFY_LOCK" if unit else "CETERIS_E2E_LOCK") or os.path.join(tempfile.gettempdir(), f"ceteris-{suite}.lock")
fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print(f"{suite}: waiting for {lock}", flush=True)
    fcntl.flock(fd, fcntl.LOCK_EX)

child = None
early = []


def forward(received, _frame):
    if child is None:
        early.append(received)
    else:
        child.send_signal(received)


for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
    # The command inherits an ignored signal, as under nohup, but not a handled one, so handling it here would undo that.
    if signal.getsignal(sig) != signal.SIG_IGN:
        signal.signal(sig, forward)
child = subprocess.Popen(sys.argv[1:], pass_fds=(fd,))
# Ctrl-C already reaches the command through the terminal's process group; a second one would make Playwright force-quit.
signal.signal(signal.SIGINT, signal.SIG_IGN)
for sig in early:
    child.send_signal(sig)
status = child.wait()
sys.exit(128 - status if status < 0 else status)
