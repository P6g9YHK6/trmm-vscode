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
