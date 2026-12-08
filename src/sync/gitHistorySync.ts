import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { TrmmApi } from '../api/trmmApi';
import { AxiosError } from 'axios';
import { Logger, toErrorMessage } from '../logger';
import { isGitMissing } from './gitSync';

export const GIT_HISTORY_SCRIPT_NAME = '__git_history__';

// History is stored as a git bundle: commits and refs only, never config or hooks.
// Older versions stored a tarball of the whole .git folder, which is ignored.
export const BUNDLE_HEADER = 'TRMM-GIT-BUNDLE-V1\n';

// The history is stored as a script body. A 20 MB body got uWSGI workers OOM-killed on a
// 2 GB TRMM server, so stay well below that
export const MAX_HISTORY_BODY_BYTES = 5 * 1024 * 1024;

// Local ref that holds the history last downloaded from the API
export const HISTORY_REF = 'refs/trmm/history';

function git(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  } catch (e: unknown) {
    if (isGitMissing(e)) throw new GitMissingError();
    throw e;
  }
}

class GitMissingError extends Error {
  constructor() { super('git is not installed; git history sync needs it'); }
}

// For git calls whose failure is an answer (not an ancestor, no HEAD yet), but never
// for git itself being unavailable
function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch (e: unknown) {
    if (e instanceof GitMissingError) throw e;
    return null;
  }
}

// A repo whose only commit is the one ensureGitRepo makes has no history worth keeping
function isInitialOnly(cwd: string): boolean {
  return tryGit(cwd, ['rev-list', '--count', 'HEAD']) === '1'
    && tryGit(cwd, ['log', '-1', '--format=%s']) === 'initial sync folder';
}

function isAncestor(cwd: string, a: string, b: string): boolean {
  return tryGit(cwd, ['merge-base', '--is-ancestor', a, b]) !== null;
}

// Fetches the bundle stored on the API into HISTORY_REF. Returns false when there is
// nothing usable (no script, legacy tarball, or an invalid bundle).
async function fetchApiHistory(
  api: TrmmApi,
  syncFolder: string,
  outputChannel: Logger,
): Promise<{ scriptId?: number; fetched: boolean }> {
  const scripts = await api.fetchScripts();
  const gitScript = scripts.find(s => s.name === GIT_HISTORY_SCRIPT_NAME);
  if (!gitScript) return { fetched: false };

  const body = (await api.downloadScript(gitScript.id)).code;
  if (!body.startsWith(BUNDLE_HEADER)) {
    outputChannel.appendLine('  ⚠️ Git history on the API uses the old format; ignored, it will be replaced on the next push');
    return { scriptId: gitScript.id, fetched: false };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-git-'));
  try {
    const bundlePath = path.join(tmpDir, 'history.bundle');
    fs.writeFileSync(bundlePath, Buffer.from(body.slice(BUNDLE_HEADER.length), 'base64'));
    // fsck: a bundle from the API is untrusted input
    git(syncFolder, ['-c', 'transfer.fsckObjects=true', 'fetch', '--quiet', '--no-tags', bundlePath, `+HEAD:${HISTORY_REF}`]);
    return { scriptId: gitScript.id, fetched: true };
  } catch (e: unknown) {
    outputChannel.appendLine(`  ⚠️ Could not read git history from the API: ${toErrorMessage(e)}`);
    return { scriptId: gitScript.id, fetched: false };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function pullGitHistory(
  apiUrl: string,
  apiKey: string,
  syncFolder: string,
  outputChannel: Logger,
): Promise<void> {
  const api = new TrmmApi(apiUrl, apiKey);
  outputChannel.appendLine('\n----- Git History -----');

  if (!fs.existsSync(path.join(syncFolder, '.git'))) {
    // Init without the usual first commit so the API history can be adopted as is
    git(syncFolder, ['init', '--quiet']);
    const gitignorePath = path.join(syncFolder, '.gitignore');
    if (!fs.existsSync(gitignorePath)) fs.writeFileSync(gitignorePath, '.trmm-manifest.json\n', 'utf-8');
  }
  const { fetched } = await fetchApiHistory(api, syncFolder, outputChannel);
  if (!fetched) {
    outputChannel.appendLine('  ⏭️ No git history on API');
    return;
  }

  let localHead = tryGit(syncFolder, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (localHead && isInitialOnly(syncFolder)) localHead = null;
  const remoteHead = git(syncFolder, ['rev-parse', HISTORY_REF]);

  if (localHead && isAncestor(syncFolder, remoteHead, localHead)) {
    outputChannel.appendLine('  ✅ Git history already up to date');
    return;
  }
  if (localHead && !isAncestor(syncFolder, localHead, remoteHead)) {
    outputChannel.appendLine(`  ⚠️ Local git history and the API history have diverged; left untouched (API copy is in ${HISTORY_REF})`);
    return;
  }

  // Fast-forward HEAD and index only; the working tree is whatever pull just wrote
  if (localHead) {
    git(syncFolder, ['reset', '--quiet', '--mixed', remoteHead]);
  } else {
    git(syncFolder, ['update-ref', 'HEAD', remoteHead]);
    git(syncFolder, ['reset', '--quiet', '--mixed']);
  }
  outputChannel.appendLine('  ✅ Git history updated from API');
}

export async function pushGitHistory(
  apiUrl: string,
  apiKey: string,
  syncFolder: string,
  outputChannel: Logger,
): Promise<void> {
  if (!fs.existsSync(path.join(syncFolder, '.git'))) {
    outputChannel.appendLine('  ⏭️ No .git directory to push');
    return;
  }

  outputChannel.appendLine('\n----- Git History -----');

  const localHead = tryGit(syncFolder, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (!localHead) {
    outputChannel.appendLine('  ⏭️ No commits to push');
    return;
  }

  const api = new TrmmApi(apiUrl, apiKey);
  const { scriptId, fetched } = await fetchApiHistory(api, syncFolder, outputChannel);
  if (fetched) {
    const remoteHead = git(syncFolder, ['rev-parse', HISTORY_REF]);
    if (remoteHead === localHead) {
      outputChannel.appendLine('  ✅ Git history already up to date');
      return;
    }
    if (!isAncestor(syncFolder, remoteHead, localHead)) {
      // Never drop commits another machine pushed
      outputChannel.appendLine('  ⚠️ API git history has commits this folder does not; pull first. History not pushed');
      return;
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-git-'));
  let bodySize = 0;
  try {
    const bundlePath = path.join(tmpDir, 'history.bundle');
    git(syncFolder, ['bundle', 'create', '--quiet', bundlePath, 'HEAD']);
    const body = BUNDLE_HEADER + fs.readFileSync(bundlePath).toString('base64');
    bodySize = body.length;
    if (bodySize > MAX_HISTORY_BODY_BYTES) {
      throw new Error(`git history is ${(bodySize / 1048576).toFixed(1)} MB, above the ${MAX_HISTORY_BODY_BYTES / 1048576} MB limit for storing it on the TRMM server (large script bodies can exhaust its memory). Remove large files from the sync folder history or turn off trmm.enableGitHistory`);
    }

    const scriptPayload = {
      name: GIT_HISTORY_SCRIPT_NAME,
      description: 'Git history of the TRMM VS Code sync folder (git bundle). Not a runnable script.',
      shell: 'powershell',
      category: '',
      script_body: body,
      args: [],
      env_vars: [],
      default_timeout: 0,
      run_as_user: false,
      syntax: '',
      favorite: false,
      hidden: true,
      supported_platforms: [],
    };

    if (scriptId !== undefined) {
      await api.updateScript(scriptId, scriptPayload);
      outputChannel.appendLine('  📤 Git history pushed');
    } else {
      await api.createScript(scriptPayload);
      outputChannel.appendLine('  ✅ Git history script created');
    }
    git(syncFolder, ['update-ref', HISTORY_REF, localHead]);
  } catch (e: unknown) {
    const status = e instanceof AxiosError ? e.response?.status : undefined;
    const tooBig = status === 413 || (status === 400 && /exceed|too large|too big/i.test(JSON.stringify(e instanceof AxiosError ? e.response?.data : '')));
    const err = tooBig
      ? new Error(`git history is too large for this server's request size limit (${Math.round(bodySize / 1048576)} MB); turn off trmm.enableGitHistory or raise the limit`)
      : e;
    outputChannel.appendLine(`  ❌ Git history push failed: ${toErrorMessage(err)}`);
    throw err;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
