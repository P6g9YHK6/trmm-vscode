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
});
