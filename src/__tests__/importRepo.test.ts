import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) } }));

import { importRepoContents, resolveImportDir } from '../sync/importRepo';
import { parseMetadata } from '../sync/metadata';

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-imp-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('resolveImportDir', () => {
  it('rejects a subfolder that points outside the clone', () => {
    const clone = tmp();
    expect(resolveImportDir(clone, '../')).toBeNull();
    expect(resolveImportDir(clone, '../../etc')).toBeNull();
  });

  it('returns the clone root or an existing subfolder', () => {
    const clone = tmp();
    fs.mkdirSync(path.join(clone, 'scripts'));
    expect(resolveImportDir(clone, '')).toBe(clone);
    expect(resolveImportDir(clone, 'scripts/')).toBe(path.join(clone, 'scripts'));
    expect(resolveImportDir(clone, 'missing')).toBeNull();
  });
});

describe('importRepoContents', () => {
  it('namespaces scripts under org/subfolder and keeps their metadata', () => {
    const src = tmp();
    const sync = tmp();
    fs.mkdirSync(path.join(src, 'linux'));
    fs.writeFileSync(path.join(src, 'linux', 'ping.sh'), 'ping -c1 host');
    const r = importRepoContents(src, sync, 'acme');
    expect(r.imported).toEqual(['ping']);
    const dest = path.join(sync, 'scripts', 'acme', 'linux', 'ping.sh');
    const parsed = parseMetadata(fs.readFileSync(dest, 'utf8'), 'shell')!;
    expect(parsed.metadata.category).toBe('acme/linux');
    expect(parsed.code).toBe('ping -c1 host');
  });
});

describe('importRepoContents edge cases', () => {
  it('ignores symlinks so a repo cannot pull in files from outside the clone', () => {
    const src = tmp();
    const sync = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(outside, 'secret.ps1'), 'secret');
    fs.symlinkSync(path.join(outside, 'secret.ps1'), path.join(src, 'link.ps1'));
    fs.symlinkSync(outside, path.join(src, 'linkdir'), 'dir');
    fs.writeFileSync(path.join(src, 'real.ps1'), 'real');
    const r = importRepoContents(src, sync, 'acme');
    expect(r.imported).toEqual(['real']);
  });

  it('imports report folders without carrying over ids from another server', () => {
    const src = tmp();
    const sync = tmp();
    const rd = path.join(src, 'reports', 'Monthly');
    fs.mkdirSync(rd, { recursive: true });
    fs.writeFileSync(path.join(rd, 'meta.json'), JSON.stringify({ name: 'Monthly', type: 'html', depends_on: [], template_html: null, ids: { deadbeef: 12 }, code_hash: 'x' }));
    fs.writeFileSync(path.join(rd, 'template.html'), '<h1>x</h1>');
    fs.writeFileSync(path.join(rd, 'style.css'), 'h1{}');
    const r = importRepoContents(src, sync, 'acme');
    expect(r.imported).toEqual(['reports/Monthly']);
    const meta = JSON.parse(fs.readFileSync(path.join(sync, 'reports', 'Monthly', 'meta.json'), 'utf8'));
    expect(meta.ids).toEqual({});
    expect(fs.readFileSync(path.join(sync, 'reports', 'Monthly', 'template.html'), 'utf8')).toBe('<h1>x</h1>');
  });
});

describe('cloneRepo', () => {
  it('turns off git credential prompts for non-interactive use', async () => {
    const execFileSync = vi.fn(() => Buffer.from(''));
    vi.resetModules();
    vi.doMock('child_process', async () => ({ ...(await vi.importActual<object>('child_process')), execFileSync }));
    try {
      const { cloneRepo } = await import('../sync/importRepo');
      cloneRepo('https://github.com/a/b.git', '/tmp/x', false);
      expect((execFileSync.mock.calls[0] as any)[2].env.GIT_TERMINAL_PROMPT).toBe('0');
      cloneRepo('https://github.com/a/b.git', '/tmp/x');
      expect((execFileSync.mock.calls[1] as any)[2].env.GIT_TERMINAL_PROMPT).toBeUndefined();
    } finally {
      vi.doUnmock('child_process');
      vi.resetModules();
    }
  });
});
