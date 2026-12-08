import * as vscode from 'vscode';
import * as path from 'path';
import { getConfig, validateConfig, showConfigError } from '../utils/config';
import { pushToApi, pushSingleFile, ConfirmMutation } from '../sync/syncEngine';
import { makeConflictResolver } from './conflictResolver';
import { Logger } from '../logger';

export function registerPushCommand(context: vscode.ExtensionContext, outputChannel: Logger) {
  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.push', async () => {
      const config = getConfig();
      const err = validateConfig(config);
      if (err) {
        await showConfigError(err);
        return;
      }

      if (!config.enablePush) {
        outputChannel.show(true);
        outputChannel.appendLine('\n⏭️ Push disabled (enablePush = false)');
        return;
      }

      outputChannel.show(true);
      outputChannel.appendLine(`\n🚀 Push to ${config.apiUrl}`);
      outputChannel.verbose(`Config: url=${config.apiUrl}, syncFolder=${config.syncFolder}, gitHistory=${config.enableGitHistory}, strategy=${config.staleStrategy}, paranoid=${config.paranoidMode}`);

      const confirmMutation: ConfirmMutation | undefined = config.paranoidMode > 0
        ? (() => {
            let count = 0;
            return async (type, desc) => {
              count++;
              if (count < config.paranoidMode) return true;
              const choice = await vscode.window.showWarningMessage(
                `Paranoid Mode: ${type} ${desc}?`,
                { modal: true },
                'Yes', 'No'
              );
              return choice === 'Yes';
            };
          })()
        : undefined;

      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'TRMM: Pushing changes to API...' },
        async () => {
          const result = await pushToApi(
            config.apiUrl,
            config.apiKey,
            config.syncFolder,
            outputChannel,
            config.conflictStrategy,
            makeConflictResolver(),
            confirmMutation,
            config.staleStrategy,
            config.enableScripts,
            config.enableReports,
            config.enableGitHistory,
          );

          if (result.errors.length === 0) {
            vscode.window.showInformationMessage(
              `TRMM: Push complete — ${result.pushed} updated, ${result.created} created, ${result.skipped} unchanged`
            );
          } else {
            vscode.window.showWarningMessage(
              `TRMM: Push finished with ${result.errors.length} errors. Check output for details.`
            );
          }
        }
      );
    })
  );
}

export function registerPushFileCommand(context: vscode.ExtensionContext, outputChannel: Logger) {
  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.pushFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('No active editor');
        return;
      }

      const config = getConfig();
      const err = validateConfig(config);
      if (err) {
        await showConfigError(err);
        return;
      }
      if (!config.enablePush) {
        vscode.window.showWarningMessage('TRMM: Push is disabled (trmm.enablePush = false)');
        return;
      }

      const filePath = editor.document.uri.fsPath;
      const relPath = path.relative(config.syncFolder, filePath);

      outputChannel.show(true);
      outputChannel.appendLine(`\n🚀 Push file: ${relPath}`);

      if (config.paranoidMode === 1) {
        const ok = await vscode.window.showWarningMessage(
          `Paranoid Mode: update script ${relPath} on API?`,
          { modal: true },
          'Yes', 'No'
        );
        if (ok !== 'Yes') {
          outputChannel.appendLine(`  ⏭️ Skipped push (paranoid): ${relPath}`);
          return;
        }
      }

      // Push what is on disk, so unsaved edits are saved first
      if (editor.document.isDirty) await editor.document.save();

      const result = await pushSingleFile(config.apiUrl, config.apiKey, config.syncFolder, filePath, outputChannel, {
        stripMetadata: config.stripMetadata !== false,
        staleStrategy: config.staleStrategy,
      });
      if (result.status === 'pushed') {
        vscode.window.showInformationMessage(`TRMM: ${result.message}`);
      } else if (result.status === 'unchanged') {
        vscode.window.showInformationMessage(`TRMM: ${result.message}`);
      } else if (result.status === 'error') {
        vscode.window.showErrorMessage(`Failed to push: ${result.message}`);
      } else {
        vscode.window.showWarningMessage(`TRMM: ${result.message}`);
      }
    })
  );
}
