import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) } }));

import { TrmmApi } from '../api/trmmApi';
import { startFakeTrmm, FakeTrmmServer } from './helpers/fakeTrmmServer';

let srv: FakeTrmmServer;
beforeEach(async () => {
  srv = await startFakeTrmm();
  TrmmApi.retryBaseMs = 5;
});
afterEach(async () => { await srv.close(); });

describe('TrmmApi over HTTP', () => {
  it('retries GET on 503 and 429, honouring Retry-After', async () => {
    srv.addScript({ name: 'A' });
    srv.faults.push({ method: 'GET', path: /^\/scripts\/$/, status: 503, times: 2 });
    srv.faults.push({ method: 'GET', path: /^\/scripts\/$/, status: 429, times: 1, headers: { 'Retry-After': '0' } });
    const scripts = await new TrmmApi(srv.url, srv.key).fetchScripts();
    expect(scripts.map(s => s.name)).toEqual(['A']);
    expect(srv.requests.filter(r => r.path === '/scripts/')).toHaveLength(4);
  });

  it('retries PUT after a dropped connection', async () => {
    const s = srv.addScript({ name: 'A' });
    srv.faults.push({ method: 'PUT', path: /^\/scripts\/\d+\/$/, status: 0, times: 1, drop: true });
    await new TrmmApi(srv.url, srv.key).updateScript(s.id, { description: 'new' });
    expect(srv.scripts[0].description).toBe('new');
  });

  it('never retries POST, so a script is not created twice', async () => {
    srv.faults.push({ method: 'POST', path: /^\/scripts\/$/, status: 503, times: 1 });
    await expect(new TrmmApi(srv.url, srv.key).createScript({
      name: 'A', description: '', shell: 'powershell', category: '', script_body: 'x', args: [], env_vars: [],
      default_timeout: 90, run_as_user: false, syntax: '', favorite: false, hidden: false, supported_platforms: [],
    })).rejects.toThrow();
    expect(srv.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    expect(srv.scripts).toHaveLength(0);
  });

  it('gives up after the retry limit', async () => {
    srv.faults.push({ method: 'GET', path: /^\/scripts\/$/, status: 502, times: 10 });
    await expect(new TrmmApi(srv.url, srv.key).fetchScripts()).rejects.toThrow(/502/);
    expect(srv.requests).toHaveLength(1 + TrmmApi.maxRetries);
  });

  it('explains authentication failures', async () => {
    await expect(new TrmmApi(srv.url, 'wrong').fetchScripts()).rejects.toThrow(/Authentication failed \(HTTP 401\).*trmm\.apiKey/);
  });

  it('includes the reason the API gives for a rejected request', async () => {
    srv.snippets.push({ id: 1, name: 'Taken', code: 'x' });
    await expect(new TrmmApi(srv.url, srv.key).createSnippet({ name: 'Taken', code: 'y' }))
      .rejects.toThrow(/400.*already exists/);
  });

  it('runs Test on Server on the real endpoint and passes the API message through', async () => {
    const api = new TrmmApi(srv.url, srv.key);
    const payload = { timeout: 30, args: [], shell: 'shell', run_as_user: false, env_vars: [] };
    const r = await api.testOnServer({ ...payload, code: '#!/bin/sh\necho hi' });
    expect(r.stdout).toContain('echo hi');
    expect(srv.requests.some(q => q.path === '/core/serverscript/test/')).toBe(true);
    await expect(api.testOnServer({ ...payload, code: 'echo hi' })).rejects.toThrow(/Missing shebang/);
  });

  it('explains when the server has server scripts turned off', async () => {
    srv.faults.push({ method: 'POST', path: /^\/core\/serverscript\/test\/$/, status: 404, times: 1 });
    await expect(new TrmmApi(srv.url, srv.key).testOnServer({ code: '#!/bin/sh', timeout: 30, args: [], shell: 'shell', run_as_user: false, env_vars: [] }))
      .rejects.toThrow(/Server scripts are not available/);
  });

  it('handles a large agent list', async () => {
    for (let i = 0; i < 3000; i++) {
      srv.agents.push({ agent_id: `id-${i}`, hostname: `host-${i}`, plat: 'windows', status: i % 3 ? 'offline' : 'online', client_name: `C${i % 40}`, site_name: 'S' });
    }
    const agents = await new TrmmApi(srv.url, srv.key).fetchAgents();
    expect(agents).toHaveLength(3000);
  });
});
