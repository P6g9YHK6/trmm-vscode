import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getConfig, validateConfig, showConfigError } from '../utils/config';
import { Logger } from '../logger';
import {
  extractOrgFromUrl, validateRepoUrl, cloneRepo, resolveImportDir, importRepoContents,
} from '../sync/importRepo';

export { extractOrgFromUrl, getRelativeDir, generateName, validateRepoUrl } from '../sync/importRepo';

async function promptForRepoUrl(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    prompt: 'Git repo URL (any format: https, ssh, git://)',
    placeHolder: 'https://github.com/acme-sre/toolkit.git',
    validateInput: (v: string) => v.trim().length > 0 ? null : 'URL is required',
  });
}

async function promptForSubfolder(): Promise<string> {
  const val = await vscode.window.showInputBox({
    prompt: 'Subfolder within repo to import (leave empty for root)',
    placeHolder: 'scripts/linux/',
  });
  return (val || '').replace(/^\/+|\/+$/g, '');
}

export function registerImportFromGitCommand(context: vscode.ExtensionContext, outputChannel: Logger) {
  context.subscriptions.push(
    vscode.commands.registerCommand('trmm.importFromGit', async () => {
      const config = getConfig();
      const err = validateConfig(config);
      if (err) {
        await showConfigError(err);
        return;
      }

      const repoUrl = await promptForRepoUrl();
      if (!repoUrl) return;

      const validationError = validateRepoUrl(repoUrl);
      if (validationError) {
        vscode.window.showErrorMessage(validationError);
        return;
      }

      const subfolder = await promptForSubfolder();
      const org = extractOrgFromUrl(repoUrl);

      const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'trmm-import-'));
      outputChannel.show(true);
      outputChannel.appendLine(`\n📥 Importing from ${repoUrl}`);
      outputChannel.appendLine(`   Org: ${org}, Subfolder: /${subfolder}`);

      try {
        outputChannel.appendLine('   Cloning...');
        cloneRepo(repoUrl, tmpDir, false);

        const targetDir = resolveImportDir(tmpDir, subfolder);
        if (!targetDir) {
          vscode.window.showErrorMessage(`Subfolder "${subfolder}" not found in repo`);
          return;
        }

        const { imported, renamed, skipped, errors } = importRepoContents(targetDir, config.syncFolder, org);

        vscode.window.showInformationMessage(
          `TRMM: Imported ${imported.filter(i => !i.startsWith('reports/')).length} scripts`
          + `${imported.some(i => i.startsWith('reports/')) ? ` and ${imported.filter(i => i.startsWith('reports/')).length} reports` : ''}`
          + `${renamed.length ? ` (${renamed.length} renamed)` : ''}`
        );

        outputChannel.appendLine(`\n📊 Import complete:`);
        outputChannel.appendLine(`   ✅ Imported: ${imported.length} (${imported.filter(i => i.startsWith('reports/')).length} reports, ${imported.filter(i => !i.startsWith('reports/')).length} scripts)`);
        if (renamed.length > 0) outputChannel.appendLine(`   🔄 Renamed (collision): ${renamed.length}`);
        if (skipped.length > 0) outputChannel.appendLine(`   ⏭️ Skipped: ${skipped.length}`);
        if (errors.length > 0) outputChannel.appendLine(`   ❌ Errors: ${errors.length}`);

      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        vscode.window.showErrorMessage(`Import failed: ${msg}`);
        outputChannel.appendLine(`   ❌ ${msg}`);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    })
  );
}
