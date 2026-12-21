#!/usr/bin/env python3
"""Runs its command once no other end-to-end suite on this machine holds the lock: parallel suites time each other out.

The lock is a kernel flock on one file. The command inherits the locked descriptor, so the lock lasts exactly as long as
this queue or anything it started is alive, and the kernel drops it on any death, SIGKILL included.
"""

import fcntl
import os
import signal
import subprocess
import sys
import tempfile

lock = os.environ.get("CETERIS_E2E_LOCK") or os.path.join(tempfile.gettempdir(), "ceteris-e2e.lock")
fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print("e2e: waiting for the suite already running on this machine to finish", flush=True)
    fcntl.flock(fd, fcntl.LOCK_EX)

child = subprocess.Popen(sys.argv[1:], pass_fds=(fd,))
# Ctrl-C already reaches the command through the terminal's process group; a second one would make Playwright force-quit.
signal.signal(signal.SIGINT, signal.SIG_IGN)
for sig in (signal.SIGHUP, signal.SIGTERM):
    signal.signal(sig, lambda received, _frame: child.send_signal(received))
status = child.wait()
sys.exit(128 - status if status < 0 else status)
