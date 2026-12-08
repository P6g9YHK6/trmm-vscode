import { describe, it, expect, vi, beforeEach } from 'vitest';

// Tiny text document + editor double that applies line-range replacements
const h = vi.hoisted(() => {
  class Range {
    constructor(public sl: number, public sc: number, public el: number, public ec: number) {}
  }
  function makeEditor(fsPath: string, initial: string) {
    let text = initial;
    const document = {
      uri: { fsPath, scheme: 'file' },
      getText: () => text,
      get lineCount() { return text.split('\n').length; },
      lineAt: (i: number) => ({ text: text.split('\n')[i] ?? '' }),
      save: vi.fn(async () => true),
    };
    const offset = (l: number, c: number) => {
      const lines = text.split('\n');
      let o = 0;
      for (let i = 0; i < Math.min(l, lines.length); i++) o += lines[i].length + 1;
      return Math.min(o + c, text.length);
    };
    const editor = {
      document,
      viewColumn: 1,
      edit: vi.fn(async (cb: (b: { replace(r: Range, t: string): void }) => void) => {
        cb({ replace: (r, t) => { text = text.slice(0, offset(r.sl, r.sc)) + t + text.slice(offset(r.el, r.ec)); } });
        return true;
      }),
      setText: (t: string) => { text = t; },
    };
    return editor;
  }
  return { Range, makeEditor, editor: undefined as any, config: { syncFolder: '' } as Record<string, unknown> };
});

vi.mock('vscode', () => ({
  Range: h.Range,
  window: {
    get activeTextEditor() { return h.editor; },
    createOutputChannel: () => ({ appendLine() {}, clear() {}, show() {} }),
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    showTextDocument: vi.fn(),
    showWarningMessage: vi.fn(),
  },
  workspace: {
    getConfiguration: () => ({ get: (k: string, d: unknown) => (h.config[k] || d) }),
    onDidChangeTextDocument: () => ({ dispose() {} }),
    openTextDocument: vi.fn(async () => ({})),
  },
  commands: { executeCommand: vi.fn() },
}));

import { ScriptEditorProvider } from '../views/ScriptEditorProvider';
import { buildFileContent, parseMetadata, computeMetaHash, ScriptMetadata } from '../sync/metadata';
import { sha256 } from '../sync/hash';

function baseMeta(): ScriptMetadata {
  const m: ScriptMetadata = {
    name: 'A', description: 'old', shell: 'powershell', category: '', supported_platforms: [], args: [],
    env_vars: [], default_timeout: 90, run_as_user: false, syntax: '', favorite: false, hidden: false,
    code_hash: sha256('Write-Host 1'), ids: { abcdef12: 1 },
  };
  m.meta_hash = computeMetaHash(m);
  return m;
}

const logger = { appendLine() {}, verbose() {}, show() {} };

describe('ScriptEditorProvider field updates', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('leaves meta_hash at the last synced value so push sees the edit', async () => {
    const meta = baseMeta();
    h.editor = h.makeEditor('/x/scripts/A.ps1', buildFileContent('Write-Host 1', meta));
    const p = new ScriptEditorProvider({} as any, logger);
    await (p as any)._handleFieldUpdate('description', 'new');
    await vi.runAllTimersAsync();
    const parsed = parseMetadata(h.editor.document.getText(), 'powershell')!;
    expect(parsed.metadata.description).toBe('new');
    expect(parsed.metadata.meta_hash).toBe(meta.meta_hash);
    expect(computeMetaHash(parsed.metadata)).not.toBe(parsed.metadata.meta_hash);
  });

  it('keeps every field when several are edited within the debounce window', async () => {
    h.editor = h.makeEditor('/x/scripts/A.ps1', buildFileContent('Write-Host 1', baseMeta()));
    const p = new ScriptEditorProvider({} as any, logger);
    (p as any)._handleFieldUpdate('description', 'new description');
    (p as any)._handleFieldUpdate('default_timeout', '300');
    (p as any)._handleFieldUpdate('syntax', '-Force');
    await vi.runAllTimersAsync();
    const m = parseMetadata(h.editor.document.getText(), 'powershell')!.metadata;
    expect(m.description).toBe('new description');
    expect(m.default_timeout).toBe(300);
    expect(m.syntax).toBe('-Force');
  });

  it('applies the edit to the document as it is when the debounce fires', async () => {
    h.editor = h.makeEditor('/x/scripts/A.ps1', buildFileContent('Write-Host 1', baseMeta()));
    const p = new ScriptEditorProvider({} as any, logger);
    (p as any)._handleFieldUpdate('description', 'new');
    h.editor.setText('# added while waiting\n' + h.editor.document.getText());
    await vi.runAllTimersAsync();
    const text = h.editor.document.getText();
    const parsed = parseMetadata(text, 'powershell')!;
    expect(parsed.code).toBe('# added while waiting\nWrite-Host 1');
    expect(parsed.metadata.description).toBe('new');
    expect(text.match(/TRMM METADATA BEGIN/g)).toHaveLength(1);
  });

  it('rewrites block-comment metadata instead of adding a second block', async () => {
    const block = '<#\n===== TRMM SCRIPTS MARKER =====\nname: A\ndescription: old\nshell: powershell\n===== END TRMM SCRIPTS MARKER =====\n#>\nWrite-Host 1\n';
    h.editor = h.makeEditor('/x/scripts/A.ps1', block);
    const p = new ScriptEditorProvider({} as any, logger);
    (p as any)._handleFieldUpdate('description', 'new');
    await vi.runAllTimersAsync();
    const text = h.editor.document.getText();
    expect(text).not.toContain('TRMM SCRIPTS MARKER');
    const parsed = parseMetadata(text, 'powershell')!;
    expect(parsed.metadata.description).toBe('new');
    expect(parsed.code).toBe('Write-Host 1');
  });

  it('does not overwrite an existing file when the category change moves the script', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-move-'));
    try {
      h.config.syncFolder = root;
      const src = path.join(root, 'scripts', 'A.ps1');
      const dest = path.join(root, 'scripts', 'Tools', 'A.ps1');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, 'someone else');
      fs.writeFileSync(src, buildFileContent('Write-Host 1', baseMeta()));
      h.editor = h.makeEditor(src, fs.readFileSync(src, 'utf8'));
      const p = new ScriptEditorProvider({} as any, logger);
      (p as any)._handleFieldUpdate('category', 'Tools');
      await vi.runAllTimersAsync();
      expect(fs.readFileSync(dest, 'utf8')).toBe('someone else');
      expect(fs.existsSync(src)).toBe(true);
    } finally {
      h.config.syncFolder = '';
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('disposes the previous view listeners when the view is resolved again', async () => {
    const vscode: any = await import('vscode');
    const disposed: number[] = [];
    let n = 0;
    const track = () => { const id = n++; return { dispose: () => disposed.push(id) }; };
    vscode.workspace.onDidChangeTextDocument = track;
    vscode.window.onDidChangeActiveTextEditor = track;
    const view = () => ({
      webview: { options: {}, html: '', onDidReceiveMessage: track, postMessage: () => Promise.resolve(true) },
      onDidDispose: track,
    });
    h.editor = undefined;
    const p = new ScriptEditorProvider({} as any, logger);
    p.resolveWebviewView(view() as any, {} as any, {} as any);
    expect(disposed).toEqual([]);
    p.resolveWebviewView(view() as any, {} as any, {} as any);
    expect(disposed.sort()).toEqual([0, 1, 2, 3]);
  });

  it('refuses to run a test on an agent the panel never listed', async () => {
    h.editor = h.makeEditor('/x/scripts/A.ps1', buildFileContent('Write-Host 1', baseMeta()));
    const lines: string[] = [];
    const p = new ScriptEditorProvider({} as any, { appendLine: (l: string) => lines.push(l), verbose() {}, show() {} });
    const testChannel = (p as any)._testOutputChannel;
    const cleared = vi.spyOn(testChannel, 'clear');
    await (p as any)._handleMessage({ type: 'testOnAgent', agentId: 'not-a-listed-agent' });
    expect(cleared).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('Refusing test on unknown agent');
  });
});
