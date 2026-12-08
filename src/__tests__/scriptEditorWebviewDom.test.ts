import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { getWebviewHtml } from '../views/scriptEditorWebview';

const PAYLOAD = '<img src=x onerror="window.pwned=1">"\'><b>x</b>';

function render() {
  const posted: unknown[] = [];
  const dom = new JSDOM(getWebviewHtml(true), {
    runScripts: 'dangerously',
    beforeParse(window) {
      (window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m), getState: () => undefined, setState: () => undefined });
    },
  });
  const send = (data: unknown) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
  return { dom, doc: dom.window.document, send, posted };
}

describe('editor panel rendering with hostile values', () => {
  it('shows agent and client names as text, never as markup', () => {
    const { doc, send } = render();
    send({ type: 'agentsUpdate', agents: [{ agent_id: PAYLOAD, hostname: PAYLOAD, plat: PAYLOAD, client_name: PAYLOAD, site_name: PAYLOAD }] });
    expect(doc.querySelectorAll('img, b').length).toBe(0);
    expect(doc.body.textContent).toContain('<img src=x onerror=');
  });

  it('shows category names as text, never as markup', () => {
    const { dom, doc, send } = render();
    send({
      type: 'metadataUpdate', hasScript: true,
      metadata: { name: 'A', description: '', shell: 'powershell', category: PAYLOAD, supported_platforms: ['Windows', PAYLOAD], args: [], env_vars: [PAYLOAD], default_timeout: 90, run_as_user: false, syntax: '', ids: {}, _hasApiId: true, _format: 'line' },
    });
    send({ type: 'categoriesUpdate', categories: [PAYLOAD] });
    const input = doc.getElementById('category-input') as HTMLInputElement;
    input.dispatchEvent(new dom.window.Event('focus'));
    input.value = '<img src=y onerror=1>';
    input.dispatchEvent(new dom.window.Event('input'));
    expect(doc.querySelectorAll('img, b').length).toBe(0);
    expect((dom.window as any).pwned).toBeUndefined();
  });

  it('keeps the agent id intact when one is picked', () => {
    const { dom, doc, send, posted } = render();
    send({ type: 'metadataUpdate', hasScript: true, metadata: { name: 'A', description: '', shell: 'powershell', category: '', supported_platforms: [], args: [], env_vars: [], default_timeout: 90, run_as_user: false, syntax: '', ids: {}, script_body: 'echo hi', _hasApiId: true, _format: 'line' } });
    send({ type: 'agentsUpdate', agents: [{ agent_id: 'abc"def', hostname: 'host', client_name: 'c', site_name: 's' }] });
    const option = doc.querySelector('.agent-option') as HTMLElement;
    expect(option.dataset.id).toBe('abc"def');
    option.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
    const button = doc.getElementById('btn-test-agent') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    button.click();
    expect(posted).toContainEqual({ type: 'testOnAgent', agentId: 'abc"def' });
  });

  it('lists online agents first and tells apart agents with the same hostname', () => {
    const { doc, send } = render();
    send({ type: 'agentsUpdate', agents: [
      { agent_id: 'aaaaaaaaa111111', hostname: 'Player-1', plat: 'linux', status: 'overdue', client_name: 'C', site_name: 'S' },
      { agent_id: 'bbbbbbbbb222222', hostname: 'Player-1', plat: 'linux', status: 'online', client_name: 'C', site_name: 'S' },
      { agent_id: 'ccccccccc333333', hostname: 'Unique', plat: 'windows', status: 'offline', client_name: 'C', site_name: 'S' },
    ] });
    const options = [...doc.querySelectorAll('.agent-option')] as HTMLElement[];
    expect(options.map(o => o.dataset.id)).toEqual(['bbbbbbbbb222222', 'ccccccccc333333', 'aaaaaaaaa111111']);
    expect(options[0].textContent).toContain('222222');
    expect(options[0].querySelector('.agent-status')!.textContent).toBe('online');
    expect(options[1].textContent).not.toContain('333333');
  });

  it('renders a few thousand agents quickly', () => {
    const { doc, send } = render();
    const agents = Array.from({ length: 3000 }, (_, i) => ({ agent_id: `id-${i}`, hostname: `host-${i % 1000}`, plat: 'windows', status: i % 3 ? 'offline' : 'online', client_name: `C${i % 40}`, site_name: 'S' }));
    const t0 = Date.now();
    send({ type: 'agentsUpdate', agents });
    expect(doc.querySelectorAll('.agent-option')).toHaveLength(3000);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});
