import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: vi.fn(),
      update: vi.fn(),
    })),
  },
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showInputBox: vi.fn(),
    showQuickPick: vi.fn(),
    showOpenDialog: vi.fn(),
  },
  commands: {
    executeCommand: vi.fn(),
  },
}));

describe('setupWizard', () => {
  it('exports showSetupWizard function', async () => {
    const mod = await import('../wizard');
    expect(typeof mod.showSetupWizard).toBe('function');
  });
});

describe('showSetupWizard flow', () => {
  it('goes straight to the questions and lets the sync folder be picked with Browse', async () => {
    const vscode: any = await import('vscode');
    const { showSetupWizard } = await import('../wizard');
    const updates: Record<string, unknown> = {};
    vscode.workspace.getConfiguration = () => ({ update: async (k: string, v: unknown) => { updates[k] = v; } });
    vscode.window.showInformationMessage = vi.fn(async () => undefined);
    vscode.window.showInputBox = vi.fn()
      .mockResolvedValueOnce('https://rmm.example.com/')
      .mockResolvedValueOnce('key');
    vscode.window.showQuickPick = vi.fn()
      .mockResolvedValueOnce('$(folder) Browse...')
      .mockResolvedValueOnce('No')
      .mockResolvedValueOnce('powershell')
      .mockResolvedValueOnce('No')
      .mockResolvedValueOnce('Skip');
    vscode.window.showOpenDialog = vi.fn(async () => [{ fsPath: '/picked/folder' }]);
    vscode.ConfigurationTarget = { Global: 1 };
    vscode.commands = { executeCommand: vi.fn() };
    const context: any = { secrets: { store: vi.fn() }, globalState: { update: vi.fn() } };
    await showSetupWizard(context);
    expect(updates.syncFolder).toBe('/picked/folder');
    expect(updates.apiUrl).toBe('https://rmm.example.com');
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(expect.stringContaining('Welcome'), expect.anything(), expect.anything());
  });
});
