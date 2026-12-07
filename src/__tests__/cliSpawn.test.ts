// Runs the real CLI binary (bin/trmm-sync -> out/cli.js) against the fake TRMM server
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';
import { startFakeTrmm, FakeTrmmServer } from './helpers/fakeTrmmServer';

const ROOT = path.join(__dirname, '..', '..');
const BIN = path.join(ROOT, 'bin', 'trmm-sync');

let srv: FakeTrmmServer;
let dir: string;

function run(args: string[], opts: { env?: Record<string, string>; input?: string } = {}): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: dir,
      // Full environment (Windows needs SystemRoot etc.), with every TRMM_* variable set here
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TRMM_') && k !== 'VITEST')),
        TRMM_API_URL: srv.url, TRMM_API_KEY: srv.key, TRMM_SYNC_FOLDER: dir, ...opts.env,
      },
    });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    child.on('close', code => resolve({ code: code ?? -1, out }));
  });
}

beforeAll(() => {
  execFileSync(process.execPath, [path.join(ROOT, 'esbuild.js')], { cwd: ROOT, stdio: 'pipe' });
}, 60000);
beforeEach(async () => {
  srv = await startFakeTrmm();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-cli-'));
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const scriptFile = (name: string) => path.join(dir, 'scripts', `${name}.ps1`);
const edit = (f: string, from: string | RegExp, to: string) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to));

describe('trmm-sync binary', () => {
  it('exits 0 on success and 3 when some items failed', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    expect((await run(['pull'])).code).toBe(0);
    srv.faults.push({ method: 'GET', path: /^\/scripts\/snippets\/$/, status: 500, times: 10 });
    expect((await run(['pull'])).code).toBe(3);
  });

  it('exits 1 on usage errors, including stray positional arguments', async () => {
    expect((await run(['pull', 'oops'])).code).toBe(1);
    expect((await run(['frobnicate'])).code).toBe(1);
    expect((await run(['pull'], { env: { TRMM_API_URL: '' } })).code).toBe(1);
  });

  it('exits 2 on a fatal error', async () => {
    const file = path.join(dir, 'not-a-folder');
    fs.writeFileSync(file, 'x');
    const r = await run(['pull', '-d', file]);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/Fatal error/);
  });

  it('treats --conflict ask as api and says so', async () => {
    const s = srv.addScript({ name: 'A', script_body: 'base' });
    await run(['pull']);
    edit(scriptFile('A'), /^base/, 'mine');
    s.script_body = 'theirs';
    const r = await run(['pull', '--conflict', 'ask']);
    expect(r.out).toMatch(/"ask" conflict strategy is not available in CLI mode/);
    expect(fs.readFileSync(scriptFile('A'), 'utf8')).toMatch(/^theirs/);
  });

  it('runs only the enabled phase of sync', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    await run(['pull']);
    edit(scriptFile('A'), /^a/, 'a2');
    srv.requests.length = 0;
    await run(['sync', '--enable-push=false']);
    expect(srv.requests.some(q => q.method === 'PUT')).toBe(false);
    srv.requests.length = 0;
    await run(['sync', '--enable-pull', 'false']);
    expect(srv.requests.some(q => q.method === 'PUT')).toBe(true);
  });

  it('asks on stdin in paranoid mode set through TRMM_PARANOID', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    await run(['pull']);
    edit(scriptFile('A'), /^a/, 'a2');
    const no = await run(['push'], { env: { TRMM_PARANOID: '1' }, input: 'n\n' });
    expect(no.out).toMatch(/Paranoid: update script/);
    expect(srv.scripts[0].script_body).toBe('a');
    const yes = await run(['push'], { env: { TRMM_PARANOID: '1' }, input: 'y\n' });
    expect(yes.code).toBe(0);
    expect(srv.scripts[0].script_body).toBe('a2');
  });

  it('only prints verbose lines with -v', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    expect((await run(['pull'])).out).not.toMatch(/\[verbose\]/);
    expect((await run(['pull', '-v'])).out).toMatch(/\[verbose\]/);
  });
});
