import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { buildScriptPath, inferShell, isScriptFile } from '../utils/pathBuilder';
import { parseMetadata, buildFileContent, ScriptMetadata } from './metadata';
import { codeHash } from './hash';
import { readText } from '../utils/text';
import { readReportFiles, templateExtension } from './reportSync';

// Shared by the Import from Git command and the CLI import

export function extractOrgFromUrl(url: string): string {
  let cleaned = url.replace(/^git@/, '').replace(/^https?:\/\//, '').replace(/^ssh:\/\//, '').replace(/\.git$/, '');
  const colonIdx = cleaned.indexOf(':');
  const slashIdx = cleaned.indexOf('/');
  if (colonIdx > 0 && (slashIdx < 0 || colonIdx < slashIdx)) {
    cleaned = cleaned.slice(colonIdx + 1);
  } else {
    const hostEnd = cleaned.indexOf('/');
    if (hostEnd >= 0) cleaned = cleaned.slice(hostEnd + 1);
  }
  const parts = cleaned.split('/');
  parts.pop();
  return parts.join('/') || 'unknown';
}

export function getRelativeDir(filePath: string, baseDir: string): string {
  const rel = path.relative(baseDir, path.dirname(filePath));
  return rel === '' || rel === '.' ? '' : rel.split(path.sep).join('/');
}

export function generateName(parsed: { code: string; metadata: ScriptMetadata } | null, filePath: string): string {
  if (parsed && parsed.metadata.name) return parsed.metadata.name;
  return path.basename(filePath, path.extname(filePath));
}

export function validateRepoUrl(repoUrl: string): string | null {
  if (!/^(https:\/\/|git@|ssh:\/\/)/.test(repoUrl)) {
    return 'Unsupported git URL scheme. Use https://, git@, or ssh:// URLs only.';
  }
  if (/ --|-c /.test(repoUrl)) {
    return 'Invalid git URL: contains disallowed options (-- or -c).';
  }
  return null;
}

// interactive=false (the extension) stops git from waiting on a credential prompt nobody
// can see; the CLI keeps it so private repos can be cloned from a terminal
export function cloneRepo(repoUrl: string, destDir: string, interactive = true): void {
  execFileSync('git', ['-c', 'protocol.file.allow=never', 'clone', '--depth', '1', '--', repoUrl, destDir], {
    stdio: 'pipe',
    timeout: 60000,
    env: interactive ? process.env : { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

// Returns the folder to import from, or null when the subfolder is missing or outside the clone
export function resolveImportDir(cloneDir: string, subfolder: string): string | null {
  const target = path.resolve(cloneDir, subfolder || '.');
  const rel = path.relative(cloneDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return fs.existsSync(target) ? target : null;
}

export interface ImportResult {
  imported: string[];
  renamed: string[];
  skipped: string[];
  errors: string[];
}

export function importRepoContents(targetDir: string, syncFolder: string, org: string): ImportResult {
  const imported: string[] = [];
  const renamed: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) walk(full);
      } else if (entry.isFile() && isScriptFile(full)) {
        const relDir = getRelativeDir(full, targetDir);
        const content = readText(full) ?? '';
        const shell = inferShell(full);
        const parsed = parseMetadata(content, shell);

        const name = generateName(parsed, full);
        const catParts: string[] = [org];

        if (parsed && parsed.metadata.category && parsed.metadata.category.trim()) {
          catParts.push(parsed.metadata.category);
        } else if (relDir) {
          catParts.push(relDir);
        } else {
          catParts.push('uncategorised');
        }

        const category = catParts.join('/');
        let destPath = buildScriptPath(syncFolder, name, category, shell);
        let finalName = name;

        if (fs.existsSync(destPath)) {
          finalName = `${name}-${org}`;
          destPath = buildScriptPath(syncFolder, finalName, category, shell);
          renamed.push(`${name} → ${finalName}`);
          if (fs.existsSync(destPath)) {
            skipped.push(finalName);
            continue;
          }
        }

        const newMeta: ScriptMetadata = {
          name: finalName,
          description: parsed?.metadata.description || '',
          shell,
          category,
          supported_platforms: parsed?.metadata.supported_platforms || [],
          args: parsed?.metadata.args || [],
          env_vars: parsed?.metadata.env_vars || [],
          default_timeout: parsed?.metadata.default_timeout ?? 90,
          run_as_user: parsed?.metadata.run_as_user ?? false,
          syntax: parsed?.metadata.syntax || '',
          favorite: parsed?.metadata.favorite ?? false,
          hidden: parsed?.metadata.hidden ?? false,
          code_hash: codeHash(content),
          ids: {},
        };

        try {
          const fileContent = buildFileContent(parsed ? parsed.code : content, newMeta);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, fileContent, 'utf-8');
          imported.push(finalName);
        } catch (e: unknown) {
          errors.push(`${finalName}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }

  walk(targetDir);

  const reportsSrcDir = path.join(targetDir, 'reports');
  if (fs.existsSync(reportsSrcDir)) {
    const reportEntries = fs.readdirSync(reportsSrcDir, { withFileTypes: true });
    for (const entry of reportEntries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const srcReportFolder = path.join(reportsSrcDir, entry.name);
      const parsed = readReportFiles(srcReportFolder);
      if (!parsed) {
        skipped.push(`reports/${entry.name} (invalid meta.json)`);
        continue;
      }
      let destFolder = path.join(syncFolder, 'reports', entry.name);
      if (fs.existsSync(destFolder)) {
        const newName = `${entry.name}-${org}`;
        destFolder = path.join(syncFolder, 'reports', newName);
        renamed.push(`reports/${entry.name} → reports/${newName}`);
        if (fs.existsSync(destFolder)) {
          skipped.push(`reports/${newName} (already exists)`);
          continue;
        }
      }
      try {
        fs.mkdirSync(destFolder, { recursive: true });
        if (parsed.content.template_md) {
          const ext = templateExtension(parsed.meta.type);
          fs.writeFileSync(path.join(destFolder, `template${ext}`), parsed.content.template_md, 'utf-8');
        }
        if (parsed.content.template_css) {
          fs.writeFileSync(path.join(destFolder, 'style.css'), parsed.content.template_css, 'utf-8');
        }
        if (parsed.content.template_variables) {
          fs.writeFileSync(path.join(destFolder, 'variables.yaml'), parsed.content.template_variables, 'utf-8');
        }
        fs.writeFileSync(path.join(destFolder, 'meta.json'), JSON.stringify({ ...parsed.meta, ids: {}, code_hash: '', meta_hash: undefined }, null, 2), 'utf-8');
        imported.push(`reports/${path.basename(destFolder)}`);
      } catch (e: unknown) {
        errors.push(`reports/${entry.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  return { imported, renamed, skipped, errors };
}
