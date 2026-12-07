import * as path from 'path';

const SHELL_EXTENSIONS: Record<string, string> = {
  powershell: '.ps1',
  python: '.py',
  cmd: '.bat',
  shell: '.sh',
  nushell: '.nu',
  deno: '.ts',
};

const EXT_TO_SHELL: Record<string, string> = {
  '.ps1': 'powershell',
  '.psm1': 'powershell',
  '.psd1': 'powershell',
  '.py': 'python',
  '.bat': 'cmd',
  '.cmd': 'cmd',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.nu': 'nushell',
  '.ts': 'deno',
  '.js': 'deno',
  '.jsx': 'deno',
  '.tsx': 'deno',
  '.mjs': 'deno',
};

export function getExtension(shell: string): string {
  return SHELL_EXTENSIONS[shell] || '.txt';
}

export function inferShell(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_SHELL[ext] || 'powershell';
}

export function isScriptFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext in EXT_TO_SHELL;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// One path segment that is valid on Windows, macOS and Linux and can't point elsewhere:
// no separators or control characters, no leading dots (hidden folders are skipped by the
// scanners), no trailing dots or spaces, and no reserved device names like CON or NUL
export function sanitizeName(name: string | null | undefined): string {
  if (!name) return 'unnamed';
  const s = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '');
  if (!s) return 'unnamed';
  return WINDOWS_RESERVED.test(s) ? `${s}_` : s;
}

// "a/b" categories map to nested folders; "." and ".." segments are dropped so a
// category can never point outside scripts/
export function categorySegments(category: string | null | undefined): string[] {
  if (!category) return [];
  return category
    .split(/[/\\]/)
    .filter(seg => seg.trim() && !/^\s*\.+\s*$/.test(seg))
    .map(seg => sanitizeName(seg))
    .filter(seg => seg !== 'unnamed');
}

// Inverse of categorySegments for a folder relative to scripts/
export function categoryFromRelDir(relDir: string): string {
  return relDir === '.' || relDir === '' ? '' : relDir.split(path.sep).join('/');
}

export function buildScriptPath(
  syncFolder: string,
  name: string,
  category: string,
  shell: string
): string {
  const sanitized = sanitizeName(name);
  const ext = getExtension(shell);
  return path.join(syncFolder, 'scripts', ...categorySegments(category), `${sanitized}${ext}`);
}

export function buildSnippetPath(
  syncFolder: string,
  name: string
): string {
  const sanitized = sanitizeName(name);
  return path.join(syncFolder, 'snippets', `${sanitized}.ps1`);
}

// Hands out paths that stay distinct on case-insensitive filesystems (Windows, macOS):
// a second "Foo.ps1" or "foo.ps1" becomes "foo-1.ps1". Callers should claim paths in a
// stable order (e.g. by API id) so the suffixes don't move between pulls.
export class PathAllocator {
  private taken = new Set<string>();

  claim(filePath: string, isFolder = false): string {
    const ext = isFolder ? '' : path.extname(filePath);
    const base = ext ? filePath.slice(0, -ext.length) : filePath;
    let candidate = filePath;
    for (let n = 1; this.taken.has(candidate.toLowerCase()); n++) {
      candidate = `${base}-${n}${ext}`;
    }
    this.taken.add(candidate.toLowerCase());
    return candidate;
  }
}
