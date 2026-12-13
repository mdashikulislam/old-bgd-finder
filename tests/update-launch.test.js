import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { launchProgram, watchPid } from '../lib/update/launch.js';

function fakeSpawn() {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = Object.assign(new EventEmitter(), { pid: 777, unref() { this.unrefed = true; } });
    calls.push({ cmd, args, opts, child });
    return child;
  };
  return { calls, spawnImpl };
}

test('macOS and Linux: the new version starts detached in its own session', async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const execImpl = () => assert.fail('PowerShell must not be used');
  const child = await launchProgram('/apps/Ivac', ['--port', '4321'], { platform: 'darwin', env: { A: '1' }, spawnImpl, execImpl });
  assert.equal(child.pid, 777);
  assert.equal(calls[0].cmd, '/apps/Ivac');
  assert.deepEqual(calls[0].args, ['--port', '4321']);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.env.A, '1');
  assert.equal(calls[0].child.unrefed, true);
});

test('Windows: Start-Process opens the new version outside the job and reports its id', async () => {
  const runs = [];
  const execImpl = (cmd, args, opts, done) => {
    runs.push({ cmd, args, opts });
    done(null, '4242\r\n');
  };
  const { calls, spawnImpl } = fakeSpawn();
  const exe = 'C:\\My Apps\\IvacBGDScanner.exe';
  const handle = await launchProgram(exe, ['--port', '4321', '--strict-port'], { platform: 'win32', env: { NO_OPEN: '1' }, execImpl, spawnImpl });

  assert.equal(calls.length, 0, 'no direct child: it would be killed when this process exits');
  assert.equal(runs[0].cmd, 'powershell.exe');
  assert.match(runs[0].args.at(-1), /Start-Process -FilePath \$env:IVAC_START_EXE -ArgumentList \$env:IVAC_START_ARGS -PassThru/);
  assert.equal(runs[0].opts.env.IVAC_START_EXE, exe, 'the path goes in through the environment, never into the script');
  assert.equal(runs[0].opts.env.IVAC_START_ARGS, '--port 4321 --strict-port');
  assert.equal(runs[0].opts.env.NO_OPEN, '1');
  assert.equal(runs[0].opts.windowsHide, true);
  assert.equal(handle.pid, 4242);
  assert.equal(handle.exitCode, null);
});

test('Windows: when PowerShell fails, the new version still starts (detached, in the background)', async () => {
  for (const [err, out] of [[new Error('powershell.exe not found'), ''], [null, 'garbage']]) {
    const execImpl = (_cmd, _args, _opts, done) => done(err, out);
    const { calls, spawnImpl } = fakeSpawn();
    const child = await launchProgram('C:\\a\\Ivac.exe', ['--port', '1'], { platform: 'win32', execImpl, spawnImpl });
    assert.equal(child.pid, 777);
    assert.equal(calls[0].opts.detached, true);
  }
});

test('a watched process: exit is noticed, exitCode set, kill() never throws', async () => {
  let alive = true;
  const handle = watchPid(999_999_999, { isAlive: () => alive, pollMs: 5 });
  const exited = new Promise((resolve) => handle.once('exit', resolve));
  assert.equal(handle.exitCode, null);
  alive = false;
  const keepAlive = setTimeout(() => {}, 5000); // the watcher's own timer does not hold the process open
  await exited;
  clearTimeout(keepAlive);
  assert.equal(handle.exitCode, 0);
  assert.doesNotThrow(() => handle.kill()); // no such process
});
