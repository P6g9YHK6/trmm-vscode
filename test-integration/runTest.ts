// Starts the fake TRMM server, prepares a throwaway VS Code profile pointing at it, and
// runs the mocha suite inside a real VS Code (VSCODE_EXECUTABLE, or a downloaded stable).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';
import { startFakeTrmm } from '../src/__tests__/helpers/fakeTrmmServer';

async function main() {
  const root = path.resolve(__dirname, '..', '..');
  const srv = await startFakeTrmm('integration-key');
  srv.addScript({ name: 'Hello', category: 'Checks', script_body: 'Write-Host hello' });
  srv.snippets.push({ id: 900, name: 'Helper', code: 'function Helper {}' });
  srv.agents.push({ agent_id: 'agent-1', hostname: 'host-1', plat: 'windows', client_name: 'C', site_name: 'S' });

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trmm-int-'));
  const userData = path.join(work, 'user-data');
  const syncFolder = path.join(work, 'sync');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.mkdirSync(syncFolder);
  fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
    'trmm.apiUrl': srv.url,
    'trmm.apiKey': srv.key,
    'trmm.syncFolder': syncFolder,
    'trmm.autoPush': true,
    'trmm.paranoidMode': 0,
    'trmm.enableGitHistory': false,
    'trmm.enableReports': false,
    'git.enabled': false,
    'workbench.startupEditor': 'none',
    'security.workspace.trust.enabled': false,
  }, null, 2));

  // The suite talks to the fake server through this file
  const statePath = path.join(work, 'state.json');
  fs.writeFileSync(statePath, JSON.stringify({ url: srv.url, key: srv.key, syncFolder }));

  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE || undefined,
      version: process.env.VSCODE_EXECUTABLE ? undefined : 'stable',
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(__dirname, 'suite', 'index'),
      extensionTestsEnv: { TRMM_INTEGRATION_STATE: statePath },
      launchArgs: [syncFolder, '--user-data-dir', userData, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
    });
  } finally {
    await srv.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
