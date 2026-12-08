import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as vscode from 'vscode';

const state = JSON.parse(fs.readFileSync(process.env.TRMM_INTEGRATION_STATE!, 'utf8')) as { url: string; key: string; syncFolder: string };

function api<T>(p: string): Promise<T> {
  return new Promise((resolve, reject) => {
    http.get(`${state.url}${p}`, { headers: { 'X-API-KEY': state.key } }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
}

async function waitFor(check: () => Promise<boolean> | boolean, what: string, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 200));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const serverScript = async (name: string) =>
  (await api<{ scripts: { name: string; script_body: string; category: string }[] }>('/__test__/state')).scripts.find(s => s.name === name);

async function openAndEdit(file: string, from: string, to: string): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(file);
  const editor = await vscode.window.showTextDocument(doc);
  const text = doc.getText();
  const at = text.indexOf(from);
  assert.ok(at >= 0, `"${from}" not found in ${file}`);
  await editor.edit(b => b.replace(new vscode.Range(doc.positionAt(at), doc.positionAt(at + from.length)), to));
  return editor;
}

describe('TRMM extension in VS Code', () => {
  const ext = vscode.extensions.getExtension('P6g9YHK6.trmm-vscode')!;
  const hello = path.join(state.syncFolder, 'scripts', 'Checks', 'Hello.ps1');

  before(async () => {
    await ext.activate();
  });

  it('registers every contributed command even with the setup prompt still open', async () => {
    const all = await vscode.commands.getCommands(true);
    const contributed: string[] = ext.packageJSON.contributes.commands.map((c: { command: string }) => c.command);
    for (const c of contributed) assert.ok(all.includes(c), `${c} is not registered`);
  });

  it('moves the API key from settings into SecretStorage', () => {
    assert.strictEqual(vscode.workspace.getConfiguration('trmm').inspect('apiKey')?.globalValue, undefined);
  });

  it('pulls scripts and snippets', async () => {
    await vscode.commands.executeCommand('trmm.pull');
    assert.ok(fs.existsSync(hello), 'script not pulled');
    assert.ok(fs.existsSync(path.join(state.syncFolder, 'snippets', 'Helper.ps1')), 'snippet not pulled');
    assert.match(fs.readFileSync(hello, 'utf8'), /TRMM METADATA BEGIN/);
  });

  it('opens the editor panel in the secondary side bar', async () => {
    const all = await vscode.commands.getCommands(true);
    assert.ok(all.includes('workbench.view.extension.trmm'), 'the TRMM view container is not registered');
    await vscode.commands.executeCommand('trmm.openEditor');
  });

  it('auto-pushes a script when it is saved', async () => {
    const diskHash = () => /code_hash:\s*(\S+)/.exec(fs.readFileSync(hello, 'utf8'))?.[1];
    const before = diskHash();
    const editor = await openAndEdit(hello, 'Write-Host hello', 'Write-Host saved');
    await editor.document.save();
    // Auto-push rewrites the file with the new hash after the upload, wait for that too
    // or it races the next test on slow runners
    await waitFor(async () => (await serverScript('Hello'))?.script_body === 'Write-Host saved' && diskHash() !== before, 'auto-push');
  });

  it('Push Current File saves a dirty editor and pushes it', async () => {
    await vscode.workspace.getConfiguration('trmm').update('autoPush', false, vscode.ConfigurationTarget.Global);
    const editor = await openAndEdit(hello, 'Write-Host saved', 'Write-Host pushed');
    assert.ok(editor.document.isDirty);
    await vscode.commands.executeCommand('trmm.pushFile');
    assert.strictEqual(editor.document.isDirty, false);
    assert.strictEqual((await serverScript('Hello'))?.script_body, 'Write-Host pushed');
  });

  it('Push Current File refuses to overwrite a change made on the server', async () => {
    // Someone edits the script in TRMM
    const s = await serverScript('Hello');
    await new Promise<void>((resolve, reject) => {
      const id = (s as unknown as { id: number }).id;
      const req = http.request(`${state.url}/scripts/${id}/`, { method: 'PUT', headers: { 'X-API-KEY': state.key, 'Content-Type': 'application/json' } }, res => { res.resume(); res.on('end', () => resolve()); });
      req.on('error', reject);
      req.end(JSON.stringify({ script_body: 'Write-Host theirs' }));
    });
    await openAndEdit(hello, 'Write-Host pushed', 'Write-Host mine');
    await vscode.commands.executeCommand('trmm.pushFile');
    assert.strictEqual((await serverScript('Hello'))?.script_body, 'Write-Host theirs');
  });

  it('Push All creates a new script from a subfolder file', async () => {
    const file = path.join(state.syncFolder, 'scripts', 'Tools', 'Disk', 'New Script.ps1');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'Write-Host new');
    await vscode.commands.executeCommand('trmm.push');
    const created = await serverScript('New Script');
    assert.ok(created, 'not created');
    assert.strictEqual(created!.category, 'Tools/Disk');
  });

  it('auto-push ignores files outside the sync folder', async () => {
    await vscode.workspace.getConfiguration('trmm').update('autoPush', true, vscode.ConfigurationTarget.Global);
    const sibling = `${state.syncFolder.replace(/[\\/]+$/, '')}2`;
    const copy = path.join(sibling, 'scripts', 'Checks', 'Hello.ps1');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(hello, copy);
    const before = (await api<unknown[]>('/__test__/requests')).length;
    const editor = await openAndEdit(copy, 'Write-Host', 'Write-Host sibling');
    await editor.document.save();
    await new Promise(r => setTimeout(r, 1500));
    const after = await api<{ method: string }[]>('/__test__/requests');
    assert.deepStrictEqual(after.slice(before).filter(r => r.method !== 'GET'), []);
    // Windows keeps the folder busy while the file is open or watched
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.rmSync(sibling, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('runs a full sync, keeping the local side of the open conflict', async () => {
    // Hello.ps1 was changed on both sides above; "ask" would wait on a quick pick
    await vscode.workspace.getConfiguration('trmm').update('conflictStrategy', 'local', vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('trmm.sync');
    assert.match(fs.readFileSync(hello, 'utf8'), /Write-Host mine/);
  });
});
