import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ commands: [] as string[], views: [] as string[] }));

vi.mock('vscode', () => {
  const disposable = { dispose() {} };
  return {
    ConfigurationTarget: { Global: 1 },
    StatusBarAlignment: { Left: 1 },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d, update: async () => undefined }),
      onDidSaveTextDocument: () => disposable,
    },
    window: {
      createOutputChannel: () => ({ appendLine() {}, show() {} }),
      // The user never answers the setup notification
      showInformationMessage: () => new Promise(() => undefined),
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      registerWebviewViewProvider: (id: string) => { h.views.push(id); return disposable; },
      onDidChangeActiveTextEditor: () => disposable,
    },
    commands: {
      registerCommand: (id: string) => { h.commands.push(id); return disposable; },
      executeCommand: async () => undefined,
    },
    languages: { registerDocumentLinkProvider: () => disposable },
    extensions: { getExtension: () => undefined },
  };
});

import { activate } from '../extension';

describe('activate', () => {
  it('registers commands and the editor view without waiting for the setup prompt', async () => {
    const context: any = {
      subscriptions: [],
      extensionUri: {},
      secrets: { get: async () => undefined, store: async () => undefined, delete: async () => undefined },
      globalState: { get: () => false, update: async () => undefined },
    };
    await activate(context);
    expect(h.commands).toEqual(expect.arrayContaining(['trmm.pull', 'trmm.push', 'trmm.sync', 'trmm.openEditor']));
    expect(h.views).toContain('trmm-editor');
  });
});
