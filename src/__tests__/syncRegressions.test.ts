import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return { ...actual, default: { create: vi.fn() } };
});
vi.mock('../sync/gitSync', () => ({ commitSyncChanges: vi.fn() }));
vi.mock('vscode', () => ({
  workspace: { getConfiguration: vi.fn(() => ({ get: vi.fn((_k: string, d: unknown) => d) })) },
  window: { showWarningMessage: vi.fn().mockResolvedValue('Rebuild from local') },
}));

import axios from 'axios';
import { pullFromApi, pushToApi, pushSingleFile } from '../sync/syncEngine';
import { buildScriptPath } from '../utils/pathBuilder';

const API = 'https://rmm.example.com';
const log = { appendLine: vi.fn(), show: vi.fn(), verbose: vi.fn() };

type FakeScript = { id: number; name: string; description: string; shell: string; category: string; body: string; [k: string]: unknown };
type FakeSnippet = { id: number; name: string; code: string };

// Minimal in-memory TRMM API covering the endpoints the sync engine uses
function fakeApi(scripts: FakeScript[], snippets: FakeSnippet[] = [], reports: any[] = []) {
  const calls: { m: string; url: string; data?: any }[] = [];
  const state = { snippetsFail: false, reportingStatus: 0 };
  let nextId = 1000;
  const header = (s: FakeScript) => ({
    args: [], env_vars: [], default_timeout: 90, run_as_user: false, syntax: '', favorite: false,
    hidden: false, supported_platforms: [], script_type: 'userdefined', ...s,
  });
  const client = {
    get: vi.fn(async (url: string) => {
      calls.push({ m: 'GET', url });
      if (url === '/scripts/') return { data: scripts.map(header), status: 200 };
      if (url === '/scripts/snippets/') {
        if (state.snippetsFail) throw new Error('network down');
        return { data: snippets, status: 200 };
      }
      if (url === '/reporting/templates/') {
        if (state.reportingStatus) {
          const { AxiosError: AE } = await vi.importActual<typeof import('axios')>('axios');
          throw new AE('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, { status: state.reportingStatus } as any);
        }
        return { data: reports };
      }
      let m = url.match(/^\/scripts\/(\d+)\/download\/$/);
      if (m) return { data: { code: scripts.find(x => x.id === +m![1])!.body, filename: 'x' } };
      m = url.match(/^\/reporting\/templates\/(\d+)\/$/);
      if (m) return { data: reports.find(r => r.id === +m![1]) };
      return { data: [] };
    }),
    post: vi.fn(async (url: string, data: any) => {
      calls.push({ m: 'POST', url, data });
      if (url === '/scripts/') { scripts.push({ ...data, id: nextId++, body: data.script_body }); return { data: 'ok' }; }
      if (url === '/scripts/snippets/') { snippets.push({ ...data, id: nextId++ }); return { data: 'ok' }; }
      if (url === '/reporting/templates/') { const r = { ...data, id: nextId++ }; reports.push(r); return { data: r }; }
      return { data: {} };
    }),
    put: vi.fn(async (url: string, data: any) => {
      calls.push({ m: 'PUT', url, data });
      let m = url.match(/^\/scripts\/(\d+)\/$/);
      if (m) Object.assign(scripts.find(x => x.id === +m![1])!, data, { body: data.script_body });
      m = url.match(/^\/scripts\/snippets\/(\d+)\/$/);
      if (m) Object.assign(snippets.find(x => x.id === +m![1])!, data);
      m = url.match(/^\/reporting\/templates\/(\d+)\/$/);
      if (m) Object.assign(reports.find(x => x.id === +m![1])!, data);
      return { data: {} };
    }),
    delete: vi.fn(async (url: string) => { calls.push({ m: 'DELETE', url }); return {}; }),
    interceptors: { response: { use: () => {} } },
  };
  (axios.create as any).mockReturnValue(client);
  return { calls, scripts, snippets, reports, state };
}

let dir: string;
beforeEach(() => {
  fs.mkdirSync(path.join(__dirname, '..', '..', '.test-tmp'), { recursive: true });
  dir = fs.mkdtempSync(path.join(__dirname, '..', '..', '.test-tmp', 'regress-'));
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function pull(strategy: 'ask' | 'local' | 'api' = 'api', onConflict?: any, reports = false) {
  return pullFromApi(API, 'k', dir, log, strategy, onConflict, true, reports, false);
}
function push(staleStrategy: 'skip' | 'overwrite' = 'skip', reports = false) {
  return pushToApi(API, 'k', dir, log, 'api', undefined, undefined, staleStrategy, true, reports, false);
}
function script(over: Partial<FakeScript> = {}): FakeScript {
  return { id: 1, name: 'A', description: '', shell: 'powershell', category: '', body: 'Write-Host 1', ...over };
}
const fileA = () => buildScriptPath(dir, 'A', '', 'powershell');
const edit = (f: string, from: string | RegExp, to: string) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to));

describe('pull change detection', () => {
  it('keeps a local-only code edit without raising a conflict', async () => {
    fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host local');
    const onConflict = vi.fn().mockResolvedValue('api');
    await pull('ask', onConflict);
    await pull('api');
    expect(onConflict).not.toHaveBeenCalled();
    expect(fs.readFileSync(fileA(), 'utf8')).toContain('Write-Host local');
  });

  it('applies an API metadata-only change to an untouched file without a conflict', async () => {
    const api = fakeApi([script({ description: 'old' })]);
    await pull();
    api.scripts[0].description = 'new';
    const onConflict = vi.fn().mockResolvedValue('local');
    const r = await pull('ask', onConflict);
    expect(onConflict).not.toHaveBeenCalled();
    expect(r.pulled).toBe(1);
    expect(fs.readFileSync(fileA(), 'utf8')).toContain('description: new');
  });

  it('still raises a conflict when both sides changed', async () => {
    const api = fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host mine');
    api.scripts[0].body = 'Write-Host theirs';
    const onConflict = vi.fn().mockResolvedValue('local');
    await pull('ask', onConflict);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(fileA(), 'utf8')).toContain('Write-Host mine');
  });

  it('keeps a local-only snippet edit without raising a conflict', async () => {
    fakeApi([], [{ id: 5, name: 'Snip', code: 'a' }]);
    await pull();
    const f = path.join(dir, 'snippets', 'Snip.ps1');
    edit(f, /^a/, 'local');
    const onConflict = vi.fn().mockResolvedValue('api');
    await pull('ask', onConflict);
    expect(onConflict).not.toHaveBeenCalled();
    expect(fs.readFileSync(f, 'utf8')).toMatch(/^local/);
  });
});

describe('metadata escaping', () => {
  it('round-trips backslashes and does not push an untouched file', async () => {
    const desc = 'Writes to C:\\new\\temp and \\\\server\\share';
    const api = fakeApi([script({ description: desc, syntax: '-Path C:\\new\nsecond line' })]);
    await pull();
    const r = await push();
    expect(r.pushed).toBe(0);
    expect(api.calls.filter(c => c.m === 'PUT')).toHaveLength(0);
    expect(api.scripts[0].description).toBe(desc);
  });
});

describe('API body normalisation', () => {
  it('can push a script whose API body ends with a newline', async () => {
    const api = fakeApi([script({ body: 'Write-Host a\r\n\r\n' })]);
    await pull();
    edit(fileA(), 'Write-Host a', 'Write-Host b');
    const r = await push();
    expect(r.errors).toEqual([]);
    expect(api.scripts[0].body).toContain('Write-Host b');
  });

  it('strips a metadata block stored in the API body (stripMetadata=false)', async () => {
    const api = fakeApi([script()]);
    await pull();
    api.scripts[0].body = fs.readFileSync(fileA(), 'utf8');
    const r = await pull();
    const content = fs.readFileSync(fileA(), 'utf8');
    expect(content.match(/TRMM METADATA BEGIN/g)).toHaveLength(1);
    expect(r.errors).toEqual([]);
    edit(fileA(), 'Write-Host 1', 'Write-Host 2');
    const p = await push();
    expect(p.errors).toEqual([]);
    expect(p.pushed).toBe(1);
  });
});

describe('snippet fetch failure', () => {
  it('keeps local snippet files when the snippet list cannot be fetched', async () => {
    const api = fakeApi([], [{ id: 5, name: 'Snip', code: 'a' }]);
    await pull();
    const f = path.join(dir, 'snippets', 'Snip.ps1');
    api.state.snippetsFail = true;
    const r = await pull();
    expect(r.errors.join()).toMatch(/snippets/);
    expect(fs.existsSync(f)).toBe(true);
  });
});

describe('report pull', () => {
  const report = (over: any = {}) => ({
    id: 7, name: 'Monthly', template_md: 'md', template_css: '', template_variables: '',
    type: 'markdown', depends_on: [], template_html: null, ...over,
  });

  it('never deletes a report on the API, even after a rename there', async () => {
    const api = fakeApi([], [], [report()]);
    await pull('api', undefined, true);
    api.reports[0].name = 'Monthly v2';
    await pull('api', undefined, true);
    expect(api.calls.filter(c => c.m === 'DELETE')).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, 'reports', 'Monthly v2', 'meta.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'reports', 'Monthly'))).toBe(false);
  });
});

describe('report drafts', () => {
  it('keeps a local report folder that was never pushed', async () => {
    fakeApi([], [], []);
    const rd = path.join(dir, 'reports', 'Draft');
    fs.mkdirSync(rd, { recursive: true });
    fs.writeFileSync(path.join(rd, 'meta.json'), JSON.stringify({ name: 'Draft', type: 'markdown', depends_on: [], template_html: null, ids: {}, code_hash: '' }));
    fs.writeFileSync(path.join(rd, 'template.md'), '# my draft');
    await pull('api', undefined, true);
    expect(fs.existsSync(path.join(rd, 'template.md'))).toBe(true);
  });
});

describe('push deletes', () => {
  it('does not delete a script on the API when its file was moved locally', async () => {
    const api = fakeApi([script()]);
    await pull();
    fs.mkdirSync(path.join(dir, 'scripts', 'Moved'), { recursive: true });
    fs.renameSync(fileA(), path.join(dir, 'scripts', 'Moved', 'renamed.ps1'));
    const r = await push();
    expect(r.deleted).toBe(0);
    expect(api.calls.filter(c => c.m === 'DELETE')).toHaveLength(0);
  });

  it('still deletes a script on the API when its file was removed', async () => {
    const api = fakeApi([script()]);
    await pull();
    fs.unlinkSync(fileA());
    const r = await push();
    expect(r.deleted).toBe(1);
    expect(api.calls.some(c => c.m === 'DELETE' && c.url === '/scripts/1/')).toBe(true);
  });
});

describe('report push deletes', () => {
  const report = () => ({
    id: 7, name: 'Monthly', template_md: 'md', template_css: '', template_variables: '',
    type: 'markdown', depends_on: [], template_html: null,
  });

  it('does not delete a report when its folder was renamed locally', async () => {
    const api = fakeApi([], [], [report()]);
    await pull('api', undefined, true);
    fs.renameSync(path.join(dir, 'reports', 'Monthly'), path.join(dir, 'reports', 'Renamed'));
    await push('skip', true);
    expect(api.calls.filter(c => c.m === 'DELETE')).toHaveLength(0);
  });

  it('does not delete a report whose meta.json is corrupted', async () => {
    const api = fakeApi([], [], [report()]);
    await pull('api', undefined, true);
    fs.writeFileSync(path.join(dir, 'reports', 'Monthly', 'meta.json'), '{ broken');
    await push('skip', true);
    expect(api.calls.filter(c => c.m === 'DELETE')).toHaveLength(0);
  });

  it('deletes a report whose folder was removed', async () => {
    const api = fakeApi([], [], [report()]);
    await pull('api', undefined, true);
    fs.rmSync(path.join(dir, 'reports', 'Monthly'), { recursive: true });
    await push('skip', true);
    expect(api.calls.some(c => c.m === 'DELETE' && c.url === '/reporting/templates/7/')).toBe(true);
  });
});

describe('report metadata push', () => {
  it('pushes a name change made in meta.json', async () => {
    const api = fakeApi([], [], [{
      id: 7, name: 'Monthly', template_md: 'md', template_css: '', template_variables: '',
      type: 'markdown', depends_on: [], template_html: null,
    }]);
    await pull('api', undefined, true);
    const mp = path.join(dir, 'reports', 'Monthly', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
    meta.name = 'Monthly Summary';
    fs.writeFileSync(mp, JSON.stringify(meta));
    const r = await push('skip', true);
    expect(r.pushed).toBe(1);
    expect(api.reports[0].name).toBe('Monthly Summary');
  });
});

describe('report pull conflicts', () => {
  const report = () => ({
    id: 7, name: 'Monthly', template_md: 'md', template_css: '', template_variables: '',
    type: 'markdown', depends_on: [], template_html: null,
  });
  const tpl = () => path.join(dir, 'reports', 'Monthly', 'template.md');

  it('asks before overwriting a report changed on both sides', async () => {
    const api = fakeApi([], [], [report()]);
    await pull('api', undefined, true);
    fs.writeFileSync(tpl(), 'mine');
    api.reports[0].template_md = 'theirs';
    const onConflict = vi.fn().mockResolvedValue('local');
    await pull('ask', onConflict, true);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(tpl(), 'utf8')).toBe('mine');
  });

  it('keeps a local-only report edit and applies an API-only one', async () => {
    const api = fakeApi([], [], [report()]);
    await pull('api', undefined, true);
    fs.writeFileSync(tpl(), 'mine');
    const onConflict = vi.fn();
    await pull('ask', onConflict, true);
    expect(fs.readFileSync(tpl(), 'utf8')).toBe('mine');
    fs.writeFileSync(tpl(), 'md');
    api.reports[0].template_md = 'theirs';
    api.reports[0].depends_on = ['x'];
    await pull('ask', onConflict, true);
    expect(onConflict).not.toHaveBeenCalled();
    expect(fs.readFileSync(tpl(), 'utf8')).toBe('theirs');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'reports', 'Monthly', 'meta.json'), 'utf8')).depends_on).toEqual(['x']);
  });
});

describe('damaged metadata block', () => {
  it('skips the file with an error instead of creating a duplicate or deleting the original', async () => {
    const api = fakeApi([script()]);
    await pull();
    edit(fileA(), '--- TRMM METADATA END ---', '--- TRMM METADATA END');
    const r = await push();
    expect(r.created).toBe(0);
    expect(r.deleted).toBe(0);
    expect(r.errors.join()).toMatch(/damaged/);
    expect(api.scripts).toHaveLength(1);
    // the id is still tracked, so a second push doesn't delete it either
    const r2 = await push();
    expect(r2.deleted).toBe(0);
  });
});

describe('pull over an unparsable file', () => {
  it('asks before replacing a file whose metadata block is damaged', async () => {
    fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host mine');
    edit(fileA(), '--- TRMM METADATA END ---', '--- TRMM METADATA END');
    const onConflict = vi.fn().mockResolvedValue('local');
    await pull('ask', onConflict);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(fileA(), 'utf8')).toContain('Write-Host mine');
  });
});

describe('API URL changes', () => {
  it('treats a trailing slash as the same server', async () => {
    const api = fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host 2');
    const r = await pushToApi(API + '/', 'k', dir, log, 'api', undefined, undefined, 'skip', true, false, false);
    expect(r.created).toBe(0);
    expect(r.pushed).toBe(1);
    expect(api.scripts).toHaveLength(1);
  });

  it('refuses to push to a different API until pulled', async () => {
    const api = fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host 2');
    const r = await pushToApi('https://other.example.com', 'k', dir, log, 'api', undefined, undefined, 'skip', true, false, false);
    expect(r.created).toBe(0);
    expect(r.errors.join()).toMatch(/different API/);
    expect(api.scripts).toHaveLength(1);
  });

  it('refuses per file when an old manifest has no API recorded', async () => {
    const api = fakeApi([script()]);
    await pull();
    const mp = path.join(dir, '.trmm-manifest.json');
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    delete m.api;
    fs.writeFileSync(mp, JSON.stringify(m));
    const r = await pushToApi('https://other.example.com', 'k', dir, log, 'api', undefined, undefined, 'skip', true, false, false);
    expect(r.created).toBe(0);
    expect(api.scripts).toHaveLength(1);
  });
});

describe('nested categories', () => {
  it('round-trips a nested category without moving files or pushing', async () => {
    const api = fakeApi([script({ category: 'acme/linux' })]);
    await pull();
    expect(fs.existsSync(buildScriptPath(dir, 'A', 'acme/linux', 'powershell'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'scripts', 'acme', 'linux', 'A.ps1'))).toBe(true);
    const r = await push();
    expect(r.pushed + r.created + r.deleted).toBe(0);
    expect(api.calls.filter(c => c.m !== 'GET')).toHaveLength(0);
  });

  it('creates a metadata-less file in a subfolder with a "/" category', async () => {
    const api = fakeApi([]);
    await pull();
    fs.mkdirSync(path.join(dir, 'scripts', 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'a', 'b', 'New.ps1'), 'Write-Host new');
    await push();
    expect(api.scripts[0].category).toBe('a/b');
    const r = await pull();
    expect(r.deleted).toBe(0);
    expect(fs.existsSync(path.join(dir, 'scripts', 'a', 'b', 'New.ps1'))).toBe(true);
  });
});

describe('snippet push', () => {
  const snipFile = () => path.join(dir, 'snippets', 'Snip.ps1');

  it('uploads a local snippet edit', async () => {
    const api = fakeApi([], [{ id: 5, name: 'Snip', code: 'a' }]);
    await pull();
    edit(snipFile(), /^a/, 'b');
    const r = await push();
    expect(r.pushed).toBe(1);
    expect(api.snippets[0].code).toBe('b');
    const again = await push();
    expect(again.pushed).toBe(0);
  });

  it('creates a new snippet file on the API and records its id', async () => {
    const api = fakeApi([], []);
    await pull();
    fs.mkdirSync(path.join(dir, 'snippets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'snippets', 'New.ps1'), 'Write-Host snip');
    const r = await push();
    expect(r.created).toBe(1);
    expect(api.snippets[0]).toMatchObject({ name: 'New', code: 'Write-Host snip' });
    expect(fs.readFileSync(path.join(dir, 'snippets', 'New.ps1'), 'utf8')).toContain('TRMM METADATA BEGIN');
  });

  it('skips a stale snippet', async () => {
    const api = fakeApi([], [{ id: 5, name: 'Snip', code: 'a' }]);
    await pull();
    edit(snipFile(), /^a/, 'b');
    api.snippets[0].code = 'changed on server';
    const r = await push();
    expect(r.pushed).toBe(0);
    expect(r.errors.join()).toMatch(/stale/);
  });

  it('deletes a snippet removed locally', async () => {
    const api = fakeApi([], [{ id: 5, name: 'Snip', code: 'a' }]);
    await pull();
    fs.unlinkSync(snipFile());
    const r = await push();
    expect(r.deleted).toBe(1);
    expect(api.calls.some(c => c.m === 'DELETE' && c.url === '/scripts/snippets/5/')).toBe(true);
  });
});

describe('single file push', () => {
  const opts = { stripMetadata: true, staleStrategy: 'skip' as const };

  it('refuses to overwrite a script that changed on the API', async () => {
    const api = fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host mine');
    api.scripts[0].body = 'Write-Host theirs';
    const r = await pushSingleFile(API, 'k', dir, fileA(), log, opts);
    expect(r.status).toBe('stale');
    expect(api.scripts[0].body).toBe('Write-Host theirs');
  });

  it('pushes a metadata change and records meta_hash so it is not pushed twice', async () => {
    const api = fakeApi([script({ description: 'old' })]);
    await pull();
    edit(fileA(), 'description: old', 'description: new');
    expect((await pushSingleFile(API, 'k', dir, fileA(), log, opts)).status).toBe('pushed');
    expect(api.scripts[0].description).toBe('new');
    expect((await pushSingleFile(API, 'k', dir, fileA(), log, opts)).status).toBe('unchanged');
    expect((await push()).pushed).toBe(0);
  });

  it('ignores files outside the sync folder that only share its prefix', async () => {
    fakeApi([script()]);
    await pull();
    const sibling = dir + '2';
    fs.mkdirSync(path.join(sibling, 'scripts'), { recursive: true });
    const f = path.join(sibling, 'scripts', 'A.ps1');
    fs.copyFileSync(fileA(), f);
    try {
      expect((await pushSingleFile(API, 'k', dir, f, log, opts)).status).toBe('outside');
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('runs concurrent pushes of the same file one after the other', async () => {
    const api = fakeApi([script()]);
    await pull();
    edit(fileA(), 'Write-Host 1', 'Write-Host 2');
    const [a, b] = await Promise.all([
      pushSingleFile(API, 'k', dir, fileA(), log, opts),
      pushSingleFile(API, 'k', dir, fileA(), log, opts),
    ]);
    expect([a.status, b.status].sort()).toEqual(['pushed', 'unchanged']);
    expect(api.calls.filter(c => c.m === 'PUT')).toHaveLength(1);
  });
});

describe('unsafe report names', () => {
  it('keeps a report named ".." inside reports/', async () => {
    fakeApi([], [], [{
      id: 9, name: '..', template_md: 'evil', template_css: '', template_variables: '',
      type: 'markdown', depends_on: [], template_html: null,
    }]);
    await pull('api', undefined, true);
    expect(fs.existsSync(path.join(dir, 'meta.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'template.md'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'reports', 'unnamed', 'template.md'), 'utf8')).toBe('evil');
  });
});

describe('name collisions', () => {
  it('gives scripts differing only in case their own file, stable across API order', async () => {
    const api = fakeApi([script({ id: 2, name: 'foo', body: 'two' }), script({ id: 1, name: 'Foo', body: 'one' })]);
    await pull();
    const files = fs.readdirSync(path.join(dir, 'scripts')).sort();
    expect(files).toEqual(['Foo.ps1', 'foo-1.ps1']);
    expect(fs.readFileSync(path.join(dir, 'scripts', 'Foo.ps1'), 'utf8')).toMatch(/^one/);
    api.scripts.reverse();
    const r = await pull();
    expect(r.pulled + r.created + r.deleted).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'scripts', 'foo-1.ps1'), 'utf8')).toMatch(/^two/);
  });

  it('gives snippets differing only in case their own file', async () => {
    fakeApi([], [{ id: 5, name: 'Snip', code: 'a' }, { id: 6, name: 'snip', code: 'b' }]);
    await pull();
    expect(fs.readdirSync(path.join(dir, 'snippets')).sort()).toEqual(['Snip.ps1', 'snip-1.ps1']);
  });

  it('gives reports with the same folder name their own folder', async () => {
    const rep = (id: number, name: string, md: string) => ({
      id, name, template_md: md, template_css: '', template_variables: '',
      type: 'markdown', depends_on: [], template_html: null,
    });
    fakeApi([], [], [rep(7, 'Monthly v1.2', 'a'), rep(8, 'monthly v1.2', 'b')]);
    await pull('api', undefined, true);
    expect(fs.readdirSync(path.join(dir, 'reports')).sort()).toEqual(['Monthly v1.2', 'monthly v1.2-1']);
    expect(fs.readFileSync(path.join(dir, 'reports', 'monthly v1.2-1', 'template.md'), 'utf8')).toBe('b');
  });
});

describe('encodings and line endings', () => {
  it('does not push a file only because an editor added a UTF-8 BOM', async () => {
    const api = fakeApi([script()]);
    await pull();
    fs.writeFileSync(fileA(), '﻿' + fs.readFileSync(fileA(), 'utf8'));
    const r = await push();
    expect(r.pushed).toBe(0);
    expect(api.calls.filter(c => c.m === 'PUT')).toHaveLength(0);
  });

  it('does not push or conflict when the checkout uses CRLF', async () => {
    const api = fakeApi([script({ body: 'line1\nline2' })]);
    await pull();
    fs.writeFileSync(fileA(), fs.readFileSync(fileA(), 'utf8').replace(/\n/g, '\r\n'));
    expect((await push()).pushed).toBe(0);
    const onConflict = vi.fn();
    await pull('ask', onConflict);
    expect(onConflict).not.toHaveBeenCalled();
    expect(api.calls.filter(c => c.m === 'PUT')).toHaveLength(0);
  });

  it('pushes an edit in a UTF-16 file without a BOM in the body', async () => {
    const api = fakeApi([script()]);
    await pull();
    const text = fs.readFileSync(fileA(), 'utf8').replace('Write-Host 1', 'Write-Host ü');
    fs.writeFileSync(fileA(), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    const r = await push();
    expect(r.pushed).toBe(1);
    expect(api.scripts[0].body).toBe('Write-Host ü');
  });

  it('keeps CRLF when rewriting the metadata block', async () => {
    const api = fakeApi([script({ body: 'a\r\nb' })]);
    await pull();
    edit(fileA(), 'a\r\nb', 'a\r\nc');
    await push();
    const content = fs.readFileSync(fileA(), 'utf8');
    expect(content.replace(/\r\n/g, '')).not.toContain('\n');
    expect(api.scripts[0].body).toBe('a\r\nc');
  });
});

describe('report type change', () => {
  it('replaces template.md with template.html when the type changes', async () => {
    const api = fakeApi([], [], [{
      id: 7, name: 'Monthly', template_md: '# md', template_css: '', template_variables: '',
      type: 'markdown', depends_on: [], template_html: null,
    }]);
    await pull('api', undefined, true);
    api.reports[0].type = 'html';
    api.reports[0].template_md = '<h1>html</h1>';
    await pull('api', undefined, true);
    expect(fs.readdirSync(path.join(dir, 'reports', 'Monthly')).sort()).toEqual(['meta.json', 'style.css', 'template.html', 'variables.yaml']);
  });
});

describe('servers without reporting', () => {
  it('skips reports quietly when the reporting API is missing', async () => {
    const api = fakeApi([script()]);
    api.state.reportingStatus = 404;
    const r = await pull('api', undefined, true);
    expect(r.errors).toEqual([]);
    api.state.reportingStatus = 403;
    expect((await pull('api', undefined, true)).errors).toEqual([]);
  });

  it('still reports other failures', async () => {
    const api = fakeApi([script()]);
    api.state.reportingStatus = 500;
    const r = await pull('api', undefined, true);
    expect(r.errors.join()).toMatch(/Failed to fetch reports/);
  });
});
