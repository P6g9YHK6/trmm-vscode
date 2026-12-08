import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handler: undefined as undefined | (() => Promise<void>),
  editor: undefined as any,
  written: '' as string,
}));

vi.mock('vscode', () => ({
  commands: { registerCommand: (_id: string, fn: () => Promise<void>) => { h.handler = fn; return { dispose() {} }; } },
  window: {
    get activeTextEditor() { return h.editor; },
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showQuickPick: vi.fn(async () => ({ label: 'description' })),
    showInputBox: vi.fn(async () => 'edited'),
  },
  workspace: { applyEdit: vi.fn(async () => true) },
  WorkspaceEdit: class { replace(_u: unknown, _r: unknown, text: string) { h.written = text; } },
  Range: class { constructor(..._a: unknown[]) {} },
}));

import { registerEditMetadataCommand } from '../commands/editMetadata';
import { buildFileContent, parseMetadata, computeMetaHash, ScriptMetadata } from '../sync/metadata';
import { sha256 } from '../sync/hash';

describe('editMetadata', () => {
  it('module exports registerEditMetadataCommand', () => {
    expect(typeof registerEditMetadataCommand).toBe('function');
  });

  it('keeps code_hash so unpushed code edits are still detected', async () => {
    const meta: ScriptMetadata = {
      name: 'A', description: 'old', shell: 'powershell', category: '', supported_platforms: [], args: [],
      env_vars: [], default_timeout: 90, run_as_user: false, syntax: '', favorite: false, hidden: false,
      code_hash: sha256('Write-Host pulled'), ids: { abcdef12: 1 },
    };
    meta.meta_hash = computeMetaHash(meta);
    const content = buildFileContent('Write-Host unpushed edit', meta);
    h.editor = { document: { uri: { fsPath: '/x/scripts/A.ps1' }, getText: () => content, positionAt: () => ({}) } };
    registerEditMetadataCommand({ subscriptions: [] } as any);
    await h.handler!();
    const parsed = parseMetadata(h.written, 'powershell')!;
    expect(parsed.metadata.description).toBe('edited');
    expect(parsed.metadata.code_hash).toBe(sha256('Write-Host pulled'));
    expect(parsed.metadata.meta_hash).toBe(meta.meta_hash);
  });
});
