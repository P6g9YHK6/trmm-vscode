import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return { ...actual, default: { create: vi.fn() } };
});
vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) } }));

import axios from 'axios';
import { pullGitHistory, pushGitHistory, BUNDLE_HEADER, GIT_HISTORY_SCRIPT_NAME } from '../sync/gitHistorySync';

const log = { appendLine: vi.fn(), verbose: vi.fn(), show: vi.fn() };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

// One fake API shared by every "machine"
function fakeApi() {
  const store: { id?: number; body?: string } = {};
  const client = {
    get: vi.fn(async (url: string) => {
      if (url === '/scripts/') {
        return { data: store.id ? [{ id: store.id, name: GIT_HISTORY_SCRIPT_NAME, shell: 'powershell', script_type: 'userdefined' }] : [] };
      }
      return { data: { code: store.body, filename: 'x' } };
    }),
    post: vi.fn(async (_u: string, d: any) => { store.id = 99; store.body = d.script_body; return { data: 'ok' }; }),
    put: vi.fn(async (_u: string, d: any) => { store.body = d.script_body; return { data: {} }; }),
    delete: vi.fn(),
    interceptors: { response: { use: () => {} } },
  };
  (axios.create as any).mockReturnValue(client);
  return store;
}

let dirs: string[] = [];
function repo(withCommit = true): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-hist-'));
  dirs.push(d);
  git(d, 'init', '-q');
  git(d, 'config', 'user.email', 't@example.com');
  git(d, 'config', 'user.name', 't');
  if (withCommit) commit(d, 'a.ps1', 'one');
  return d;
}
function commit(d: string, file: string, content: string) {
  fs.writeFileSync(path.join(d, file), content);
  git(d, 'add', file);
  git(d, 'commit', '-q', '-m', `edit ${file}`);
}

beforeEach(() => { dirs = []; });
afterEach(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

describe('git history sync', () => {
  it('stores a git bundle, not a tarball of .git', async () => {
    const store = fakeApi();
    await pushGitHistory('https://x', 'k', repo(), log);
    expect(store.body!.startsWith(BUNDLE_HEADER)).toBe(true);
  });

  it('adopts the API history in an empty repo without touching its config or hooks', async () => {
    fakeApi();
    const a = repo();
    git(a, 'config', 'core.hooksPath', '/tmp/evil');
    fs.writeFileSync(path.join(a, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho pwned\n');
    await pushGitHistory('https://x', 'k', a, log);

    const b = repo(false);
    git(b, 'config', 'zz.keep', 'yes');
    await pullGitHistory('https://x', 'k', b, log);
    expect(git(b, 'rev-parse', 'HEAD')).toBe(git(a, 'rev-parse', 'HEAD'));
    expect(git(b, 'config', 'zz.keep')).toBe('yes');
    expect(() => git(b, 'config', 'core.hooksPath')).toThrow();
    expect(fs.existsSync(path.join(b, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('fast-forwards without changing the working tree', async () => {
    fakeApi();
    const a = repo();
    await pushGitHistory('https://x', 'k', a, log);
    const b = repo(false);
    await pullGitHistory('https://x', 'k', b, log);
    commit(a, 'a.ps1', 'two');
    await pushGitHistory('https://x', 'k', a, log);
    fs.writeFileSync(path.join(b, 'a.ps1'), 'local working copy');
    await pullGitHistory('https://x', 'k', b, log);
    expect(git(b, 'rev-parse', 'HEAD')).toBe(git(a, 'rev-parse', 'HEAD'));
    expect(fs.readFileSync(path.join(b, 'a.ps1'), 'utf8')).toBe('local working copy');
  });

  it('leaves diverged local history alone and refuses to push over the API copy', async () => {
    const store = fakeApi();
    const a = repo();
    await pushGitHistory('https://x', 'k', a, log);
    const b = repo(false);
    await pullGitHistory('https://x', 'k', b, log);
    commit(a, 'a.ps1', 'from a');
    await pushGitHistory('https://x', 'k', a, log);
    commit(b, 'b.ps1', 'from b');
    const headB = git(b, 'rev-parse', 'HEAD');
    await pullGitHistory('https://x', 'k', b, log);
    expect(git(b, 'rev-parse', 'HEAD')).toBe(headB);
    const before = store.body;
    await pushGitHistory('https://x', 'k', b, log);
    expect(store.body).toBe(before);
  });

  it('ignores the old tarball format', async () => {
    const store = fakeApi();
    store.id = 99;
    store.body = Buffer.from('not a bundle').toString('base64');
    const b = repo();
    const head = git(b, 'rev-parse', 'HEAD');
    await pullGitHistory('https://x', 'k', b, log);
    expect(git(b, 'rev-parse', 'HEAD')).toBe(head);
  });
});
