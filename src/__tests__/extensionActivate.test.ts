import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ commands: [] as string[], views: [] as string[], handlers: {} as Record<string, () => Promise<void>>, updates: [] as string[] }));

vi.mock('vscode', () => {
  const disposable = { dispose() {} };
  return {
    ConfigurationTarget: { Global: 1 },
    StatusBarAlignment: { Left: 1 },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d, update: async (k: string) => { h.updates.push(k); } }),
      onDidSaveTextDocument: () => disposable,
    },
    window: {
      createOutputChannel: () => ({ appendLine() {}, show() {} }),
      // The user never answers the setup notification
      showInformationMessage: () => new Promise(() => undefined),
      showWarningMessage: async () => 'Reset',
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      registerWebviewViewProvider: (id: string) => { h.views.push(id); return disposable; },
      onDidChangeActiveTextEditor: () => disposable,
    },
    commands: {
      registerCommand: (id: string, fn: () => Promise<void>) => { h.commands.push(id); h.handlers[id] = fn; return disposable; },
      executeCommand: async () => undefined,
    },
    languages: { registerDocumentLinkProvider: () => disposable },
    extensions: { getExtension: () => undefined },
  };
});

import { activate } from '../extension';
import * as pkg from '../../package.json';

describe('activate', () => {
  it('registers commands and the editor view without waiting for the setup prompt', async () => {
    const context: any = {
      extension: { packageJSON: pkg },
      subscriptions: [],
      extensionUri: {},
      secrets: { get: async () => undefined, store: async () => undefined, delete: async () => undefined },
      globalState: { get: () => false, update: async () => undefined },
    };
    await activate(context);
    expect(h.commands).toEqual(expect.arrayContaining(['trmm.pull', 'trmm.push', 'trmm.sync', 'trmm.openEditor']));
    expect(h.views).toContain('trmm-editor');
  });

  it('reset clears every contributed setting and deletes the stored key', async () => {
    const deleted: string[] = [];
    const context: any = {
      extension: { packageJSON: pkg },
      subscriptions: [],
      extensionUri: {},
      secrets: { get: async () => undefined, store: async () => undefined, delete: async (k: string) => { deleted.push(k); } },
      globalState: { get: () => true, update: async () => undefined },
    };
    await activate(context);
    h.updates.length = 0;
    await h.handlers['trmm.resetSettings']();
    const contributed = Object.keys((pkg as any).contributes.configuration.properties).map(k => k.replace('trmm.', ''));
    expect(h.updates.sort()).toEqual(contributed.sort());
    expect(deleted).toEqual(['trmm.apiKey']);
    expect((pkg as any).contributes.commands.map((c: any) => c.command)).toContain('trmm.resetSettings');
  });
});
