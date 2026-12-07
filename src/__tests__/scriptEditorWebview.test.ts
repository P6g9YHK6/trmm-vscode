import { describe, it, expect } from 'vitest';
import { getWebviewHtml } from '../views/scriptEditorWebview';

describe('getWebviewHtml', () => {
  it('embeds configValid=true when config is valid', () => {
    const html = getWebviewHtml(true);
    expect(html).toContain('__initConfigValid=true');
  });

  it('embeds configValid=false when config is invalid', () => {
    const html = getWebviewHtml(false);
    expect(html).toContain('__initConfigValid=false');
  });

  it('embeds the config error message', () => {
    const html = getWebviewHtml(false, 'trmm.apiUrl is not configured');
    expect(html).toContain('__initConfigError');
    expect(html).toContain('trmm.apiUrl is not configured');
  });

  it('embeds empty config error when none given', () => {
    const html = getWebviewHtml(true);
    expect(html).toContain('__initConfigError=""');
  });

  it('includes Open Settings link in no-config div', () => {
    const html = getWebviewHtml(false, 'trmm.apiKey is missing');
    expect(html).toContain('Open Settings');
    expect(html).toContain('id="open-settings-link"');
  });

  it('immediately hides no-script and editor-panel when config is invalid', () => {
    const html = getWebviewHtml(false, 'missing config');
    expect(html).toContain("el('no-script').style.display = 'none'");
    expect(html).toContain("el('editor-panel').style.display = 'none'");
    expect(html).toContain("el('no-config').style.display = 'flex'");
  });
});

describe('webview escaping', () => {
  it('escapes every interpolated value written through innerHTML', async () => {
    const { getWebviewHtml } = await import('../views/scriptEditorWebview');
    const html = getWebviewHtml(true);
    const assignments = html.split('innerHTML =').slice(1).map(part => part.split(/;\s*\n/)[0]);
    const htmlBuilds = html.split('html +=').slice(1).map(part => part.split(/;\s*\n/)[0]);
    for (const chunk of [...assignments, ...htmlBuilds]) {
      const values = [...chunk.matchAll(/\$\{([^}]*)\}/g)].map(m => m[1].trim());
      for (const v of values) {
        // *Html variables hold markup already built from escaped values
        const safe = v.startsWith('escapeHtml(') || v === 'i' || v === 'html' || /Html$/.test(v) || v.includes("? 'checked'") || v.includes("? 'selected'");
        expect(safe, `unescaped value in innerHTML: \${${v}}`).toBe(true);
      }
    }
  });
});
