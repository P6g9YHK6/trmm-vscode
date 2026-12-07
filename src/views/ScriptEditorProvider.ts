import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getConfig, validateConfig, TrmmConfig } from '../utils/config';
import { TrmmApi, Agent } from '../api/trmmApi';
import {
  parseMetadata, parseBlockCommentMetadata, buildMetadataBlock, buildFileContent,
  findMetadataBlockRange, ScriptMetadata,
} from '../sync/metadata';
import { inferShell, isScriptFile, buildScriptPath } from '../utils/pathBuilder';
import { hashUrl } from '../sync/hash';
import { getWebviewHtml } from './scriptEditorWebview';
import { readText } from '../utils/text';
import { toErrorMessage } from '../logger';
import { isInsideFolder } from '../sync/syncEngine';

let agentsCache: Agent[] = [];
let cachedApiUrl = '';
let categoriesCache: string[] = [];

interface ParseResult {
  code: string;
  metadata: ScriptMetadata;
  format: 'line' | 'block';
}

import { Logger } from '../logger';

function parseJsonArray(value: string): string[] {
  try {
    const v = JSON.parse(value);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function applyField(meta: ScriptMetadata, field: string, value: string): void {
  switch (field) {
    case 'name': meta.name = value; break;
    case 'description': meta.description = value; break;
    case 'shell': meta.shell = value; break;
    case 'supported_platforms': meta.supported_platforms = parseJsonArray(value); break;
    case 'category': meta.category = value; break;
    case 'args': meta.args = parseJsonArray(value); break;
    case 'env_vars': meta.env_vars = parseJsonArray(value); break;
    case 'default_timeout': meta.default_timeout = parseInt(value) || 90; break;
    case 'run_as_user': meta.run_as_user = value === 'true'; break;
    case 'syntax': meta.syntax = value; break;
  }
}

export class ScriptEditorProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'trmm-editor';
  private _view?: vscode.WebviewView;
  private _outputChannel: Logger;
  private _testOutputChannel: vscode.OutputChannel;
  private _debounceTimer?: ReturnType<typeof setTimeout>;
  private _pendingEditor?: vscode.TextEditor;
  private _pendingFields = new Map<string, string>();
  private _viewDisposables: vscode.Disposable[] = [];
  private _isUpdating = false;
  private _lastValidMetadata: { hasScript: true; metadata: ScriptMetadata & { script_body: string; _hasApiId: boolean; _format: string } } | null = null;

  constructor(private readonly _extensionUri: vscode.Uri, outputChannel: Logger) {
    this._outputChannel = outputChannel;
    this._testOutputChannel = vscode.window.createOutputChannel('TRMM Test Output');
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    // The view is rebuilt every time it is reopened; drop the old view's listeners
    this._disposeViewListeners();
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const config = getConfig();
    const configErr = validateConfig(config);
    webviewView.webview.html = getWebviewHtml(!configErr, configErr || undefined);

    this._viewDisposables.push(
      webviewView.webview.onDidReceiveMessage(this._handleMessage.bind(this)),
      webviewView.onDidDispose(() => {
        this._disposeViewListeners();
        if (this._view === webviewView) this._view = undefined;
      }),
    );

    this._syncFromActiveEditor();
    this._fetchCategories();

    if (config.apiUrl && config.apiKey && config.apiUrl !== cachedApiUrl) {
      this._fetchAgents(config);
    }

    this._registerDocumentListeners();
  }

  private _log(msg: string) {
    this._outputChannel.appendLine(`[ScriptEditor] ${msg}`);
  }

  private _tryParseAll(content: string, shell: string, filePath?: string): ParseResult | null {
    if (shell === 'powershell' || shell === 'python' || shell === 'deno') {
      const blockParsed = parseBlockCommentMetadata(content);
      if (blockParsed) {
        this._log(`Parsed block-comment metadata (${shell})${filePath ? ': ' + filePath : ''}`);
        return { ...blockParsed, format: 'block' };
      }
    }

    const lineParsed = parseMetadata(content, shell);
    if (lineParsed) {
      this._log(`Parsed line-by-line metadata (${shell})${filePath ? ': ' + filePath : ''}`);
      return { ...lineParsed, format: 'line' };
    }

    this._log(`No metadata found (${shell})${filePath ? ': ' + filePath : ''}`);
    return null;
  }

  private _registerDocumentListeners() {
    this._viewDisposables.push(
      vscode.workspace.onDidChangeTextDocument(e => {
        if (this._isUpdating) return;
        if (e.document === vscode.window.activeTextEditor?.document) {
          this._syncFromActiveEditor();
        }
      }),
      vscode.window.onDidChangeActiveTextEditor(() => {
        this._syncFromActiveEditor();
      }),
    );
  }

  private _disposeViewListeners() {
    for (const d of this._viewDisposables.splice(0)) d.dispose();
  }

  private _syncFromActiveEditor() {
    if (!this._view) return;

    const editor = vscode.window.activeTextEditor;

    if (!editor || (editor.document.uri.scheme !== 'file' && editor.document.uri.scheme !== 'untitled')) {
      if (this._lastValidMetadata) return;
      this._view.webview.postMessage({ type: 'metadataUpdate', hasScript: false, reason: 'No editor open', metadata: null });
      return;
    }

    const filePath = editor.document.uri.fsPath;
    if (!isScriptFile(filePath)) {
      if (this._lastValidMetadata) return;
      this._view.webview.postMessage({ type: 'metadataUpdate', hasScript: false, reason: 'Not a script file', metadata: null });
      return;
    }

    const config = getConfig();
    if (config.syncFolder && filePath.startsWith(path.join(config.syncFolder, 'snippets'))) {
      this._lastValidMetadata = null;
      this._view.webview.postMessage({ type: 'metadataUpdate', hasScript: false, reason: 'Snippet files are not supported in this editor', metadata: null });
      return;
    }

    const content = editor.document.getText();
    const shell = inferShell(filePath);
    const parsed = this._tryParseAll(content, shell, filePath);

    if (!parsed) {
      this._view.webview.postMessage({ type: 'metadataUpdate', hasScript: false, reason: 'No metadata block found', metadata: null });
      return;
    }

    const hasApiId = config.apiUrl ? parsed.metadata.ids[hashUrl(config.apiUrl)] !== undefined : false;

    const metaPayload = { ...parsed.metadata, script_body: parsed.code, _hasApiId: hasApiId, _format: parsed.format };
    this._lastValidMetadata = { hasScript: true, metadata: metaPayload };
    this._view.webview.postMessage({
      type: 'metadataUpdate',
      hasScript: true,
      metadata: metaPayload,
    });
  }

  private async _handleMessage(message: { type: string; [key: string]: unknown }) {
    switch (message.type) {
      case 'ready':
        break;

      case 'updateField':
        this._handleFieldUpdate(message.field as string, message.value as string);
        break;

      case 'getAgents':
        await this._fetchAgents(getConfig());
        break;

      case 'testOnAgent':
        await this._handleTestOnAgent(message.agentId as string);
        break;

      case 'testOnServer':
        await this._handleTestOnServer();
        break;

      case 'openSettings':
        vscode.commands.executeCommand('workbench.action.openSettings', '@ext:P6g9YHK6.trmm-vscode');
        break;

      case 'getCategories':
        this._fetchCategories();
        break;
    }
  }

  private static readonly _editableFields = new Set([
    'name', 'description', 'shell', 'supported_platforms', 'category',
    'args', 'env_vars', 'default_timeout', 'run_as_user', 'syntax',
  ]);

  private _handleFieldUpdate(field: string, value: string) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    if (!isScriptFile(editor.document.uri.fsPath)) return;
    if (!ScriptEditorProvider._editableFields.has(field)) return;

    // Edits to other files are flushed first so they can't be applied to the wrong document
    if (this._pendingEditor && this._pendingEditor.document !== editor.document) {
      void this._flushFieldUpdates();
    }
    this._pendingEditor = editor;
    this._pendingFields.set(field, value);

    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => { void this._flushFieldUpdates(); }, 300);
  }

  private async _flushFieldUpdates() {
    clearTimeout(this._debounceTimer);
    const editor = this._pendingEditor;
    const fields = new Map(this._pendingFields);
    this._pendingEditor = undefined;
    this._pendingFields.clear();
    if (!editor || fields.size === 0) return;

    // Parse the document as it is now, not as it was when the first field changed
    const filePath = editor.document.uri.fsPath;
    const content = editor.document.getText();
    const shell = inferShell(filePath);
    const parsed = this._tryParseAll(content, shell, filePath);
    if (!parsed) return;

    const updateMeta = { ...parsed.metadata };
    for (const [field, value] of fields) {
      applyField(updateMeta, field, value);
    }

    await this._applyMetadataUpdate(editor, content, shell, updateMeta, parsed);

    if (fields.has('category') && updateMeta.category !== parsed.metadata.category) {
      await this._moveScriptFile(editor, filePath, shell, updateMeta);
    }
  }

  private async _applyMetadataUpdate(editor: vscode.TextEditor, content: string, shell: string, meta: ScriptMetadata, parsed: ParseResult) {
    const range = parsed.format === 'line' ? findMetadataBlockRange(content, shell) : null;
    this._isUpdating = true;
    try {
      if (!range) {
        // Block-comment metadata is rewritten as a line block; adding a second block would be ignored
        const newContent = buildFileContent(parsed.code, meta);
        await editor.edit(editBuilder => {
          const full = new vscode.Range(0, 0, editor.document.lineCount, 0);
          editBuilder.replace(full, newContent);
        });
        return;
      }

      const newBlock = buildMetadataBlock(meta);
      const endLineLen = editor.document.lineAt(range.endLine).text.length;
      await editor.edit(editBuilder => {
        editBuilder.replace(
          new vscode.Range(range.beginLine, 0, range.endLine, endLineLen),
          newBlock,
        );
      });
    } finally {
      this._isUpdating = false;
    }
  }

  private async _fetchAgents(config: TrmmConfig) {
    if (!this._view) return;
    this._view.webview.postMessage({ type: 'agentsLoading' });

    const err = validateConfig(config);
    if (err) {
      this._view.webview.postMessage({ type: 'agentsError', error: err });
      return;
    }

    try {
      const api = new TrmmApi(config.apiUrl, config.apiKey);
      agentsCache = await api.fetchAgents();
      cachedApiUrl = config.apiUrl;
      this._view.webview.postMessage({ type: 'agentsUpdate', agents: agentsCache });
    } catch (e: unknown) {
      this._view.webview.postMessage({ type: 'agentsError', error: toErrorMessage(e) });
    }
  }

  private _fetchCategories() {
    const config = getConfig();
    if (!config.syncFolder) return;

    const scriptsDir = path.join(config.syncFolder, 'scripts');
    if (!fs.existsSync(scriptsDir)) return;

    const cats = new Set<string>();
    const walk = (dir: string) => {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            cats.add(path.relative(scriptsDir, fullPath).split(path.sep).join('/'));
            walk(fullPath);
          } else if (entry.isFile() && isScriptFile(fullPath)) {
            const content = readText(fullPath) ?? '';
            const shell = inferShell(fullPath);
            const parsed = this._tryParseAll(content, shell, fullPath);
            if (parsed?.metadata.category) cats.add(parsed.metadata.category);
          }
        }
      } catch { }
    };
    walk(scriptsDir);
    categoriesCache = [...cats].sort();
    this._view?.webview.postMessage({ type: 'categoriesUpdate', categories: categoriesCache });
  }

  // Shell-change file deletion is by design. When shell/category changes, the old file
  // gets a different path (new extension or directory). The new file is written first,
  // then the old one is deleted. Rollback is not implemented because:
  //   (1) the change is user-initiated in the editor,
  //   (2) the metadata block is rewritten with the new shell/category,
  //   (3) the new file is written before deletion minimizes data-loss window,
  //   (4) git history (when enabled) preserves the prior revision.
  private async _moveScriptFile(editor: vscode.TextEditor, oldPath: string, shell: string, meta: ScriptMetadata) {
    const config = getConfig();
    if (!config.syncFolder) return;

    if (!isInsideFolder(path.join(config.syncFolder, 'scripts'), oldPath)) return;

    const newPath = buildScriptPath(config.syncFolder, meta.name, meta.category, shell);
    if (newPath === oldPath) return;
    if (fs.existsSync(newPath)) {
      vscode.window.showWarningMessage(`TRMM: Not moving the file, ${path.relative(config.syncFolder, newPath)} already exists.`);
      return;
    }

    await editor.document.save();

    const targetDir = path.dirname(newPath);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const content = fs.readFileSync(oldPath, 'utf-8');
    fs.writeFileSync(newPath, content, 'utf-8');
    fs.unlinkSync(oldPath);

    const doc = await vscode.workspace.openTextDocument(newPath);
    await vscode.window.showTextDocument(doc, editor.viewColumn);

    this._fetchCategories();
  }

  private async _handleTestOnAgent(agentId: string) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    // Only run on an agent the panel was actually offered
    if (!agentsCache.some(a => String(a.agent_id) === String(agentId))) {
      this._log(`Refusing test on unknown agent: ${agentId}`);
      return;
    }

    const filePath = editor.document.uri.fsPath;
    const content = editor.document.getText();
    const shell = inferShell(filePath);
    const parsed = this._tryParseAll(content, shell, filePath);
    if (!parsed) return;

    const config = getConfig();
    try {
      const api = new TrmmApi(config.apiUrl, config.apiKey);
      this._testOutputChannel.clear();
      this._testOutputChannel.appendLine(`[Test on Agent] ${filePath}`);
      this._testOutputChannel.appendLine(`[Agent] ${agentId}`);
      this._testOutputChannel.appendLine(`[Shell] ${parsed.metadata.shell}`);
      this._testOutputChannel.appendLine('---');
      const result = await api.testOnAgent(agentId, {
        code: parsed.code,
        timeout: parsed.metadata.default_timeout,
        args: parsed.metadata.args,
        shell: parsed.metadata.shell,
        run_as_user: parsed.metadata.run_as_user,
        env_vars: parsed.metadata.env_vars,
      });
      this._testOutputChannel.appendLine(`Return code: ${result.returncode}`);
      this._testOutputChannel.appendLine(`Execution time: ${result.execution_time}s`);
      if (result.stdout) this._testOutputChannel.appendLine(`\nSTDOUT:\n${result.stdout}`);
      if (result.stderr) this._testOutputChannel.appendLine(`\nSTDERR:\n${result.stderr}`);
      this._testOutputChannel.show();
    } catch (e: unknown) {
      this._testOutputChannel.appendLine(`[Error] ${toErrorMessage(e)}`);
      this._testOutputChannel.show();
    }
  }

  private async _handleTestOnServer() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;

    const filePath = editor.document.uri.fsPath;
    const content = editor.document.getText();
    const shell = inferShell(filePath);
    const parsed = this._tryParseAll(content, shell, filePath);
    if (!parsed) return;

    const config = getConfig();
    try {
      const api = new TrmmApi(config.apiUrl, config.apiKey);
      this._testOutputChannel.clear();
      this._testOutputChannel.appendLine(`[Test on Server] ${filePath}`);
      this._testOutputChannel.appendLine(`[Shell] ${parsed.metadata.shell}`);
      this._testOutputChannel.appendLine('---');
      const result = await api.testOnServer({
        code: parsed.code,
        timeout: parsed.metadata.default_timeout,
        args: parsed.metadata.args,
        shell: parsed.metadata.shell,
        run_as_user: parsed.metadata.run_as_user,
        env_vars: parsed.metadata.env_vars,
      });
      this._testOutputChannel.appendLine(`Return code: ${result.returncode}`);
      this._testOutputChannel.appendLine(`Execution time: ${result.execution_time}s`);
      if (result.stdout) this._testOutputChannel.appendLine(`\nSTDOUT:\n${result.stdout}`);
      if (result.stderr) this._testOutputChannel.appendLine(`\nSTDERR:\n${result.stderr}`);
      this._testOutputChannel.show();
    } catch (e: unknown) {
      this._testOutputChannel.appendLine(`[Error] ${toErrorMessage(e)}`);
      this._testOutputChannel.show();
    }
  }
}
