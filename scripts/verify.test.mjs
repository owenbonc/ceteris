import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { jobNames } from './merge-gate.mjs';

const root = path.join(import.meta.dirname, '..');
const read = (/** @type {string} */ file) => readFileSync(path.join(root, file), 'utf8');

/** Waits for verify.sh to end, and fails with what its process group is still running if it doesn't. */
const ended = async (/** @type {import('node:child_process').ChildProcess} */ verify) => {
  try {
    await vi.waitFor(() => expect(verify.exitCode ?? verify.signalCode).not.toBeNull(), 5000);
  } catch {
    const processes = spawnSync('ps', ['-axo', 'pgid,pid,ppid,stat,args'], { encoding: 'utf8' }).stdout.split('\n');
    const group = processes.filter((line, i) => i === 0 || Number.parseInt(line) === verify.pid);
    expect.fail(`verify.sh didn’t end, and its process group still runs:\n${group.join('\n')}`);
  }
};

it('CI’s jobs together run every part of verify.sh, and every shard of the end-to-end suite', () => {
  const all = /^all='(.+)'$/m.exec(read('scripts/verify.sh'))?.[1]?.split(' ') ?? [];
  const run = jobNames(read('.github/workflows/ci.yml')).flatMap((name) => name.split(' '));
  const total = Number(run.find((part) => part.startsWith('e2e:'))?.split('/')[1]);
  const shards = Array.from({ length: total }, (_, i) => `e2e:${i + 1}/${total}`);
  expect(all).toContain('e2e');
  expect(total).toBeGreaterThan(0);
  expect([...new Set(run)].sort()).toEqual([...all.filter((part) => part !== 'e2e'), ...shards].sort());
});

it('the engine parts partition every engine test file once with no gaps or overlaps', () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'verify-'));
  const calls = path.join(bin, 'calls');
  try {
    writeFileSync(
      path.join(bin, 'uv'),
      `#!/bin/sh
case "$*" in
  *pytest*) printf '%s\\n' "$*" >>"${calls}" ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const engineParts = (/^all='(.+)'$/m.exec(read('scripts/verify.sh'))?.[1]?.split(' ') ?? []).filter(
      (part) => part === 'engine' || part.startsWith('engine:'),
    );
    const run = spawnSync('scripts/verify.sh', engineParts, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    expect(run.status).toBe(0);
    const testFiles = readdirSync(path.join(root, 'engine/tests'), { recursive: true, encoding: 'utf8' })
      .map((file) => `tests/${file.replaceAll('\\', '/')}`)
      .filter((file) => path.posix.basename(file).startsWith('test_') && file.endsWith('.py'))
      .sort();
    expect(testFiles.length).toBeGreaterThan(0);
    const shards = readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const args = line.split(' ').slice(line.split(' ').indexOf('-q') + 1);
        const ignores = args.filter((arg) => arg.startsWith('--ignore=')).map((arg) => arg.slice('--ignore='.length));
        const targets = args.filter((arg) => !arg.startsWith('-'));
        return testFiles.filter((file) => {
          const included = targets.length === 0 || targets.some((t) => file === t || file.startsWith(`${t}/`));
          const ignored = ignores.some((ig) => file === ig || file.startsWith(`${ig}/`));
          return included && !ignored;
        });
      });
    expect(shards).toHaveLength(engineParts.length);
    for (const shard of shards) expect(shard.length).toBeGreaterThan(0);
    const covered = shards.flat().sort();
    expect(covered).toEqual(testFiles);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

it('a part verify.sh doesn’t have is an error, never a pass', () => {
  expect(spawnSync('scripts/verify.sh', ['lnit'], { cwd: root }).status).toBe(64);
});

it('Ctrl-C stops every part of the engine tests, which run side by side, and the parts after them', async () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'verify-'));
  const pidFiles = ['fit', 'wald', 'regression', 'stata', 'export', 'rest'].map((part) => path.join(bin, part));
  // Stands in for uv: each part of the tests notes its pid and runs until it is stopped.
  const uv = `#!/bin/sh
case "$*" in
  *'--ignore=tests/regression '*) part=rest ;;
  *test_export_stata.py*) part=stata ;;
  *test_export.py*) part=export ;;
  *--ignore=*) part=regression ;;
  *test_wald.py*) part=wald ;;
  *pytest*) part=fit ;;
  *) exit 0 ;;
esac
echo $$ >"${bin}/$part.tmp" && mv "${bin}/$part.tmp" "${bin}/$part"
exec sleep 60
`;
  writeFileSync(path.join(bin, 'uv'), uv, { mode: 0o755 });
  // Its own process group, which is what Ctrl-C signals.
  const verify = spawn('scripts/verify.sh', ['engine', 'engine:stata', 'engine:export', 'engine:regression', 'engine:wald', 'engine:fit', 'lnit'], {
    cwd: root,
    detached: true,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const group = -Number(verify.pid);
  let output = '';
  verify.stdout.on('data', (chunk) => (output += chunk));
  verify.stderr.on('data', (chunk) => (output += chunk));
  const closed = once(verify, 'close');
  try {
    await vi.waitFor(() => expect(pidFiles.every((file) => existsSync(file))).toBe(true), 5000);
    process.kill(group, 'SIGINT');
    await ended(verify);
    for (const file of pidFiles) {
      await vi.waitFor(() => expect(() => process.kill(Number(readFileSync(file, 'utf8')), 0), file).toThrow('ESRCH'));
    }
    await closed;
    expect(output).not.toContain('no part lnit');
  } finally {
    try {
      process.kill(group, 'SIGKILL');
    } catch {
      // The group is already gone.
    }
    rmSync(bin, { recursive: true });
  }
}, 15_000);

it.each([
  { end: 'a clean scan', message: 'nothing to find', signal: null, status: 0 },
  { end: 'a scan that finds something', message: 'holds made-up-7', signal: null, status: 1 },
  { end: 'Ctrl-C', message: 'nothing to find', signal: 'SIGINT', status: 130 },
  { end: 'a closed terminal', message: 'nothing to find', signal: 'SIGHUP', status: 129 },
  { end: 'Ctrl-\\', message: 'nothing to find', signal: 'SIGQUIT', status: 131 },
  { end: 'a closed pipe', message: 'nothing to find', signal: 'SIGPIPE', status: 141 },
  { end: 'a kill', message: 'nothing to find', signal: 'SIGTERM', status: 143 },
])('$end leaves no temp file of the secrets scan behind', async ({ message, signal, status }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-'));
  const made = path.join(dir, 'made');
  const scanning = path.join(dir, 'scanning');
  const patterns = path.join(dir, 'patterns');
  // Notes every path verify.sh makes, because macOS's mktemp ignores TMPDIR.
  writeFileSync(path.join(dir, 'mktemp'), `#!/bin/sh\n/usr/bin/mktemp "$@" | tee -a "${made}"\n`, { mode: 0o755 });
  // Holds the scan's first look for the personal patterns until the signal comes.
  // The sleep stays off the pipe: Ubuntu's ignores SIGPIPE as it starts, and would hold the scan open after sh is gone.
  const grep = `#!/bin/sh
case " $* " in *' -f '*) [ -e "${scanning}" ] || { : >"${scanning}"; ${signal ? 'sleep 60 >/dev/null' : ':'}; } ;; esac
exec /usr/bin/grep "$@"
`;
  writeFileSync(path.join(dir, 'grep'), grep, { mode: 0o755 });
  // Sends the signal again during the cleanup, as a second Ctrl-C would.
  const rm = `#!/bin/sh\n${signal ? `kill -${signal.slice(3)} 0` : ''}\nexec /bin/rm "$@"\n`;
  writeFileSync(path.join(dir, 'rm'), rm, { mode: 0o755 });
  writeFileSync(patterns, 'made-up-[0-9]\n');
  const author = ['-c', 'user.name=A', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false'];
  spawnSync('git', ['init', '-q', dir]);
  spawnSync('git', ['-C', dir, ...author, 'commit', '-q', '--allow-empty', '-m', message]);
  const verify = spawn(path.join(root, 'scripts/verify.sh'), ['secrets'], {
    cwd: dir,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PERSONAL_PATTERNS: patterns },
  });
  const paths = () => readFileSync(made, 'utf8').trim().split('\n');
  try {
    let modes = [0o700];
    if (signal) {
      await vi.waitFor(() => expect(existsSync(scanning)).toBe(true), 5000);
      modes = paths().map((file) => statSync(file).mode & 0o777);
      process.kill(-Number(verify.pid), signal);
    }
    await ended(verify);
    expect(existsSync(scanning)).toBe(true);
    expect(paths().filter((file) => existsSync(file))).toEqual([]);
    expect(verify.exitCode).toBe(status);
    expect(new Set(modes)).toEqual(new Set([0o700]));
  } finally {
    try {
      process.kill(-Number(verify.pid), 'SIGKILL');
    } catch {
      // The group is already gone.
    }
    for (const file of existsSync(made) ? paths() : []) rmSync(file, { recursive: true, force: true });
    rmSync(dir, { recursive: true });
  }
}, 15_000);

it('a second test run reports its wait and proceeds after a hard kill', async () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'verify-'));
  const queue = path.join(root, 'scripts/test-queue.py');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: bin, VERIFY_LOCK: '', CETERIS_E2E_LOCK: '' };
  const started = path.join(bin, 'started');
  writeFileSync(path.join(bin, 'pnpm'), '#!/bin/sh\n[ "$1" = exec ] && shift && exec "$@"\n', { mode: 0o755 });
  writeFileSync(path.join(bin, 'vitest'), `#!/bin/sh
[ "$1" = run ] || exit 1
if mkdir "${started}" 2>/dev/null; then exec sleep 60; fi
echo resumed > "${bin}/result"
`, { mode: 0o755 });
  expect(spawnSync(queue, ['true'], { cwd: bin, env }).status).toBe(0);
  expect(existsSync(path.join(bin, 'ceteris-e2e.lock'))).toBe(true);
  const first = spawn(queue, ['--unit', 'vitest', 'run'], { cwd: bin, detached: true, env });
  const runs = [first];
  try {
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), 5000);
    expect(existsSync(path.join(bin, 'ceteris-test.lock'))).toBe(true);
    const second = spawn('scripts/verify.sh', ['test'], { cwd: root, detached: true, env });
    runs.push(second);
    let output = '';
    second.stdout.on('data', (chunk) => (output += chunk));
    await vi.waitFor(() => expect(output).toContain('test: waiting for'), 5000);
    expect(second.exitCode).toBeNull();
    process.kill(-Number(first.pid), 'SIGKILL');
    await ended(second);
    expect(second.exitCode).toBe(0);
    expect(readFileSync(path.join(bin, 'result'), 'utf8')).toBe('resumed\n');
    expect(output).toContain('ok, but only: test');
  } finally {
    for (const run of runs) {
      if (run.exitCode === null && !run.signalCode) process.kill(-Number(run.pid), 'SIGKILL');
    }
    rmSync(bin, { recursive: true, force: true });
  }
}, 20_000);

it.each(['queue', 'command'])('a %s error reports only the failing step’s output', (failure) => {
  const bin = mkdtempSync(path.join(tmpdir(), 'verify-'));
  try {
    writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh
if [ "$1" = lint ]; then echo previous-output; exit 0; fi
[ "$1" = exec ] && shift && exec "$@"
`, { mode: 0o755 });
    writeFileSync(path.join(bin, 'vitest'), `#!/bin/sh
echo test-stdout
echo test-stderr >&2
exit 1
`, { mode: 0o755 });
    const run = spawnSync('scripts/verify.sh', ['lint', 'test'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VERIFY_LOCK: failure === 'queue' ? bin : path.join(bin, 'lock') },
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('NOT READY');
    expect(run.stdout).not.toContain('previous-output');
    if (failure === 'command') {
      expect(run.stdout).toContain('test-stdout');
      expect(run.stdout).toContain('test-stderr');
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
