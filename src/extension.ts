import * as vscode from 'vscode';
import * as path from 'path';
import { getConfig, setSecretApiKey, clearSecretApiKey, validateConfig } from './utils/config';
import { showSetupWizard } from './wizard';
import { registerPullCommand } from './commands/pull';
import { registerPushCommand, registerPushFileCommand } from './commands/push';
import { registerSyncCommand } from './commands/sync';
import { registerTestOnAgentCommand } from './commands/testOnAgent';
import { registerNewScriptCommand } from './commands/newScript';
import { registerEditMetadataCommand } from './commands/editMetadata';
import { registerOpenSyncFolderCommand } from './commands/openSyncFolder';
import { registerImportFromGitCommand } from './commands/importFromGit';
import { isScriptFile } from './utils/pathBuilder';
import { pushSingleFile, isInsideFolder } from './sync/syncEngine';
import { TrmmApi } from './api/trmmApi';
import { ScriptEditorProvider } from './views/ScriptEditorProvider';
import { SnippetLinkProvider } from './providers/snippetLinkProvider';
import { Logger, LogChannel, toErrorMessage } from './logger';

let outputChannel: Logger;

export async function activate(context: vscode.ExtensionContext) {
  outputChannel = new LogChannel(vscode.window.createOutputChannel('TRMM Sync'));

  const cfg = vscode.workspace.getConfiguration('trmm');
  const settingsKey = cfg.get<string>('apiKey', '');
  if (settingsKey) {
    setSecretApiKey(settingsKey);
    await context.secrets.store('trmm.apiKey', settingsKey);
    await cfg.update('apiKey', undefined, vscode.ConfigurationTarget.Global);
    outputChannel.appendLine('apiKey migrated from settings to SecretStorage');
  } else {
    const storedKey = await context.secrets.get('trmm.apiKey');
    if (storedKey) {
      setSecretApiKey(storedKey);
    }
  }

  outputChannel.appendLine('activated');

  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.setupWizard', () => showSetupWizard(context))
  );

  registerPullCommand(context, outputChannel);
  registerPushCommand(context, outputChannel);
  registerPushFileCommand(context, outputChannel);
  registerSyncCommand(context, outputChannel);
  registerTestOnAgentCommand(context, outputChannel);
  registerNewScriptCommand(context);
  registerEditMetadataCommand(context);
  registerOpenSyncFolderCommand(context);
  registerImportFromGitCommand(context, outputChannel);

  // Activating the git extension can take a while; nothing below depends on it
  void registerGitPublishHook(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.debugAuth', async () => {
      const config = getConfig();
      const masked = config.apiKey
        ? config.apiKey.slice(0, 4) + '…' + config.apiKey.slice(-4)
        : '(not set)';
      outputChannel.appendLine(`--- Auth Debug ---`);
      outputChannel.appendLine(`API URL: ${config.apiUrl || '(not set)'}`);
      outputChannel.appendLine(`API Key: ${masked}`);
      outputChannel.appendLine(`Sync Folder: ${config.syncFolder || '(not set)'}`);
      const secretState = await context.secrets.get('trmm.apiKey');
      outputChannel.appendLine(`SecretStorage key: ${secretState ? 'present' : 'not set'}`);
      outputChannel.appendLine(``);

      if (!config.apiUrl || !config.apiKey) {
        outputChannel.appendLine(`❌ Cannot test: API URL or Key is not configured`);
      } else {
        outputChannel.appendLine(`Testing auth: GET ${config.apiUrl}/agents/?limit=1 ...`);
        try {
          const api = new TrmmApi(config.apiUrl, config.apiKey);
          const response = await api.fetchAgents();
          outputChannel.appendLine(`✅ Auth OK — ${response.length} agent(s) returned`);
        } catch (e: unknown) {
          const errMsg = toErrorMessage(e);
          outputChannel.appendLine(`❌ Auth failed: ${errMsg}`);
        }
      }

      outputChannel.show();
    })
  );

  registerAutoSave(context);
  registerStatusBar(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.openEditor', () => {
      vscode.commands.executeCommand('workbench.view.extension.trmm');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.resetSettings', async () => {
      const confirmed = await vscode.window.showWarningMessage(
        'This will reset all TRMM settings to defaults and clear your API key. Continue?',
        'Reset', 'Cancel'
      );
      if (confirmed !== 'Reset') { return; }

      // Every setting the extension contributes, so the list can't drift from package.json
      // Clear each setting in every scope it is set in: user, workspace and folders
      const properties = context.extension.packageJSON?.contributes?.configuration?.properties ?? {};
      const keys = Object.keys(properties).map(k => k.replace(/^trmm\./, ''));
      const cfg = vscode.workspace.getConfiguration('trmm');
      for (const key of keys) {
        const where = cfg.inspect(key);
        if (where?.globalValue !== undefined) await cfg.update(key, undefined, vscode.ConfigurationTarget.Global);
        if (where?.workspaceValue !== undefined) await cfg.update(key, undefined, vscode.ConfigurationTarget.Workspace);
      }
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const folderCfg = vscode.workspace.getConfiguration('trmm', folder.uri);
        for (const key of keys) {
          if (folderCfg.inspect(key)?.workspaceFolderValue !== undefined) {
            await folderCfg.update(key, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
          }
        }
      }
      await context.secrets.delete('trmm.apiKey');
      clearSecretApiKey();
      await context.globalState.update('trmm.setupCompleted', false);
      await context.globalState.update('trmm.lastSync', undefined);

      vscode.window.showInformationMessage('TRMM settings have been reset.');
    })
  );

  const editorProvider = new ScriptEditorProvider(context.extensionUri, outputChannel);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ScriptEditorProvider.viewType, editorProvider)
  );

  context.subscriptions.push(
    vscode.languages.registerDocumentLinkProvider(
      { pattern: '**/scripts/**' },
      new SnippetLinkProvider(),
    )
  );

  // Not awaited: commands and views must be usable while the notification is open
  const setupDone = context.globalState.get<boolean>('trmm.setupCompleted', false);
  if (!setupDone || validateConfig(getConfig())) {
    void vscode.window.showInformationMessage(
      'TRMM extension needs configuration to sync scripts.',
      'Set Up', 'Later'
    ).then(choice => (choice === 'Set Up' ? showSetupWizard(context) : undefined));
  }
}

async function registerGitPublishHook(context: vscode.ExtensionContext) {
  const gitExt = vscode.extensions.getExtension('vscode.git');
  if (!gitExt) {
    outputChannel.appendLine('Git extension not available — skipping publish hook');
    return;
  }

  try {
    await gitExt.activate();
    outputChannel.verbose(`Git extension active: ${gitExt.isActive}`);

    const api = gitExt.exports.getAPI(1);

    if (typeof api.registerRemoteSourcePublisher !== 'function') {
      outputChannel.appendLine('Git API missing registerRemoteSourcePublisher — trying git-base fallback');
      await registerGitBasePublishHook(context);
      return;
    }

    const publisher = {
      name: 'Push to TRMM',
      icon: 'cloud-upload',
      async publishRepository() {
        await vscode.commands.executeCommand('trmm.push');
      },
    };

    const disposable = api.registerRemoteSourcePublisher(publisher);
    context.subscriptions.push(disposable);
    outputChannel.appendLine('Registered TRMM publish hook');
  } catch (e: unknown) {
    outputChannel.appendLine(`Failed to register TRMM publish hook: ${toErrorMessage(e)}`);
    outputChannel.verbose(`Stack: ${(e as Error).stack || 'no stack'}`);
  }
}

async function registerGitBasePublishHook(context: vscode.ExtensionContext) {
  const gitBaseExt = vscode.extensions.getExtension('vscode.git-base');
  if (!gitBaseExt) {
    outputChannel.appendLine('git-base extension not available — skipping fallback');
    return;
  }

  try {
    await gitBaseExt.activate();
    const gitBaseApi = gitBaseExt.exports.getAPI(1);

    if (typeof gitBaseApi.registerRemoteSourceProvider !== 'function') {
      outputChannel.appendLine('git-base API missing registerRemoteSourceProvider');
      return;
    }

    const disposable = gitBaseApi.registerRemoteSourceProvider({
      name: 'TRMM',
      icon: 'cloud-upload',
      supportsQuery: false,
      async getRemoteSources() { return []; },
      async publishRepository() {
        await vscode.commands.executeCommand('trmm.push');
      },
    });
    context.subscriptions.push(disposable);
    outputChannel.appendLine('Registered TRMM publish hook via git-base');
  } catch (e: unknown) {
    outputChannel.appendLine(`Failed to register git-base publish hook: ${toErrorMessage(e)}`);
  }
}


function registerAutoSave(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      const config = getConfig();
      if (!config.autoPush || !config.enablePush) return;
      if (!config.apiUrl || !config.apiKey || !config.syncFolder) return;

      const filePath = doc.uri.fsPath;
      if (!isInsideFolder(path.join(config.syncFolder, 'scripts'), filePath)) return;
      if (!isScriptFile(filePath)) return;

      const relPath = path.relative(config.syncFolder, filePath);
      if (config.paranoidMode === 1) {
        const ok = await vscode.window.showWarningMessage(
          `Paranoid Mode: auto-push update of ${relPath} to API?`,
          { modal: true },
          'Yes', 'No'
        );
        if (ok !== 'Yes') {
          outputChannel.appendLine(`⏭️ Skipped auto-push (paranoid): ${relPath}`);
          return;
        }
      }

      const result = await pushSingleFile(config.apiUrl, config.apiKey, config.syncFolder, filePath, outputChannel, {
        stripMetadata: config.stripMetadata !== false,
        staleStrategy: config.staleStrategy,
      });
      if (result.status === 'stale' || result.status === 'error') {
        vscode.window.showWarningMessage(`TRMM auto-push: ${result.message}`);
      }
    })
  );
}

function registerStatusBar(context: vscode.ExtensionContext) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  item.text = '$(sync) TRMM';
  item.tooltip = 'Click to sync scripts';
  item.command = 'trmm.sync';
  item.show();
  context.subscriptions.push(item);

  const editorBtn = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -1);
  editorBtn.text = '$(edit) TRMM Editor';
  editorBtn.tooltip = 'Open TRMM script editor side panel';
  editorBtn.command = 'trmm.openEditor';
  editorBtn.show();
  context.subscriptions.push(editorBtn);
}

export function deactivate(): void {
  clearSecretApiKey();
}
