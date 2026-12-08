// Sync engine end to end over real HTTP against the fake TRMM server
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ui = vi.hoisted(() => ({ manifestChoice: 'Rebuild from local' as string | undefined, warnings: [] as string[] }));
vi.mock('vscode', () => ({
  workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
  window: { showWarningMessage: async (m: string) => { ui.warnings.push(m); return ui.manifestChoice; } },
}));
vi.mock('../sync/gitSync', () => ({ commitSyncChanges: vi.fn() }));

import { pullFromApi, pushToApi, ConfirmMutation } from '../sync/syncEngine';
import { TrmmApi } from '../api/trmmApi';
import { buildScriptPath } from '../utils/pathBuilder';
import { startFakeTrmm, FakeTrmmServer } from './helpers/fakeTrmmServer';

const log = { appendLine: vi.fn(), show: vi.fn(), verbose: vi.fn() };
let srv: FakeTrmmServer;
const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-http-')); dirs.push(d); return d; };

beforeEach(async () => {
  srv = await startFakeTrmm();
  TrmmApi.retryBaseMs = 1;
  ui.manifestChoice = 'Rebuild from local';
  ui.warnings = [];
});
afterEach(async () => {
  await srv.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const pull = (d: string, o: { strategy?: 'ask' | 'local' | 'api'; onConflict?: any; reports?: boolean } = {}) =>
  pullFromApi(srv.url, srv.key, d, log, o.strategy ?? 'api', o.onConflict, true, o.reports ?? false, false);
const push = (d: string, o: { confirm?: ConfirmMutation; stale?: 'skip' | 'overwrite'; reports?: boolean } = {}) =>
  pushToApi(srv.url, srv.key, d, log, 'api', undefined, o.confirm, o.stale ?? 'skip', true, o.reports ?? false, false);
const edit = (f: string, from: string | RegExp, to: string) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to));
const report = (over: Record<string, unknown> = {}) => ({
  name: 'Monthly', template_md: 'md', template_css: '', template_variables: '', type: 'markdown',
  depends_on: [], template_html: null, ...over,
});

describe('snippets over HTTP', () => {
  it('reports a name clash on create and leaves the file untracked', async () => {
    srv.snippets.push({ id: 50, name: 'Taken', code: 'theirs' });
    const d = tmp();
    await pull(d);
    fs.writeFileSync(path.join(d, 'snippets', 'Taken-copy.ps1'), [
      'mine', '', '# --- TRMM METADATA BEGIN ---', '# name: Taken', '# description: ', '# shell: powershell',
      '# code_hash: ', '# meta_hash: ', '# ids: ', '# --- TRMM METADATA END ---', '',
    ].join('\n'));
    const r = await push(d);
    expect(r.errors.join()).toMatch(/Taken-copy.*already exists|already exists/);
    expect(srv.snippets.find(s => s.id === 50)!.code).toBe('theirs');
  });

  it('re-creates a snippet that was deleted on the server', async () => {
    srv.snippets.push({ id: 50, name: 'Snip', code: 'a' });
    const d = tmp();
    await pull(d);
    srv.snippets.splice(0);
    edit(path.join(d, 'snippets', 'Snip.ps1'), /^a/, 'b');
    const r = await push(d);
    expect(r.created).toBe(1);
    expect(srv.snippets).toMatchObject([{ name: 'Snip', code: 'b' }]);
  });

  it('keeps a snippet whose delete was declined in paranoid mode', async () => {
    srv.snippets.push({ id: 50, name: 'Snip', code: 'a' });
    const d = tmp();
    await pull(d);
    fs.unlinkSync(path.join(d, 'snippets', 'Snip.ps1'));
    const r = await push(d, { confirm: async () => false });
    expect(r.deleted).toBe(0);
    expect(srv.snippets).toHaveLength(1);
    // still tracked: a later confirmed push deletes it
    const r2 = await push(d, { confirm: async () => true });
    expect(r2.deleted).toBe(1);
  });

  it('survives renaming the snippet file locally', async () => {
    srv.snippets.push({ id: 50, name: 'Snip', code: 'a' });
    const d = tmp();
    await pull(d);
    fs.renameSync(path.join(d, 'snippets', 'Snip.ps1'), path.join(d, 'snippets', 'Renamed.ps1'));
    const r = await push(d);
    expect(r.deleted).toBe(0);
    expect(srv.snippets).toHaveLength(1);
    await pull(d);
    expect(fs.readdirSync(path.join(d, 'snippets'))).toEqual(['Snip.ps1']);
    expect(srv.snippets).toHaveLength(1);
  });
});

describe('conflict choices', () => {
  it('"API ALL" picked on a script also applies to snippets and reports', async () => {
    const s = srv.addScript({ name: 'A', script_body: 'one' });
    srv.snippets.push({ id: 50, name: 'Snip', code: 'a' });
    srv.reports.push({ id: 60, ...report() });
    const d = tmp();
    await pull(d, { reports: true });
    edit(buildScriptPath(d, 'A', '', 'powershell'), /^one/, 'mine');
    edit(path.join(d, 'snippets', 'Snip.ps1'), /^a/, 'mine');
    fs.writeFileSync(path.join(d, 'reports', 'Monthly', 'template.md'), 'mine');
    s.script_body = 'theirs';
    srv.snippets[0].code = 'theirs';
    srv.reports[0].template_md = 'theirs';
    const onConflict = vi.fn().mockResolvedValue('api-all');
    await pull(d, { strategy: 'ask', onConflict, reports: true });
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(d, 'snippets', 'Snip.ps1'), 'utf8')).toMatch(/^theirs/);
    expect(fs.readFileSync(path.join(d, 'reports', 'Monthly', 'template.md'), 'utf8')).toBe('theirs');
  });

  it('"LOCAL ALL" keeps every local version', async () => {
    const s = srv.addScript({ name: 'A', script_body: 'one' });
    srv.snippets.push({ id: 50, name: 'Snip', code: 'a' });
    const d = tmp();
    await pull(d);
    edit(buildScriptPath(d, 'A', '', 'powershell'), /^one/, 'mine');
    edit(path.join(d, 'snippets', 'Snip.ps1'), /^a/, 'mine');
    s.script_body = 'theirs';
    srv.snippets[0].code = 'theirs';
    const onConflict = vi.fn().mockResolvedValue('local-all');
    await pull(d, { strategy: 'ask', onConflict });
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(d, 'snippets', 'Snip.ps1'), 'utf8')).toMatch(/^mine/);
  });
});

describe('paranoid mode across phases', () => {
  it('counts script, snippet and report changes together', async () => {
    const d = tmp();
    await pull(d, { reports: true });
    fs.mkdirSync(path.join(d, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(d, 'scripts', 'New.ps1'), 'Write-Host new');
    fs.mkdirSync(path.join(d, 'snippets'), { recursive: true });
    fs.writeFileSync(path.join(d, 'snippets', 'NewSnip.ps1'), 'snip');
    const rd = path.join(d, 'reports', 'Draft');
    fs.mkdirSync(rd, { recursive: true });
    fs.writeFileSync(path.join(rd, 'meta.json'), JSON.stringify({ name: 'Draft', type: 'markdown', depends_on: [], template_html: null, ids: {}, code_hash: '' }));
    fs.writeFileSync(path.join(rd, 'template.md'), '# d');
    // paranoidMode=2: the first change passes, every later one is asked about
    const asked: string[] = [];
    let count = 0;
    const confirm: ConfirmMutation = async (type, desc) => {
      count++;
      if (count < 2) return true;
      asked.push(`${type} ${desc}`);
      return false;
    };
    await push(d, { confirm, reports: true });
    expect(srv.scripts).toHaveLength(1);
    expect(asked).toEqual([`create snippet: ${path.join('snippets', 'NewSnip.ps1')}`, 'create report: Draft']);
    expect(srv.snippets).toHaveLength(0);
    expect(srv.reports).toHaveLength(0);
  });
});

describe('failures part way through', () => {
  it('records what succeeded and pushes the rest on the next run', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    srv.addScript({ name: 'B', script_body: 'b' });
    const d = tmp();
    await pull(d);
    edit(buildScriptPath(d, 'A', '', 'powershell'), /^a/, 'a2');
    edit(buildScriptPath(d, 'B', '', 'powershell'), /^b/, 'b2');
    srv.faults.push({ method: 'PUT', path: new RegExp(`^/scripts/${srv.scripts[1].id}/$`), status: 500, times: 1 });
    const r1 = await push(d);
    expect(r1.pushed).toBe(1);
    expect(r1.errors).toHaveLength(1);
    const r2 = await push(d);
    expect(r2.pushed).toBe(1);
    expect(r2.errors).toEqual([]);
    expect(srv.scripts.map(s => s.script_body)).toEqual(['a2', 'b2']);
    expect((await push(d)).pushed).toBe(0);
  });

  it('stops cleanly with a clear error on a bad key', async () => {
    const d = tmp();
    const r = await pullFromApi(srv.url, 'wrong', d, log, 'api', undefined, true, false, false);
    expect(r.errors.join()).toMatch(/Authentication failed \(HTTP 401\)/);
  });
});

describe('scale', () => {
  it('pulls and re-pushes 500 scripts without changes in reasonable time', async () => {
    for (let i = 0; i < 500; i++) srv.addScript({ name: `S${i}`, category: `C${i % 20}`, script_body: `Write-Host ${i}` });
    const d = tmp();
    const t0 = Date.now();
    const r = await pull(d);
    expect(r.created).toBe(500);
    const p = await push(d);
    expect(p.pushed + p.created + p.deleted).toBe(0);
    expect(srv.requests.filter(q => q.method !== 'GET')).toHaveLength(0);
    expect(Date.now() - t0).toBeLessThan(30000);
  }, 60000);
});

describe('two machines', () => {
  it('the second push of the same script is refused as stale', async () => {
    srv.addScript({ name: 'A', script_body: 'base' });
    const a = tmp(), b = tmp();
    await pull(a);
    await pull(b);
    edit(buildScriptPath(a, 'A', '', 'powershell'), /^base/, 'from a');
    edit(buildScriptPath(b, 'A', '', 'powershell'), /^base/, 'from b');
    expect((await push(a)).pushed).toBe(1);
    const rb = await push(b);
    expect(rb.pushed).toBe(0);
    expect(rb.errors.join()).toMatch(/stale/);
    expect(srv.scripts[0].script_body).toBe('from a');
  });
});

describe('staleStrategy=overwrite', () => {
  it('overwrites scripts, snippets and reports changed on the server', async () => {
    const s = srv.addScript({ name: 'A', script_body: 'base' });
    srv.snippets.push({ id: 50, name: 'Snip', code: 'base' });
    srv.reports.push({ id: 60, ...report({ template_md: 'base' }) });
    const d = tmp();
    await pull(d, { reports: true });
    edit(buildScriptPath(d, 'A', '', 'powershell'), /^base/, 'mine');
    edit(path.join(d, 'snippets', 'Snip.ps1'), /^base/, 'mine');
    fs.writeFileSync(path.join(d, 'reports', 'Monthly', 'template.md'), 'mine');
    s.script_body = 'theirs';
    srv.snippets[0].code = 'theirs';
    srv.reports[0].template_md = 'theirs';
    const r = await push(d, { stale: 'overwrite', reports: true });
    expect(r.errors).toEqual([]);
    expect(s.script_body).toBe('mine');
    expect(srv.snippets[0].code).toBe('mine');
    expect(srv.reports[0].template_md).toBe('mine');
  });
});

describe('manifest recovery prompts', () => {
  it('"Rebuild from local" rebuilds from file ids and pushes normally', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    const d = tmp();
    await pull(d);
    fs.unlinkSync(path.join(d, '.trmm-manifest.json'));
    edit(buildScriptPath(d, 'A', '', 'powershell'), /^a/, 'a2');
    const r = await push(d);
    expect(ui.warnings.join()).toMatch(/missing/);
    expect(r.pushed).toBe(1);
    expect(srv.scripts).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(d, '.trmm-manifest.json'), 'utf8')).files).not.toEqual({});
  });

  it('"Rebuild from API" and cancel both stop without touching the server', async () => {
    srv.addScript({ name: 'A', script_body: 'a' });
    const d = tmp();
    await pull(d);
    fs.writeFileSync(path.join(d, '.trmm-manifest.json'), '{ broken');
    edit(buildScriptPath(d, 'A', '', 'powershell'), /^a/, 'a2');
    for (const choice of ['Rebuild from API', undefined]) {
      ui.manifestChoice = choice;
      srv.requests.length = 0;
      const r = await push(d);
      expect(r.pushed + r.created + r.deleted).toBe(0);
      expect(srv.requests.filter(q => q.method !== 'GET')).toHaveLength(0);
    }
    expect(ui.warnings.join()).toMatch(/corrupted/);
  });
});

describe('upgrading a folder from older versions', () => {
  it('moves files from the old flattened category folder to nested folders', async () => {
    srv.addScript({ name: 'Ping', category: 'acme/linux', script_body: 'ping' });
    const d = tmp();
    await pull(d);
    // Simulate the layout older versions produced
    const nested = path.join(d, 'scripts', 'acme', 'linux', 'Ping.ps1');
    const flat = path.join(d, 'scripts', 'acmelinux', 'Ping.ps1');
    fs.mkdirSync(path.dirname(flat), { recursive: true });
    fs.renameSync(nested, flat);
    const mp = path.join(d, '.trmm-manifest.json');
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files = { [path.join('scripts', 'acmelinux', 'Ping.ps1')]: Object.values(m.files)[0] };
    delete m.api;
    fs.writeFileSync(mp, JSON.stringify(m));

    const r = await pull(d);
    expect(r.errors).toEqual([]);
    expect(fs.existsSync(nested)).toBe(true);
    expect(fs.existsSync(flat)).toBe(false);
    const p = await push(d);
    expect(p.pushed + p.created + p.deleted).toBe(0);
    expect(srv.scripts).toHaveLength(1);
  });
});

describe('report whitespace', () => {
  it('is not confused by TRMM trimming report fields', async () => {
    const d = tmp();
    const rd = path.join(d, 'reports', 'R');
    fs.mkdirSync(rd, { recursive: true });
    fs.writeFileSync(path.join(rd, 'meta.json'), JSON.stringify({ name: 'R', type: 'markdown', depends_on: [], template_html: null, ids: {}, code_hash: '' }));
    fs.writeFileSync(path.join(rd, 'template.md'), '# t\n');
    fs.writeFileSync(path.join(rd, 'variables.yaml'), 'foo: bar\n');
    await push(d, { reports: true });
    const onConflict = vi.fn();
    const p1 = await pull(d, { reports: true, strategy: 'ask', onConflict });
    expect(p1.pulled).toBe(0);
    fs.writeFileSync(path.join(rd, 'template.md'), '# t2\n');
    const r = await push(d, { reports: true });
    expect(r.errors).toEqual([]);
    expect(r.pushed).toBe(1);
    expect(srv.reports[0].template_md).toBe('# t2');
  });
});
