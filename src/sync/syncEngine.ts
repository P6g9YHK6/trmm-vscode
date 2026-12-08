import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { TrmmApi, ScriptHeader, ScriptDownload, SnippetHeader } from '../api/trmmApi';
import { parseMetadata, parseBlockCommentMetadata, buildFileContent, buildSnippetFileContent, ScriptMetadata, computeMetaHash, hasMetadataMarker } from './metadata';
import { codeHash, hashUrl } from './hash';
import { readText } from '../utils/text';
import { buildScriptPath, sanitizeName, inferShell, isScriptFile, categoryFromRelDir, PathAllocator } from '../utils/pathBuilder';
import { getConfig } from '../utils/config';
import { Logger, toErrorMessage } from '../logger';
import { AxiosError } from 'axios';
import { commitSyncChanges } from './gitSync';
import {
  pullReportsFromApi,
  pushReportsToApi,
  deleteReportFromApi,
  scanReportManifest,
  ReportManifestEntry,
} from './reportSync';
import { pullGitHistory, pushGitHistory } from './gitHistorySync';

export interface SyncManifestEntry {
  id: number;
  type: 'script' | 'snippet' | 'report';
  shell?: string;
  folder?: string;
}

export interface SyncManifest {
  version: number;
  // hashUrl of the API the ids belong to; missing in manifests written by older versions
  api?: string;
  files: Record<string, SyncManifestEntry>;
}

function manifestPath(syncFolder: string): string {
  return path.join(syncFolder, '.trmm-manifest.json');
}

export function loadManifest(syncFolder: string): SyncManifest {
  try {
    const raw = fs.readFileSync(manifestPath(syncFolder), 'utf-8');
    return JSON.parse(raw);
  } catch {
    return { version: 1, files: {} };
  }
}

type ManifestHealth = 'ok' | 'missing' | 'corrupted';

function checkManifestHealth(syncFolder: string): ManifestHealth {
  const mp = manifestPath(syncFolder);
  try {
    JSON.parse(fs.readFileSync(mp, 'utf-8'));
    return 'ok';
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return 'missing';
    return 'corrupted';
  }
}

function saveManifest(syncFolder: string, manifest: SyncManifest): void {
  writeFile(manifestPath(syncFolder), JSON.stringify(manifest, null, 2));
}

function rebuildManifestFromDisk(syncFolder: string, apiUrl: string): SyncManifest {
  const manifest: SyncManifest = { version: 1, api: hashUrl(apiUrl), files: {} };
  for (const subdir of ['scripts', 'snippets']) {
    const dir = path.join(syncFolder, subdir);
    if (!fs.existsSync(dir)) continue;
    const files = findFiles(dir);
    for (const filePath of files) {
      const relPath = path.relative(syncFolder, filePath);
      const content = readFile(filePath);
      if (!content) continue;
      const shell = inferShell(filePath);
      const parsed = tryParseMetadata(content, shell);
      if (parsed) {
        const id = parsed.metadata.ids[hashUrl(apiUrl)];
        if (id !== undefined) {
          const type = subdir === 'snippets' ? 'snippet' : 'script';
          manifest.files[relPath] = { id, type, shell };
        }
      }
    }
  }
  return manifest;
}

export interface SyncResult {
  pulled: number;
  pushed: number;
  created: number;
  deleted: number;
  skipped: number;
  errors: string[];
}

export type ConflictResolver = (filePath: string, direction: 'pull' | 'push', localContent?: string, apiContent?: string) => Promise<'local' | 'api' | 'local-all' | 'api-all'>;

export type ConfirmMutation = (type: 'create' | 'update' | 'delete', description: string) => Promise<boolean>;

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function readFile(p: string): string | null {
  return readText(p);
}

function writeFile(p: string, content: string): void {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, content, 'utf-8');
}

function deleteFile(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch { /* ok */ }
}

function removeEmptyDirs(dir: string): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      removeEmptyDirs(path.join(dir, entry.name));
    }
  }
  if (fs.readdirSync(dir).length === 0) {
    try { fs.rmdirSync(dir); } catch { /* ok */ }
  }
}

function tryParseMetadata(content: string, shell: string): { code: string; metadata: ScriptMetadata } | null {
  if (shell === 'powershell' || shell === 'python' || shell === 'deno') {
    const blockParsed = parseBlockCommentMetadata(content);
    if (blockParsed) return blockParsed;
  }
  return parseMetadata(content, shell);
}

// The API body is compared against code_hash, which is always taken from the code part of a
// local file. Trailing whitespace is trimmed and a metadata block uploaded with
// stripMetadata=false is removed so both sides hash the same text.
export function normalizeApiCode(code: string, shell: string): string {
  const parsed = tryParseMetadata(code, shell);
  return (parsed ? parsed.code : code).trimEnd();
}

function metadataFromHeader(header: ScriptHeader, codeHash: string, ids: Record<string, number>): ScriptMetadata {
  return {
    name: header.name,
    description: header.description || '',
    shell: header.shell,
    category: header.category || '',
    supported_platforms: header.supported_platforms || [],
    args: header.args || [],
    env_vars: header.env_vars || [],
    default_timeout: header.default_timeout || 90,
    run_as_user: header.run_as_user || false,
    syntax: header.syntax || '',
    favorite: header.favorite || false,
    hidden: header.hidden || false,
    code_hash: codeHash,
    meta_hash: '',
    ids,
  };
}

export async function pullFromApi(
  apiUrl: string,
  apiKey: string,
  syncFolder: string,
  outputChannel: Logger,
  strategy: 'ask' | 'local' | 'api',
  onConflict?: ConflictResolver,
  enableScripts?: boolean,
  enableReports?: boolean,
  enableGitHistory?: boolean,
): Promise<SyncResult> {
  const result: SyncResult = { pulled: 0, pushed: 0, created: 0, deleted: 0, skipped: 0, errors: [] };
  const api = new TrmmApi(apiUrl, apiKey);
  const scriptsDir = path.join(syncFolder, 'scripts');
  const snippetsDir = path.join(syncFolder, 'snippets');

  ensureDir(scriptsDir);
  ensureDir(snippetsDir);

  const keptFiles = new Set<string>();
  let scriptsFetched = false;
  const prePullManifest = loadManifest(syncFolder);
  const knownFiles = new Set<string>();
  for (const relPath of Object.keys(prePullManifest.files)) {
    knownFiles.add(path.join(syncFolder, relPath));
  }

  if (enableScripts !== false) {
  outputChannel.appendLine('\n===== Pull: Fetching Scripts =====');
  outputChannel.verbose(`GET ${api.apiUrl}/scripts/?showHiddenScripts=true`);

  let apiScripts: ScriptHeader[] = [];
  try {
    apiScripts = await api.fetchScripts();
    apiScripts = apiScripts.filter(s => s.name !== '__git_history__');
    outputChannel.verbose(`Found ${apiScripts.length} scripts on API`);
    scriptsFetched = true;
  } catch (e: unknown) {
    const msg = toErrorMessage(e);
    result.errors.push(`Failed to fetch scripts: ${msg}`);
    outputChannel.appendLine(`❌ ${msg}`);
    if (e instanceof AxiosError && e.response) {
      outputChannel.verbose(`HTTP ${e.response.status}: ${JSON.stringify(e.response.data).slice(0, 500)}`);
    }
    outputChannel.verbose('Check that your API URL and key are correct.');
  }

  if (scriptsFetched) {
  const scriptPaths = new PathAllocator();
  apiScripts.sort((a, b) => a.id - b.id);
  for (const s of apiScripts) {
    try {
      const wanted = buildScriptPath(syncFolder, s.name, s.category, s.shell);
      const filePath = scriptPaths.claim(wanted);
      if (filePath !== wanted) {
        outputChannel.appendLine(`  ⚠️ Name collision resolved: ${s.name} → ${path.basename(filePath)}`);
      }
      keptFiles.add(filePath);

      let download: ScriptDownload;
      try {
        download = await api.downloadScript(s.id);
      } catch (e: unknown) {
        const msg = toErrorMessage(e);
        result.errors.push(`Failed to download script #${s.id} (${s.name}): ${msg}`);
        outputChannel.appendLine(`  ⚠️ Skipping #${s.id} ${s.name}: download failed`);
        continue;
      }

      const newCode = normalizeApiCode(download.code, s.shell);
      const existing = readFile(filePath);
      const newHash = codeHash(newCode);
      const existingParsed = existing ? tryParseMetadata(existing, s.shell) : null;
      const existingIds = existingParsed?.metadata.ids || {};
      const apiMeta = metadataFromHeader(s, newHash, { ...existingIds, [hashUrl(apiUrl)]: s.id });
      apiMeta.meta_hash = computeMetaHash(apiMeta);
      const apiContent = buildFileContent(newCode, apiMeta);

      if (existing !== null) {
        if (apiContent === existing) {
          result.skipped++;
        } else if (existingParsed) {
          const localMeta = existingParsed.metadata;
          const localCodeHash = codeHash(existingParsed.code);
          const localMetaHash = computeMetaHash(localMeta);
          // Files written before meta_hash existed: treat their metadata as the baseline
          const baseMetaHash = localMeta.meta_hash || localMetaHash;
          const localChanged = localCodeHash !== localMeta.code_hash || localMetaHash !== baseMetaHash;
          const apiChanged = newHash !== localMeta.code_hash || apiMeta.meta_hash !== baseMetaHash;
          const converged = localCodeHash === newHash && localMetaHash === apiMeta.meta_hash;

          if (!localChanged || converged) {
            writeFile(filePath, apiContent);
            if (apiChanged) {
              result.pulled++;
              outputChannel.appendLine(`  📥 Updated: ${s.category}/${s.name}`);
            } else {
              result.skipped++;
              outputChannel.verbose(`  📋 Normalized metadata format: ${s.category}/${s.name}`);
            }
          } else if (!apiChanged) {
            result.skipped++;
            outputChannel.appendLine(`  ✏️ Local changes kept (not pushed yet): ${s.category}/${s.name}`);
          } else {
            const action = await resolveConflict(filePath, 'pull', strategy, onConflict, existing, apiContent);
            if (action === 'api-all' || action === 'local-all') {
              strategy = action === 'api-all' ? 'api' : 'local';
            }
            if (action === 'api' || action === 'api-all') {
              writeFile(filePath, apiContent);
              result.pulled++;
              outputChannel.appendLine(`  📥 Overwrote local (API won): ${s.category}/${s.name}`);
            } else {
              result.skipped++;
              outputChannel.appendLine(`  ⏭️ Kept local: ${s.category}/${s.name}`);
            }
          }
        } else if (existing.trimEnd() === newCode) {
          writeFile(filePath, apiContent);
          result.pulled++;
          outputChannel.appendLine(`  📥 Added metadata to existing file: ${s.category}/${s.name}`);
        } else {
          // Unparsable or metadata-less file with different code: never overwrite silently
          const action = await resolveConflict(filePath, 'pull', strategy, onConflict, existing, apiContent);
          if (action === 'api-all' || action === 'local-all') {
            strategy = action === 'api-all' ? 'api' : 'local';
          }
          if (action === 'api' || action === 'api-all') {
            writeFile(filePath, apiContent);
            result.pulled++;
            outputChannel.appendLine(`  📥 Overwrote local (API won): ${s.category}/${s.name}`);
          } else {
            result.skipped++;
            outputChannel.appendLine(`  ⏭️ Kept local: ${s.category}/${s.name}`);
          }
        }
      } else {
        writeFile(filePath, apiContent);
        result.pulled++;
        result.created++;
        outputChannel.appendLine(`  📄 Created: ${s.category}/${s.name}`);
      }
    } catch (e: unknown) {
      const msg = toErrorMessage(e);
      result.errors.push(`Error processing script ${s.name}: ${msg}`);
      outputChannel.appendLine(`  ❌ Error: ${msg}`);
    }
  }
  }
  }

  if (enableScripts !== false) {
    outputChannel.appendLine('\n----- Pull: Snippets -----');

    let apiSnippets: SnippetHeader[] = [];
    let snippetsFetched = false;
    try {
      apiSnippets = await api.fetchSnippets();
      snippetsFetched = true;
      outputChannel.verbose(`Found ${apiSnippets.length} snippets on API`);
    } catch (e: unknown) {
      result.errors.push(`Failed to fetch snippets: ${toErrorMessage(e)}`);
    }

    apiSnippets.sort((a, b) => a.id - b.id);
    const snippetPaths = new PathAllocator();
    const snippetFile = new Map(apiSnippets.map(sn => [sn.id, snippetPaths.claim(path.join(snippetsDir, `${sanitizeName(sn.name)}.ps1`))]));
    for (const sn of apiSnippets) {
      try {
        const filePath = snippetFile.get(sn.id)!;
        keptFiles.add(filePath);

        const newCode = sn.code.trimEnd();
        const existing = readFile(filePath);

        if (existing !== null) {
          const parsed = tryParseMetadata(existing, 'powershell');
          if (parsed) {
            const existingHash = codeHash(parsed.code);
            const newHash = codeHash(newCode);
            const localChanged = existingHash !== parsed.metadata.code_hash;
            const apiChanged = newHash !== parsed.metadata.code_hash;

            if (!localChanged && apiChanged) {
              writeFile(filePath, buildSnippetFileContent(newCode, {
                ...parsed.metadata,
                code_hash: newHash,
                ids: { ...parsed.metadata.ids, [hashUrl(apiUrl)]: sn.id },
              }));
              result.pulled++;
              outputChannel.appendLine(`  📥 Updated snippet: ${sn.name}`);
            } else if (localChanged && apiChanged && existingHash !== newHash) {
              const action = await resolveConflict(filePath, 'pull', strategy, onConflict, existing, newCode);
              if (action === 'api-all' || action === 'local-all') {
                strategy = action === 'api-all' ? 'api' : 'local';
              }
              if (action === 'api' || action === 'api-all') {
                writeFile(filePath, buildSnippetFileContent(newCode, {
                  ...parsed.metadata,
                  code_hash: newHash,
                  ids: { ...parsed.metadata.ids, [hashUrl(apiUrl)]: sn.id },
                }));
                result.pulled++;
              } else {
                result.skipped++;
              }
            } else {
              result.skipped++;
            }
          } else {
            const newMeta: ScriptMetadata = {
              name: sn.name, description: '', shell: 'powershell',
              code_hash: codeHash(newCode), ids: { [hashUrl(apiUrl)]: sn.id },
              category: '', supported_platforms: [], args: [], env_vars: [],
              default_timeout: 90, run_as_user: false, syntax: '',
              favorite: false, hidden: false,
            };
            newMeta.meta_hash = computeMetaHash(newMeta);
            writeFile(filePath, buildSnippetFileContent(newCode, newMeta));
            result.pulled++;
          }
        } else {
          const newMeta: ScriptMetadata = {
            name: sn.name, description: '', shell: 'powershell',
            code_hash: codeHash(newCode), ids: { [hashUrl(apiUrl)]: sn.id },
            category: '', supported_platforms: [], args: [], env_vars: [],
            default_timeout: 90, run_as_user: false, syntax: '',
            favorite: false, hidden: false,
          };
          newMeta.meta_hash = computeMetaHash(newMeta);
          writeFile(filePath, buildSnippetFileContent(newCode, newMeta));
          result.pulled++;
          result.created++;
          outputChannel.appendLine(`  📄 Created snippet: ${sn.name}`);
        }
      } catch (e: unknown) {
        result.errors.push(`Error processing snippet ${sn.name}: ${toErrorMessage(e)}`);
      }
    }

    if (scriptsFetched) {
      const deleted = cleanObsoleteFiles(scriptsDir, keptFiles, outputChannel, knownFiles);
      result.deleted += deleted;
    }

    if (snippetsFetched) {
      const snippetsKept = new Set<string>();
      for (const filePath of snippetFile.values()) snippetsKept.add(filePath);
      result.deleted += cleanObsoleteFiles(snippetsDir, snippetsKept, outputChannel, knownFiles);
    }

    if (scriptsFetched) {
      removeEmptyDirs(scriptsDir);
    }
    removeEmptyDirs(snippetsDir);
  }

  if (enableReports !== false) {
    const reportResult = await pullReportsFromApi(apiUrl, apiKey, syncFolder, outputChannel,
      async (folder, localContent, apiContent) => {
        const action = await resolveConflict(folder, 'pull', strategy, onConflict, localContent, apiContent);
        if (action === 'api-all' || action === 'local-all') {
          strategy = action === 'api-all' ? 'api' : 'local';
        }
        return action === 'api' || action === 'api-all' ? 'api' : 'local';
      });
    result.pulled += reportResult.pulled;
    result.created += reportResult.created;
    result.deleted += reportResult.deleted;
    result.skipped += reportResult.skipped;
    result.errors.push(...reportResult.errors);
  }

  const manifest = rebuildManifestFromDisk(syncFolder, apiUrl);

  if (enableReports !== false) {
    const reportManifestNew = scanReportManifest(syncFolder, apiUrl);
    for (const [relPath, entry] of Object.entries(reportManifestNew)) {
      manifest.files[relPath] = { id: entry.id, type: 'report', folder: entry.folder };
    }
  }

  saveManifest(syncFolder, manifest);
  outputChannel.verbose(`  📋 Synced ${Object.keys(manifest.files).length} files in manifest`);

  if (enableGitHistory) {
    try {
      await pullGitHistory(apiUrl, apiKey, syncFolder, outputChannel);
    } catch (e: unknown) {
      result.errors.push(`Git history pull failed: ${toErrorMessage(e)}`);
    }
  }

  commitSyncChanges(syncFolder, 'pull', outputChannel);

  outputChannel.appendLine(`\n📊 Pull complete: ${result.pulled} updated, ${result.created} new, ${result.deleted} removed, ${result.skipped} skipped`);
  if (result.errors.length > 0) {
    outputChannel.appendLine(`⚠️ ${result.errors.length} errors`);
    for (const err of result.errors) {
      outputChannel.appendLine(`  ❌ ${err}`);
    }
  }

  return result;
}

export function isInsideFolder(folder: string, filePath: string): boolean {
  const rel = path.relative(folder, filePath);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export type SingleFileStatus = 'pushed' | 'unchanged' | 'stale' | 'no-metadata' | 'no-id' | 'outside' | 'error';

const singleFileQueue = new Map<string, Promise<unknown>>();

// Pushes one script file (Push Current File and auto-push on save). Runs one push at a
// time per file and applies the same staleness rules as a full push.
export function pushSingleFile(
  apiUrl: string,
  apiKey: string,
  syncFolder: string,
  filePath: string,
  outputChannel: Logger,
  options: { stripMetadata: boolean; staleStrategy: 'skip' | 'overwrite' },
): Promise<{ status: SingleFileStatus; message: string }> {
  const previous = singleFileQueue.get(filePath) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() =>
    pushSingleFileNow(apiUrl, apiKey, syncFolder, filePath, outputChannel, options));
  singleFileQueue.set(filePath, run);
  void run.finally(() => {
    if (singleFileQueue.get(filePath) === run) singleFileQueue.delete(filePath);
  }).catch(() => undefined);
  return run;
}

async function pushSingleFileNow(
  apiUrl: string,
  apiKey: string,
  syncFolder: string,
  filePath: string,
  outputChannel: Logger,
  options: { stripMetadata: boolean; staleStrategy: 'skip' | 'overwrite' },
): Promise<{ status: SingleFileStatus; message: string }> {
  const relPath = path.relative(syncFolder, filePath);
  if (!isInsideFolder(path.join(syncFolder, 'scripts'), filePath)) {
    return { status: 'outside', message: `${filePath} is not inside ${path.join(syncFolder, 'scripts')}` };
  }
  const content = readFile(filePath);
  const parsed = content ? tryParseMetadata(content, inferShell(filePath)) : null;
  if (!content || !parsed) return { status: 'no-metadata', message: 'No TRMM metadata found in this file. Use "TRMM: Push All" to create it on the API.' };

  const existingId = parsed.metadata.ids[hashUrl(apiUrl)];
  if (existingId === undefined) return { status: 'no-id', message: 'No API ID for this instance. Use "TRMM: Push All" to create it.' };

  const currentHash = codeHash(parsed.code);
  const currentMetaHash = computeMetaHash(parsed.metadata);
  if (currentHash === parsed.metadata.code_hash && currentMetaHash === (parsed.metadata.meta_hash || '')) {
    return { status: 'unchanged', message: `${relPath} has no changes to push` };
  }

  try {
    const api = new TrmmApi(apiUrl, apiKey);
    const current = await api.downloadScript(existingId);
    if (codeHash(normalizeApiCode(current.code, parsed.metadata.shell)) !== parsed.metadata.code_hash
        && options.staleStrategy === 'skip') {
      outputChannel.appendLine(`  ⏭️ Skipped (stale): ${relPath}`);
      return { status: 'stale', message: `${relPath} changed on the API since the last pull. Pull first.` };
    }

    await api.updateScript(existingId, {
      name: parsed.metadata.name,
      description: parsed.metadata.description,
      shell: parsed.metadata.shell,
      category: parsed.metadata.category,
      script_body: options.stripMetadata ? parsed.code : content,
      args: parsed.metadata.args,
      env_vars: parsed.metadata.env_vars,
      default_timeout: parsed.metadata.default_timeout,
      run_as_user: parsed.metadata.run_as_user,
      syntax: parsed.metadata.syntax,
      favorite: parsed.metadata.favorite,
      hidden: parsed.metadata.hidden,
      supported_platforms: parsed.metadata.supported_platforms,
    });
    parsed.metadata.code_hash = currentHash;
    parsed.metadata.meta_hash = currentMetaHash;
    writeFile(filePath, buildFileContent(parsed.code, parsed.metadata));
    outputChannel.appendLine(`  ✅ Pushed: ${relPath}`);
    return { status: 'pushed', message: `Pushed ${relPath}` };
  } catch (e: unknown) {
    const msg = toErrorMessage(e);
    outputChannel.appendLine(`  ❌ ${relPath}: ${msg}`);
    return { status: 'error', message: msg };
  }
}

export async function pushToApi(
  apiUrl: string,
  apiKey: string,
  syncFolder: string,
  outputChannel: Logger,
  _strategy: 'ask' | 'local' | 'api',
  _onConflict?: ConflictResolver,
  confirmMutation?: ConfirmMutation,
  staleStrategy?: 'overwrite' | 'skip',
  enableScripts?: boolean,
  enableReports?: boolean,
  enableGitHistory?: boolean,
  stripMetadata: boolean = getConfig().stripMetadata !== false,
): Promise<SyncResult> {
  const result: SyncResult = { pulled: 0, pushed: 0, created: 0, deleted: 0, skipped: 0, errors: [] };
  const api = new TrmmApi(apiUrl, apiKey);
  const scriptsDir = path.join(syncFolder, 'scripts');

  // Check manifest health — missing or corrupted requires user guidance
  const manifestHealth = checkManifestHealth(syncFolder);
  if (manifestHealth !== 'ok') {
    const choice = await vscode.window.showWarningMessage(
      `TRMM manifest (.trmm-manifest.json) is ${manifestHealth === 'missing' ? 'missing' : 'corrupted'}. ` +
      'The manifest tracks which local files map to which API IDs. Without it, ' +
      'the extension cannot tell if a file has already been uploaded to the API, ' +
      'which can create duplicate scripts.',
      { modal: true, detail: manifestHealth === 'missing'
        ? 'Rebuild from local: Scans files on disk and uses embedded metadata (ids field) to reconstruct the manifest. Requires valid metadata in your script files. No API calls.'
        : 'Rebuild from API: Re-downloads all scripts from the API, overwriting local files. Use if local metadata is also unreliable.'
      },
      'Rebuild from local',
      'Rebuild from API',
    );
    if (choice === 'Rebuild from local') {
      outputChannel.appendLine('  🔄 Rebuilding manifest from local files...');
    } else if (choice === 'Rebuild from API') {
      outputChannel.appendLine('  ⏭️ Push cancelled — rebuild manifest by running pull first');
      return result;
    } else {
      outputChannel.appendLine('  ⏭️ Push cancelled by user');
      return result;
    }
  }

  let manifest = loadManifest(syncFolder);
  if (manifestHealth === 'ok' && manifest.api && manifest.api !== hashUrl(apiUrl)) {
    result.errors.push('This sync folder was last synced with a different API URL. Run pull first so ids are matched, otherwise every script would be created again.');
    outputChannel.appendLine(`  ❌ ${result.errors[0]}`);
    return result;
  }
  if (manifestHealth !== 'ok') {
    manifest = rebuildManifestFromDisk(syncFolder, apiUrl);
    saveManifest(syncFolder, manifest);
    outputChannel.appendLine('  ✅ Manifest rebuilt from local files');
  }

  outputChannel.appendLine('\n===== Push: Sending Changes to API =====');

  if (!fs.existsSync(scriptsDir)) {
    outputChannel.appendLine('No scripts directory found, nothing to push.');
  }

  if (enableScripts === false && enableReports === false) {
    saveManifest(syncFolder, manifest);
    return result;
  }

  if (enableScripts !== false && !fs.existsSync(scriptsDir)) {
    for (const [relPath, entry] of Object.entries(manifest.files)) {
      if (entry.type !== 'script') continue;
      if (confirmMutation && !(await confirmMutation('delete', `script: ${relPath}`))) {
        outputChannel.appendLine(`  ⏭️ Skipped delete (paranoid): ${relPath}`);
        result.skipped++;
        continue;
      }
      try {
        await api.deleteScript(entry.id);
        outputChannel.appendLine(`  🗑️ Deleted on API: ${relPath} (ID: ${entry.id})`);
        result.deleted++;
      } catch (e: unknown) {
        result.errors.push(`Failed to delete ${relPath} (ID: ${entry.id}): ${toErrorMessage(e)}`);
        outputChannel.appendLine(`  ❌ Failed to delete on API: ${relPath}`);
      }
      delete manifest.files[relPath];
    }
  }

  const brokenFiles = new Set<string>();

  if (enableScripts !== false && fs.existsSync(scriptsDir)) {
    const scriptFiles = findFiles(scriptsDir);
    outputChannel.verbose(`Found ${scriptFiles.length} script files to check`);

    commitSyncChanges(syncFolder, 'push', outputChannel);

    for (const filePath of scriptFiles) {
    try {
      const relPath = path.relative(syncFolder, filePath);
      const shell = inferShell(filePath);
      const content = readFile(filePath);
      if (!content) continue;

      const parsed = tryParseMetadata(content, shell);

        if (parsed) {
          const currentHash = codeHash(parsed.code);
          const existingId = parsed.metadata.ids[hashUrl(apiUrl)];
          const storedHash = parsed.metadata.code_hash;
          const currentMetaHash = computeMetaHash(parsed.metadata);
          const storedMetaHash = parsed.metadata.meta_hash || '';

          if (existingId !== undefined && currentHash === storedHash && currentMetaHash === storedMetaHash) {
            result.skipped++;
            continue;
          }

        if (existingId === undefined && manifest.files[relPath]?.type === 'script' && Object.keys(parsed.metadata.ids).length > 0) {
          // Tracked in the manifest but no id for this API: the URL changed since the last pull
          result.errors.push(`Skipped ${relPath}: it has no id for ${apiUrl} yet. Run pull first to avoid creating a duplicate.`);
          outputChannel.appendLine(`  ⏭️ Skipped (no id for this API, pull first): ${relPath}`);
          result.skipped++;
          continue;
        }

        if (existingId !== undefined) {
          const scriptBody = stripMetadata ? parsed.code : content;
          const payload = {
            name: parsed.metadata.name,
            description: parsed.metadata.description,
            shell: parsed.metadata.shell,
            category: parsed.metadata.category,
            script_body: scriptBody,
            args: parsed.metadata.args,
            env_vars: parsed.metadata.env_vars,
            default_timeout: parsed.metadata.default_timeout,
            run_as_user: parsed.metadata.run_as_user,
            syntax: parsed.metadata.syntax,
            favorite: parsed.metadata.favorite,
            hidden: parsed.metadata.hidden,
            supported_platforms: parsed.metadata.supported_platforms,
          };

          if (confirmMutation && !(await confirmMutation('update', `script: ${relPath}`))) {
            result.skipped++;
            outputChannel.appendLine(`  ⏭️ Skipped update (paranoid): ${relPath}`);
            continue;
          }

          // Staleness check: compare API content hash with local code_hash
          try {
            const current = await api.downloadScript(existingId);
            const apiHash = codeHash(normalizeApiCode(current.code, parsed.metadata.shell));
            if (apiHash !== parsed.metadata.code_hash) {
              outputChannel.verbose(`  ⚠️ Stale: ${relPath} changed on API since last pull`);
              if ((staleStrategy ?? 'skip') === 'skip') {
                result.errors.push(`Skipped update of ${relPath}: API has changed (stale). Run pull first.`);
                outputChannel.appendLine(`  ⏭️ Skipped update (stale): ${relPath}`);
                result.skipped++;
                continue;
              }
              outputChannel.verbose(`  ⚠️ Overwriting API version with local (staleStrategy=overwrite)`);
            }
          } catch (e: unknown) {
            if (e instanceof AxiosError && e.response?.status === 404) {
              outputChannel.appendLine(`  ⚠️ Script #${existingId} not found on API, will re-create`);
              if (confirmMutation && !(await confirmMutation('create', `script: ${relPath} (re-create after 404)`))) {
                result.errors.push(`Skipped re-create of ${relPath} (paranoid)`);
                outputChannel.appendLine(`  ⏭️ Skipped re-create (paranoid): ${relPath}`);
                continue;
              }
              delete parsed.metadata.ids[hashUrl(apiUrl)];
              try {
                const created = await api.createScript(payload);
                parsed.metadata.ids[hashUrl(apiUrl)] = created.id;
                parsed.metadata.code_hash = currentHash;
                parsed.metadata.meta_hash = currentMetaHash;
                writeFile(filePath, buildFileContent(parsed.code, parsed.metadata));
                result.created++;
                outputChannel.appendLine(`  ✅ Re-created: ${relPath} (new ID: ${created.id})`);
              } catch (e2: unknown) {
                const msg2 = toErrorMessage(e2);
                result.errors.push(`Failed to re-create ${relPath}: ${msg2}`);
                outputChannel.appendLine(`  ❌ ${msg2}`);
              }
              continue;
            }
            // Non-404 error fetching script; respect staleStrategy
            const stalenessStrategyCheck = staleStrategy ?? 'skip';
            if (stalenessStrategyCheck === 'skip') {
              result.errors.push(`Skipped update of ${relPath}: could not check staleness (${toErrorMessage(e)}). Run pull first.`);
              outputChannel.appendLine(`  ⏭️ Skipped update (staleness check failed): ${relPath}`);
              result.skipped++;
              continue;
            }
            outputChannel.appendLine(`  ⚠️ Could not check staleness for ${relPath}: ${toErrorMessage(e)}; proceeding with overwrite`);
          }

          try {
            await api.updateScript(existingId, payload);
            parsed.metadata.code_hash = currentHash;
                parsed.metadata.meta_hash = currentMetaHash;
            writeFile(filePath, buildFileContent(parsed.code, parsed.metadata));
            result.pushed++;
            outputChannel.appendLine(`  📤 Updated: ${relPath}`);
          } catch (e: unknown) {
            if (e instanceof AxiosError && e.response?.status === 404) {
              outputChannel.appendLine(`  ⚠️ Script #${existingId} not found on API, will re-create`);
              if (confirmMutation && !(await confirmMutation('create', `script: ${relPath} (re-create after 404)`))) {
                result.errors.push(`Skipped re-create of ${relPath} (paranoid)`);
                outputChannel.appendLine(`  ⏭️ Skipped re-create (paranoid): ${relPath}`);
                continue;
              }
              delete parsed.metadata.ids[hashUrl(apiUrl)];
              try {
                const created = await api.createScript(payload);
                parsed.metadata.ids[hashUrl(apiUrl)] = created.id;
                parsed.metadata.code_hash = currentHash;
                parsed.metadata.meta_hash = currentMetaHash;
                writeFile(filePath, buildFileContent(parsed.code, parsed.metadata));
                result.created++;
                outputChannel.appendLine(`  ✅ Re-created: ${relPath} (new ID: ${created.id})`);
              } catch (e2: unknown) {
                const msg2 = toErrorMessage(e2);
                result.errors.push(`Failed to re-create ${relPath}: ${msg2}`);
                outputChannel.appendLine(`  ❌ ${msg2}`);
              }
              continue;
            } else {
              const msg = toErrorMessage(e);
              result.errors.push(`Failed to update ${relPath}: ${msg}`);
              outputChannel.appendLine(`  ❌ ${msg}`);
            }
          }
        } else {
          const scriptBody = stripMetadata ? parsed.code : content;
          const payload = {
            name: parsed.metadata.name,
            description: parsed.metadata.description,
            shell: parsed.metadata.shell,
            category: parsed.metadata.category,
            script_body: scriptBody,
            args: parsed.metadata.args,
            env_vars: parsed.metadata.env_vars,
            default_timeout: parsed.metadata.default_timeout,
            run_as_user: parsed.metadata.run_as_user,
            syntax: parsed.metadata.syntax,
            favorite: parsed.metadata.favorite,
            hidden: parsed.metadata.hidden,
            supported_platforms: parsed.metadata.supported_platforms,
          };

          if (confirmMutation && !(await confirmMutation('create', `script: ${relPath}`))) {
            result.skipped++;
            outputChannel.appendLine(`  ⏭️ Skipped create (paranoid): ${relPath}`);
            continue;
          }
          try {
            const created = await api.createScript(payload);
            parsed.metadata.ids[hashUrl(apiUrl)] = created.id;
            parsed.metadata.code_hash = currentHash;
                parsed.metadata.meta_hash = currentMetaHash;
            writeFile(filePath, buildFileContent(parsed.code, parsed.metadata));
            result.created++;
            outputChannel.appendLine(`  ✅ Created on API: ${relPath} (ID: ${created.id})`);
          } catch (e: unknown) {
            const msg = toErrorMessage(e);
            result.errors.push(`Failed to create ${relPath}: ${msg}`);
            outputChannel.appendLine(`  ❌ ${msg}`);
          }
        }
      } else if (hasMetadataMarker(content)) {
        brokenFiles.add(relPath);
        result.errors.push(`Skipped ${relPath}: metadata block is damaged (check the BEGIN/END marker lines)`);
        outputChannel.appendLine(`  ❌ Damaged metadata block, skipped: ${relPath}`);
      } else {
        const rawContent = content.trim();
        if (!rawContent) { result.skipped++; continue; }

        const shell = inferShell(filePath);
        const name = path.basename(filePath, path.extname(filePath));
        const relDir = path.relative(scriptsDir, path.dirname(filePath));

        const payload = {
          name,
          description: '',
          shell,
          category: categoryFromRelDir(relDir),
          script_body: rawContent,
          args: [],
          env_vars: [],
          default_timeout: 90,
          run_as_user: false,
          syntax: '',
          favorite: false,
          hidden: false,
          supported_platforms: [],
        };

        if (confirmMutation && !(await confirmMutation('create', `script: ${relPath}`))) {
          result.skipped++;
          outputChannel.appendLine(`  ⏭️ Skipped create (paranoid): ${relPath}`);
          continue;
        }
        try {
          const created = await api.createScript(payload);
          const newMeta: ScriptMetadata = {
            name,
            description: '',
            shell,
            category: categoryFromRelDir(relDir),
            supported_platforms: [],
            args: [],
            env_vars: [],
            default_timeout: 90,
            run_as_user: false,
            syntax: '',
            favorite: false,
            hidden: false,
            code_hash: codeHash(rawContent),
            ids: { [hashUrl(apiUrl)]: created.id },
          };
          newMeta.meta_hash = computeMetaHash(newMeta);
          writeFile(filePath, buildFileContent(rawContent, newMeta));
          result.created++;
          outputChannel.appendLine(`  ✅ Created (no metadata): ${relPath} (ID: ${created.id})`);
        } catch (e: unknown) {
          const msg = toErrorMessage(e);
          result.errors.push(`Failed to create ${relPath}: ${msg}`);
          outputChannel.appendLine(`  ❌ ${msg}`);
        }
      }
    } catch (e: unknown) {
      const msg = toErrorMessage(e);
      result.errors.push(`Error processing ${filePath}: ${msg}`);
      outputChannel.appendLine(`  ❌ ${msg}`);
    }
  }
  }

  if (enableScripts !== false) {
    await pushSnippets(api, apiUrl, syncFolder, outputChannel, result, brokenFiles, confirmMutation, staleStrategy);
  }

  if (enableReports !== false) {
    const reportResult = await pushReportsToApi(apiUrl, apiKey, syncFolder, outputChannel, confirmMutation, staleStrategy);
    result.pushed += reportResult.pushed;
    result.created += reportResult.created;
    result.deleted += reportResult.deleted;
    result.skipped += reportResult.skipped;
    result.errors.push(...reportResult.errors);
  }

  const newManifest = rebuildManifestFromDisk(syncFolder, apiUrl);

  if (enableScripts !== false) {
    // Match by id, not path: a file that was moved or renamed locally still owns its script
    const liveScriptIds = new Set(
      Object.values(newManifest.files).filter(e => e.type === 'script').map(e => e.id),
    );
    for (const relPath of brokenFiles) {
      const entry = manifest.files[relPath];
      if (entry) {
        liveScriptIds.add(entry.id);
        newManifest.files[relPath] = entry;
      }
    }
    for (const [relPath, entry] of Object.entries(manifest.files)) {
      if (entry.type !== 'script') continue;
      if (!liveScriptIds.has(entry.id)) {
        if (confirmMutation && !(await confirmMutation('delete', `script: ${relPath}`))) {
          outputChannel.appendLine(`  ⏭️ Skipped delete (paranoid): ${relPath}`);
          result.skipped++;
          continue;
        }
        try {
          await api.deleteScript(entry.id);
          outputChannel.appendLine(`  🗑️ Deleted on API: ${relPath} (ID: ${entry.id})`);
          result.deleted++;
      } catch (e: unknown) {
        result.errors.push(`Failed to delete ${relPath} (ID: ${entry.id}): ${toErrorMessage(e)}`);
        outputChannel.appendLine(`  ❌ Failed to delete on API: ${relPath}`);
      }
    }
    }
  }

  if (enableReports !== false) {
    const reportManifestOld: Record<string, ReportManifestEntry> = {};
    for (const [k, v] of Object.entries(manifest.files)) {
      if (v.type === 'report') {
        reportManifestOld[k] = { id: v.id, folder: v.folder! };
      }
    }
    const reportManifestNew = scanReportManifest(syncFolder, apiUrl);
    const liveReportIds = new Set(Object.values(reportManifestNew).map(e => e.id));
    for (const [relPath, entry] of Object.entries(reportManifestOld)) {
      // A meta.json that still exists but can't be read is a local problem, not a delete
      if (!liveReportIds.has(entry.id) && !fs.existsSync(path.join(syncFolder, relPath))) {
        const deleted = await deleteReportFromApi(apiUrl, apiKey, entry.id, outputChannel, confirmMutation);
        if (deleted) result.deleted++;
      }
    }
    for (const [relPath, entry] of Object.entries(reportManifestNew)) {
      newManifest.files[relPath] = { id: entry.id, type: 'report', folder: entry.folder };
    }
  }

  if (enableScripts !== false) {
    const liveSnippetIds = new Set(
      Object.values(newManifest.files).filter(e => e.type === 'snippet').map(e => e.id),
    );
    for (const relPath of brokenFiles) {
      const entry = manifest.files[relPath];
      if (entry?.type === 'snippet') {
        liveSnippetIds.add(entry.id);
        newManifest.files[relPath] = entry;
      }
    }
    for (const [relPath, entry] of Object.entries(manifest.files)) {
      if (entry.type !== 'snippet' || liveSnippetIds.has(entry.id)) continue;
      if (confirmMutation && !(await confirmMutation('delete', `snippet: ${relPath}`))) {
        outputChannel.appendLine(`  ⏭️ Skipped delete (paranoid): ${relPath}`);
        newManifest.files[relPath] = entry;
        result.skipped++;
        continue;
      }
      try {
        await api.deleteSnippet(entry.id);
        outputChannel.appendLine(`  🗑️ Deleted snippet on API: ${relPath} (ID: ${entry.id})`);
        result.deleted++;
      } catch (e: unknown) {
        result.errors.push(`Failed to delete snippet ${relPath} (ID: ${entry.id}): ${toErrorMessage(e)}`);
        newManifest.files[relPath] = entry;
      }
    }
  }

  saveManifest(syncFolder, newManifest);
  outputChannel.verbose(`  📋 Synced ${Object.keys(newManifest.files).length} files in manifest`);

  commitSyncChanges(syncFolder, 'push', outputChannel);

  if (enableGitHistory) {
    try {
      await pushGitHistory(apiUrl, apiKey, syncFolder, outputChannel);
    } catch (e: unknown) {
      result.errors.push(`Git history push failed: ${toErrorMessage(e)}`);
    }
  }

  outputChannel.appendLine(`\n📊 Push complete: ${result.pushed} updated, ${result.created} created, ${result.deleted} deleted, ${result.skipped} skipped`);
  if (result.errors.length > 0) {
    outputChannel.appendLine(`⚠️ ${result.errors.length} errors`);
    for (const err of result.errors) {
      outputChannel.appendLine(`  ❌ ${err}`);
    }
  }

  return result;
}

async function pushSnippets(
  api: TrmmApi,
  apiUrl: string,
  syncFolder: string,
  outputChannel: Logger,
  result: SyncResult,
  brokenFiles: Set<string>,
  confirmMutation?: ConfirmMutation,
  staleStrategy?: 'overwrite' | 'skip',
): Promise<void> {
  const snippetsDir = path.join(syncFolder, 'snippets');
  if (!fs.existsSync(snippetsDir)) return;

  outputChannel.appendLine('\n----- Push: Snippets -----');
  let apiSnippets: SnippetHeader[] | null = null;
  const h = hashUrl(apiUrl);

  for (const filePath of findFiles(snippetsDir)) {
    const relPath = path.relative(syncFolder, filePath);
    try {
      const content = readFile(filePath);
      if (!content || !content.trim()) continue;
      const parsed = parseMetadata(content, 'powershell');

      if (!parsed && hasMetadataMarker(content)) {
        brokenFiles.add(relPath);
        result.errors.push(`Skipped ${relPath}: metadata block is damaged (check the BEGIN/END marker lines)`);
        continue;
      }

      const code = parsed ? parsed.code : content.trimEnd();
      const currentHash = codeHash(code);
      const name = parsed?.metadata.name || path.basename(filePath, path.extname(filePath));
      const existingId = parsed?.metadata.ids[h];
      if (existingId !== undefined && currentHash === parsed!.metadata.code_hash) {
        result.skipped++;
        continue;
      }

      const writeBack = (id: number) => {
        const meta: ScriptMetadata = parsed?.metadata ?? {
          name, description: '', shell: 'powershell', category: '', supported_platforms: [], args: [],
          env_vars: [], default_timeout: 90, run_as_user: false, syntax: '', favorite: false, hidden: false,
          code_hash: '', ids: {},
        };
        meta.ids = { ...meta.ids, [h]: id };
        meta.code_hash = currentHash;
        meta.meta_hash = computeMetaHash(meta);
        writeFile(filePath, buildSnippetFileContent(code, meta));
      };

      if (existingId !== undefined) {
        apiSnippets ??= await api.fetchSnippets();
        const current = apiSnippets.find(sn => sn.id === existingId);
        if (current && codeHash(current.code.trimEnd()) !== parsed!.metadata.code_hash && (staleStrategy ?? 'skip') === 'skip') {
          result.errors.push(`Skipped update of ${relPath}: API has changed (stale). Run pull first.`);
          result.skipped++;
          continue;
        }
        const type = current ? 'update' : 'create';
        if (confirmMutation && !(await confirmMutation(type, `snippet: ${relPath}`))) {
          result.skipped++;
          continue;
        }
        if (current) {
          await api.updateSnippet(existingId, { name, code });
          writeBack(existingId);
          result.pushed++;
          outputChannel.appendLine(`  📤 Updated snippet: ${relPath}`);
          continue;
        }
        outputChannel.appendLine(`  ⚠️ Snippet #${existingId} not found on API, will re-create`);
      } else if (confirmMutation && !(await confirmMutation('create', `snippet: ${relPath}`))) {
        result.skipped++;
        continue;
      }

      const created = await api.createSnippet({ name, code });
      writeBack(created.id);
      result.created++;
      outputChannel.appendLine(`  ✅ Created snippet on API: ${relPath} (ID: ${created.id})`);
    } catch (e: unknown) {
      result.errors.push(`Failed to push snippet ${relPath}: ${toErrorMessage(e)}`);
      outputChannel.appendLine(`  ❌ ${relPath}: ${toErrorMessage(e)}`);
    }
  }
}

export function findFiles(dir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue;
      results.push(...findFiles(full));
    } else if (entry.isFile() && isScriptFile(full)) {
      results.push(full);
    }
  }
  return results;
}

// Shell-change deletion is by design: when a script's shell changes on the API,
// buildScriptPath generates a new path (different extension). The old path is not
// in keptFiles so it gets cleaned up. The user or API admin made the shell change
// intentionally. Rollback not implemented — git history (when enabled) preserves
// prior revisions. See also _moveScriptFile comment in ScriptEditorProvider.ts.
function cleanObsoleteFiles(dir: string, keptFiles: Set<string>, outputChannel: Logger, knownFiles?: Set<string>): number {
  let deleted = 0;
  if (!fs.existsSync(dir)) return 0;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue;
      deleted += cleanObsoleteFiles(full, keptFiles, outputChannel, knownFiles);
    } else if (entry.isFile() && !keptFiles.has(full) && isScriptFile(full)) {
      if (knownFiles && !knownFiles.has(full)) continue;
      deleteFile(full);
      deleted++;
      outputChannel.appendLine(`  🗑️ Removed obsolete: ${path.relative(dir, full)}`);
    }
  }
  return deleted;
}

async function resolveConflict(
  _filePath: string,
  _direction: 'pull' | 'push',
  strategy: 'ask' | 'local' | 'api',
  onConflict?: ConflictResolver,
  localContent?: string,
  apiContent?: string,
): Promise<'local' | 'api' | 'local-all' | 'api-all'> {
  if (strategy !== 'ask') return strategy;
  if (onConflict) return onConflict(_filePath, _direction, localContent, apiContent);
  return 'local';
}
