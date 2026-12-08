import * as http from 'http';
import { AddressInfo } from 'net';

// In-memory TRMM API over real HTTP, for tests that go through axios, the CLI binary or
// a VS Code instance. Faults can be queued per route to simulate outages.

export interface FakeScript {
  id: number;
  name: string;
  description: string;
  shell: string;
  category: string;
  script_body: string;
  script_type: string;
  args: string[];
  env_vars: string[];
  default_timeout: number;
  run_as_user: boolean;
  syntax: string;
  favorite: boolean;
  hidden: boolean;
  supported_platforms: string[];
}

export interface Fault {
  method: string;
  path: RegExp;
  status: number;
  times: number;
  headers?: Record<string, string>;
  // Close the socket instead of answering
  drop?: boolean;
}

export interface FakeTrmmServer {
  url: string;
  key: string;
  scripts: FakeScript[];
  snippets: { id: number; name: string; code: string; desc?: string }[];
  reports: Record<string, any>[];
  agents: Record<string, unknown>[];
  requests: { method: string; path: string; body?: any }[];
  faults: Fault[];
  addScript(over: Partial<FakeScript>): FakeScript;
  close(): Promise<void>;
}

export async function startFakeTrmm(key = 'test-key'): Promise<FakeTrmmServer> {
  let nextId = 1;
  const state: Omit<FakeTrmmServer, 'url' | 'close' | 'addScript'> = {
    key, scripts: [], snippets: [], reports: [], agents: [], requests: [], faults: [],
  };

  const addScript = (over: Partial<FakeScript>): FakeScript => {
    const s: FakeScript = {
      id: nextId++, name: 'Script', description: '', shell: 'powershell', category: '', script_body: '',
      script_type: 'userdefined', args: [], env_vars: [], default_timeout: 90, run_as_user: false,
      syntax: '', favorite: false, hidden: false, supported_platforms: [], ...over,
    };
    state.scripts.push(s);
    return s;
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const method = req.method || 'GET';
      const url = new URL(req.url || '/', 'http://x');
      const p = url.pathname;
      let body: any;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
      state.requests.push({ method, path: p, body });

      const fault = state.faults.find(f => f.times > 0 && f.method === method && f.path.test(p));
      if (fault) {
        fault.times--;
        if (fault.drop) { req.socket.destroy(); return; }
        res.writeHead(fault.status, { 'Content-Type': 'application/json', ...fault.headers });
        res.end(JSON.stringify({ detail: 'fault' }));
        return;
      }

      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (req.headers['x-api-key'] !== state.key) return send(401, { detail: 'Invalid API key' });

      // Test-only: lets a test running in another process see what the server received
      if (method === 'GET' && p === '/__test__/requests') return send(200, state.requests.slice(0, -1));
      if (method === 'GET' && p === '/__test__/state') return send(200, { scripts: state.scripts, snippets: state.snippets });

      let m: RegExpMatchArray | null;
      if (method === 'GET' && p === '/agents/') return send(200, state.agents);
      if (method === 'GET' && p === '/scripts/') {
        return send(200, state.scripts.map(({ script_body: _b, ...h }) => h));
      }
      if (method === 'POST' && p === '/scripts/') {
        addScript(body);
        return send(200, `${body.name} was added!`);
      }
      if ((m = p.match(/^\/scripts\/(\d+)\/download\/$/)) && method === 'GET') {
        const s = state.scripts.find(x => x.id === +m![1]);
        return s ? send(200, { filename: `${s.name}.ps1`, code: s.script_body }) : send(404, { detail: 'Not found.' });
      }
      if ((m = p.match(/^\/scripts\/(\d+)\/$/))) {
        const i = state.scripts.findIndex(x => x.id === +m![1]);
        if (i === -1) return send(404, { detail: 'Not found.' });
        if (method === 'PUT') { Object.assign(state.scripts[i], body); return send(200, 'saved'); }
        if (method === 'DELETE') { state.scripts.splice(i, 1); return send(200, 'deleted'); }
      }
      if (p === '/scripts/snippets/') {
        if (method === 'GET') return send(200, state.snippets);
        if (method === 'POST') {
          if (state.snippets.some(s => s.name === body.name)) return send(400, { name: ['script snippet with this name already exists.'] });
          state.snippets.push({ id: nextId++, ...body });
          return send(200, 'Script snippet was saved successfully');
        }
      }
      if ((m = p.match(/^\/scripts\/snippets\/(\d+)\/$/))) {
        const i = state.snippets.findIndex(x => x.id === +m![1]);
        if (i === -1) return send(404, { detail: 'Not found.' });
        if (method === 'PUT') { Object.assign(state.snippets[i], body); return send(200, 'saved'); }
        if (method === 'DELETE') { state.snippets.splice(i, 1); return send(200, 'deleted'); }
      }
      // Like TRMM: report text fields are whitespace-trimmed on save, scripts are not
      if (body && typeof body === 'object' && p.startsWith('/reporting/templates/')) {
        for (const k of ['template_md', 'template_css', 'template_variables']) {
          if (typeof body[k] === 'string') body[k] = body[k].trim();
        }
      }
      if (p === '/reporting/templates/') {
        if (method === 'GET') return send(200, state.reports);
        if (method === 'POST') { const r = { id: nextId++, ...body }; state.reports.push(r); return send(200, r); }
      }
      if ((m = p.match(/^\/reporting\/templates\/(\d+)\/$/))) {
        const i = state.reports.findIndex(x => x.id === +m![1]);
        if (i === -1) return send(404, { detail: 'Not found.' });
        if (method === 'GET') return send(200, state.reports[i]);
        if (method === 'PUT') { Object.assign(state.reports[i], body); return send(200, state.reports[i]); }
        if (method === 'DELETE') { state.reports.splice(i, 1); return send(200, 'deleted'); }
      }
      if (method === 'POST' && p === '/core/serverscript/test/') {
        if (!String(body.code).startsWith('#!')) return send(400, 'Missing shebang!');
        return send(200, { stdout: `server: ${body.code}`, stderr: '', retcode: 0, execution_time: '0.0100' });
      }
      if (method === 'POST' && (m = p.match(/^\/scripts\/([^/]+)\/test\/$/))) {
        return send(200, { stdout: `ran on ${m[1]}: ${body.code}`, stderr: '', retcode: 0, execution_time: 0.1 });
      }
      send(404, { detail: 'Not found.' });
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    addScript,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  });
}
