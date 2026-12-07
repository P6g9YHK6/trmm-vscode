import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { ensureGitRepo, commitSyncChanges } from '../sync/gitSync';
import { getTmpDir } from './setup';

vi.mock('child_process');

describe('ensureGitRepo', () => {
  let syncFolder: string;

  beforeEach(() => {
    syncFolder = path.join(getTmpDir(), 'git-sync-test');
    fs.mkdirSync(syncFolder, { recursive: true });
    vi.clearAllMocks();
  });

  afterEach(() => {
    fs.rmSync(syncFolder, { recursive: true, force: true });
  });

  it('does nothing when .git already exists', () => {
    fs.mkdirSync(path.join(syncFolder, '.git'));
    ensureGitRepo(syncFolder);
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('creates git repo and .gitignore when missing', () => {
    vi.mocked(execFileSync).mockReturnValue(Buffer.from(''));
    ensureGitRepo(syncFolder);

    expect(execFileSync).toHaveBeenCalledWith('git', ['init'], expect.any(Object));
    expect(execFileSync).toHaveBeenCalledWith('git', ['add', '.gitignore'], expect.any(Object));

    const gitignore = fs.readFileSync(path.join(syncFolder, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('.trmm-manifest.json');
  });

  it('appends to existing .gitignore', () => {
    fs.writeFileSync(path.join(syncFolder, '.gitignore'), 'node_modules\n', 'utf-8');
    vi.mocked(execFileSync).mockReturnValue(Buffer.from(''));

    ensureGitRepo(syncFolder);

    const gitignore = fs.readFileSync(path.join(syncFolder, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('node_modules');
    expect(gitignore).toContain('.trmm-manifest.json');
  });

  it('does not duplicate .trmm-manifest.json in .gitignore', () => {
    fs.writeFileSync(path.join(syncFolder, '.gitignore'), '.trmm-manifest.json\n', 'utf-8');
    vi.mocked(execFileSync).mockReturnValue(Buffer.from(''));

    ensureGitRepo(syncFolder);

    const gitignore = fs.readFileSync(path.join(syncFolder, '.gitignore'), 'utf-8');
    const matches = gitignore.match(/\.trmm-manifest\.json/g);
    expect(matches).toHaveLength(1);
  });
});

describe('commitSyncChanges', () => {
  let syncFolder: string;
  const logger = { appendLine: vi.fn(), show: vi.fn(), verbose: vi.fn() };

  beforeEach(() => {
    syncFolder = path.join(getTmpDir(), 'git-commit-test');
    fs.mkdirSync(syncFolder, { recursive: true });
    fs.mkdirSync(path.join(syncFolder, 'scripts'), { recursive: true });
    vi.clearAllMocks();
  });

  afterEach(() => {
    fs.rmSync(syncFolder, { recursive: true, force: true });
  });

  it('skips commit when no changes', () => {
    vi.mocked(execFileSync).mockReturnValue(Buffer.from(''));
    commitSyncChanges(syncFolder, 'push', logger);
    expect(logger.verbose).toHaveBeenCalledWith('  No changes to commit');
  });

  // Answers git calls by subcommand, so the tests don't depend on call order
  function fakeGit(over: Record<string, (args: string[]) => string> = {}) {
    vi.mocked(execFileSync).mockImplementation(((_cmd: string, args: string[]) => {
      const sub = args.find(a => !a.startsWith('-') && !a.includes('=')) ?? '';
      if (over[sub]) return Buffer.from(over[sub](args));
      if (sub === 'diff') return Buffer.from('M\tscripts/test.ps1');
      return Buffer.from('');
    }) as any);
  }

  it('commits changes when files are staged', () => {
    fakeGit();
    commitSyncChanges(syncFolder, 'pull', logger);
    expect(logger.appendLine).toHaveBeenCalledWith(expect.stringContaining('Git committed'));
  });

  it('logs on commit failure', () => {
    fakeGit({ commit: () => { throw new Error('commit error'); } });
    commitSyncChanges(syncFolder, 'push', logger);
    expect(logger.appendLine).toHaveBeenCalledWith(expect.stringContaining('Git commit failed'));
  });

  it('carries on without history when git is not installed', () => {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
    });
    expect(() => commitSyncChanges(syncFolder, 'pull', logger)).not.toThrow();
    expect(logger.appendLine).toHaveBeenCalledWith(expect.stringContaining('git is not installed'));
  });

  it('falls back to a TRMM Sync identity when git has none', () => {
    fakeGit({ config: () => { throw new Error('exit 1'); } });
    commitSyncChanges(syncFolder, 'pull', logger);
    const commits = vi.mocked(execFileSync).mock.calls.filter(c => (c[1] as string[]).includes('commit'));
    expect(commits.length).toBeGreaterThan(0);
    for (const c of commits) expect(c[1]).toEqual(expect.arrayContaining(['-c', 'user.name=TRMM Sync']));
  });

  it('keeps the configured identity when there is one', () => {
    fakeGit({ config: () => 'me@example.com' });
    commitSyncChanges(syncFolder, 'pull', logger);
    const commits = vi.mocked(execFileSync).mock.calls.filter(c => (c[1] as string[]).includes('commit'));
    for (const c of commits) expect(c[1]).not.toContain('user.name=TRMM Sync');
  });
});
