export function getWebviewHtml(configValid: boolean, configError?: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
:root {
  --bg: var(--vscode-editor-background, #1e1e1e);
  --fg: var(--vscode-editor-foreground, #d4d4d4);
  --input-bg: var(--vscode-input-background, #3c3c3c);
  --input-fg: var(--vscode-input-foreground, #cccccc);
  --input-border: var(--vscode-input-border, #555);
  --border: var(--vscode-panel-border, #444);
  --dropdown-bg: var(--vscode-dropdown-background, #3c3c3c);
  --dropdown-border: var(--vscode-dropdown-border, #555);
  --btn-bg: var(--vscode-button-background, #0e639c);
  --btn-fg: var(--vscode-button-foreground, #ffffff);
  --btn-hover: var(--vscode-button-hoverBackground, #1177bb);
  --btn-secondary: var(--vscode-button-secondaryBackground, #3a3d41);
  --btn-secondary-hover: var(--vscode-button-secondaryHoverBackground, #45494e);
  --focus-border: var(--vscode-focusBorder, #007fd4);
  --badge-bg: var(--vscode-badge-background, #4d4d4d);
  --badge-fg: var(--vscode-badge-foreground, #ffffff);
  --error-fg: var(--vscode-errorForeground, #f48771);
  --scrollbar-bg: var(--vscode-scrollbarSlider-background, #424242);
  --scrollbar-hover: var(--vscode-scrollbarSlider-hoverBackground, #4f4f4f);
  --font-family: var(--vscode-font-family, -apple-system, sans-serif);
  --font-size: var(--vscode-font-size, 13px);
  --input-font-family: var(--vscode-editor-font-family, monospace);
}
body {
  font-family: var(--font-family);
  font-size: var(--font-size);
  color: var(--fg);
  background: var(--bg);
  overflow: hidden;
  height: 100vh;
  display: flex;
  flex-direction: column;
}
#no-script { display: flex; align-items: center; justify-content: center; height: 100%; padding: 16px; text-align: center; color: var(--error-fg); }
#no-script .reason { display: block; font-size: 11px; opacity: 0.7; margin-top: 6px; font-family: var(--input-font-family); }
#no-config { display: none; align-items: center; justify-content: center; height: 100%; padding: 16px; text-align: center; color: var(--fg); }
#no-config .detail { display: block; font-size: 11px; opacity: 0.7; margin-top: 6px; font-family: var(--input-font-family); }
#no-config code { font-family: var(--input-font-family); background: var(--input-bg); padding: 1px 4px; border-radius: 2px; }
#editor-panel { display: none; flex-direction: column; height: 100vh; }
#format-badge { display: inline-block; font-size: 10px; padding: 1px 5px; border-radius: 2px; background: var(--badge-bg); color: var(--badge-fg); margin-left: 4px; }
#scroll-area { flex: 1; overflow-y: auto; padding: 8px; }
#scroll-area::-webkit-scrollbar { width: 6px; }
#scroll-area::-webkit-scrollbar-thumb { background: var(--scrollbar-bg); border-radius: 3px; }
#scroll-area::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-hover); }

.field-group { margin-bottom: 8px; }
.field-label { display: block; margin-bottom: 2px; font-size: 11px; text-transform: uppercase; opacity: 0.8; font-weight: 600; }
.field-label .required { color: var(--error-fg); }
input[type="text"], input[type="number"], textarea, select {
  width: 100%;
  padding: 4px 6px;
  background: var(--input-bg);
  color: var(--input-fg);
  border: 1px solid var(--input-border);
  border-radius: 2px;
  font-family: var(--font-family);
  font-size: var(--font-size);
  outline: none;
}
input:focus, textarea:focus, select:focus { border-color: var(--focus-border); }
textarea { resize: vertical; min-height: 28px; }
select { cursor: pointer; appearance: none; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Cpath fill='%23ccc' d='M2 3l3 4 3-4'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 6px center; padding-right: 20px; }
input[type="checkbox"] { accent-color: var(--focus-border); cursor: pointer; }
.checkbox-group { display: flex; align-items: center; gap: 6px; cursor: pointer; margin-top: 4px; }
.checkbox-group label { cursor: pointer; font-size: var(--font-size); }

/* Multi-select */
.multi-select { position: relative; }
.multi-select-trigger {
  display: flex; flex-wrap: wrap; gap: 3px; align-items: center;
  min-height: 24px; padding: 2px 4px;
  background: var(--input-bg); color: var(--input-fg);
  border: 1px solid var(--input-border); border-radius: 2px; cursor: pointer;
}
.multi-select-trigger:focus { border-color: var(--focus-border); }
.multi-chip {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 1px 5px; font-size: 11px;
  background: var(--badge-bg); color: var(--badge-fg); border-radius: 2px;
}
.multi-chip-remove { cursor: pointer; opacity: 0.7; font-weight: bold; }
.multi-chip-remove:hover { opacity: 1; }
.multi-select-placeholder { opacity: 0.5; font-size: var(--font-size); }
.multi-select-dropdown {
  display: none; position: absolute; top: 100%; left: 0; right: 0; z-index: 10;
  max-height: 140px; overflow-y: auto;
  background: var(--dropdown-bg); border: 1px solid var(--dropdown-border);
  border-radius: 2px; margin-top: 2px;
}
.multi-select-dropdown.open { display: block; }
.multi-select-option {
  display: flex; align-items: center; gap: 6px;
  padding: 4px 8px; cursor: pointer;
}
.multi-select-option:hover { background: rgba(255,255,255,0.08); }
.multi-select-option input[type="checkbox"] { margin: 0; }

/* Sortable list (args, env vars) */
.sortable-container { border: 1px solid var(--input-border); border-radius: 2px; background: var(--input-bg); }
.sortable-container:focus-within { border-color: var(--focus-border); }
.sortable-item {
  display: flex; align-items: center; gap: 4px;
  padding: 3px 6px; border-bottom: 1px solid var(--input-border);
  cursor: default; user-select: none;
}
.sortable-item:last-child { border-bottom: none; }
.sortable-item.dragging { opacity: 0.4; }
.sortable-item.drag-over { border-top: 2px solid var(--focus-border); }
.drag-handle {
  cursor: grab; opacity: 0.5; font-size: 14px; line-height: 1; padding: 0 2px; flex-shrink: 0;
  display: flex; align-items: center;
}
.drag-handle:active { cursor: grabbing; }
.item-text {
  flex: 1; font-family: var(--input-font-family); font-size: var(--font-size);
  overflow: hidden; text-overflow: ellipsis; white-space: pre; min-width: 0;
}
.sortable-edit-input {
  flex: 1; border: none !important; outline: none; padding: 0 !important;
  background: transparent !important;
  color: var(--input-fg); font-family: var(--input-font-family); font-size: var(--font-size);
}
.item-remove {
  cursor: pointer; opacity: 0.6; font-weight: bold; font-size: 14px; line-height: 1; flex-shrink: 0;
  padding: 0 4px; color: var(--error-fg);
}
.item-remove:hover { opacity: 1; }
.sortable-add-wrap { display: flex; border-top: 1px solid var(--input-border); }
.sortable-add-input {
  flex: 1; border: none !important; outline: none; padding: 4px 6px !important;
  background: transparent !important;
  color: var(--input-fg); font-family: var(--input-font-family); font-size: var(--font-size);
}

/* Bottom bar */
#bottom-bar {
  padding: 8px;
  border-top: 1px solid var(--border);
  background: var(--bg);
}
#agent-select-wrap { position: relative; margin-bottom: 6px; display: flex; gap: 4px; align-items: center; }
#agent-search { flex: 1; padding: 4px 6px; background: var(--input-bg); color: var(--input-fg); border: 1px solid var(--input-border); border-radius: 2px; font-family: var(--font-family); font-size: var(--font-size); outline: none; }
#agent-refresh { background: none; border: 1px solid var(--input-border); border-radius: 2px; color: var(--fg); cursor: pointer; padding: 3px 6px; font-size: 14px; line-height: 1; display: flex; align-items: center; }
#agent-refresh:hover { background: var(--input-bg); }
#agent-refresh:disabled { opacity: 0.4; cursor: default; }
#agent-search:focus { border-color: var(--focus-border); }
#agent-dropdown {
  display: none; position: absolute; top: 0; left: 0; right: 0; z-index: 10;
  max-height: 150px; overflow-y: auto;
  background: var(--dropdown-bg); border: 1px solid var(--dropdown-border);
  border-radius: 2px; margin-bottom: 4px;
  transform: translateY(-100%);
}
#agent-dropdown.open { display: block; }
.agent-group-header { padding: 3px 8px; font-size: 10px; font-weight: 600; text-transform: uppercase; opacity: 0.5; letter-spacing: 0.5px; }
.agent-group-header.client { margin-top: 4px; }
.agent-group-header.site { padding-left: 18px; opacity: 0.4; font-size: 10px; text-transform: none; }
.agent-option { padding: 3px 8px 3px 32px; cursor: pointer; font-size: var(--font-size); }
.agent-option:hover { background: rgba(255,255,255,0.08); }
.agent-option.selected { background: rgba(255,255,255,0.12); }
.agent-option .agent-plat { opacity: 0.6; font-size: 11px; margin-left: 4px; }
.agent-option .agent-status { float: right; font-size: 10px; opacity: 0.7; text-transform: uppercase; }
.agent-option .agent-status.online { color: var(--vscode-testing-iconPassed, #73c991); opacity: 1; }
#agent-selected { display: none; font-size: 11px; padding: 2px 6px; opacity: 0.7; margin-bottom: 4px; }
#agent-loading { display: none; text-align: center; padding: 4px; opacity: 0.6; font-size: 11px; }
#agent-error { display: none; color: var(--error-fg); font-size: 11px; padding: 4px; text-align: center; }
#action-buttons { display: flex; gap: 4px; }
#action-buttons button {
  flex: 1; padding: 5px 8px;
  border: none; border-radius: 2px; cursor: pointer;
  font-family: var(--font-family); font-size: var(--font-size);
  text-align: center;
}
#btn-test-agent { background: var(--btn-bg); color: var(--btn-fg); }
#btn-test-agent:hover:not(:disabled) { background: var(--btn-hover); }
#btn-test-server { background: var(--btn-secondary); color: var(--btn-fg); }
#btn-test-server:hover:not(:disabled) { background: var(--btn-secondary-hover); }
#action-buttons button:disabled { opacity: 0.4; cursor: default; }

#header-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
#header-bar .title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  opacity: 0.7;
}
#btn-settings {
  background: none;
  border: none;
  color: var(--fg);
  cursor: pointer;
  padding: 2px 4px;
  font-size: 14px;
  opacity: 0.6;
  border-radius: 2px;
}
#btn-settings:hover {
  opacity: 1;
  background: var(--input-bg);
}

</style>
</head>
<body>

<div id="header-bar">
  <span class="title">TRMM Script Editor</span>
  <button id="btn-settings" title="TRMM Settings">⚙</button>
</div>

<div id="no-script">Open a TRMM script file to edit metadata<span class="reason" id="no-script-reason"></span></div>
<div id="no-config">Configure settings to enable script editing<span class="detail" id="no-config-detail"></span> — <a href="#" id="open-settings-link">Open Settings</a></div>

<script>var __initConfigValid=${configValid},__initConfigError=${JSON.stringify(configError||'')};</script>

<div id="editor-panel">
  <div id="scroll-area">
    <div class="field-group">
      <label class="field-label">Name <span class="required">*</span></label>
      <input type="text" id="field-name" autocomplete="off">
    </div>

    <div class="field-group">
      <label class="field-label">Description</label>
      <textarea id="field-description" rows="2"></textarea>
    </div>

    <div class="field-group">
      <label class="field-label">Shell Type</label>
      <select id="field-shell">
        <option value="powershell">PowerShell</option>
        <option value="python">Python</option>
        <option value="cmd">Batch (CMD)</option>
        <option value="shell">Shell (Bash)</option>
        <option value="nushell">Nushell</option>
        <option value="deno">Deno (JS/TS)</option>
      </select>
    </div>

    <div class="field-group">
      <label class="field-label">Supported Platforms</label>
      <div class="multi-select" id="field-platforms">
        <div class="multi-select-trigger" tabindex="0" id="platforms-trigger">
          <span class="multi-select-placeholder" id="platforms-placeholder">All supported if blank</span>
        </div>
        <div class="multi-select-dropdown" id="platforms-dropdown"></div>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">Category</label>
      <div class="multi-select" id="field-category">
        <input type="text" id="category-input" placeholder="Select or type new..." autocomplete="off">
        <div class="multi-select-dropdown" id="category-dropdown"></div>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">Script Arguments</label>
      <div class="sortable-container" id="args-container">
        <div id="args-list"></div>
        <div class="sortable-add-wrap">
          <input class="sortable-add-input" id="args-input" placeholder="Add argument..." autocomplete="off">
        </div>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">Environment Variables</label>
      <div class="sortable-container" id="env-container">
        <div id="env-list"></div>
        <div class="sortable-add-wrap">
          <input class="sortable-add-input" id="env-input" placeholder="Add variable (KEY=VALUE)..." autocomplete="off">
        </div>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">Timeout (seconds)</label>
      <input type="number" id="field-timeout" min="5" value="90">
    </div>

    <div class="field-group">
      <label class="field-label">Syntax</label>
      <textarea id="field-syntax" rows="3"></textarea>
    </div>

    <div class="field-group">
      <div class="checkbox-group">
        <input type="checkbox" id="field-run-as-user">
        <label for="field-run-as-user">Run As User (Windows only)</label>
      </div>
    </div>
  </div>

  <div id="bottom-bar">
    <div id="agent-select-wrap">
      <input type="text" id="agent-search" placeholder="Search agents..." autocomplete="off">
      <button id="agent-refresh" title="Refresh agent list">&olarr;</button>
      <div id="agent-selected"></div>
      <div id="agent-loading">Loading agents...</div>
      <div id="agent-error"></div>
      <div id="agent-dropdown"></div>
    </div>
    <div id="action-buttons">
      <button id="btn-test-agent" disabled>Test on Agent</button>
      <button id="btn-test-server" disabled>Test on Server</button>
    </div>
  </div>
</div>

<script>
(function() {
  const vscode = acquireVsCodeApi();
  let metadata = null;
  let hasScript = false;
  let configValid = typeof __initConfigValid !== 'undefined' ? __initConfigValid : false;
  let configError = typeof __initConfigError !== 'undefined' ? __initConfigError : '';
  let agents = [];
  let selectedAgentId = null;
  let categories = [];

  const platformOptions = ['Windows', 'Linux', 'macOS'];
  let selectedPlatforms = [];
  let selectedCategory = '';
  let argsList = [];
  let envList = [];
  let fieldGeneration = 0;

  const el = id => document.getElementById(id);

  function send(type, data) { vscode.postMessage({ type, ...data }); }

  if (!configValid) {
    el('no-script').style.display = 'none';
    el('editor-panel').style.display = 'none';
    el('no-config').style.display = 'flex';
    el('no-config-detail').textContent = configError || '';
  }

  function sendField(field, value) {
    const gen = ++fieldGeneration;
    setTimeout(() => {
      if (gen !== fieldGeneration) return;
      if (!hasScript) return;
      send('updateField', { field, value });
    }, 400);
  }

  if (el('open-settings-link')) {
    el('open-settings-link').addEventListener('click', function(e) {
      e.preventDefault();
      send('openSettings', {});
    });
  }

  // --- Field change handlers ---
  el('field-name').addEventListener('input', function() { sendField('name', this.value); });
  el('field-description').addEventListener('input', function() { sendField('description', this.value); });
  el('field-shell').addEventListener('change', function() { sendField('shell', this.value); });
  el('field-timeout').addEventListener('change', function() { sendField('default_timeout', String(this.value)); });
  el('field-syntax').addEventListener('input', function() { sendField('syntax', this.value); });
  el('field-run-as-user').addEventListener('change', function() { sendField('run_as_user', this.checked ? 'true' : 'false'); });

  // --- Supported Platforms multi-select ---
  function renderPlatformOptions() {
    const dd = el('platforms-dropdown');
    dd.innerHTML = platformOptions.map(p => \`
      <label class="multi-select-option">
        <input type="checkbox" value="\${escapeHtml(p)}" \${selectedPlatforms.includes(p) ? 'checked' : ''}>
        \${escapeHtml(p)}
      </label>
    \`).join('');
    dd.querySelectorAll('input[type="checkbox"]').forEach(cb => {
      cb.addEventListener('change', function() {
        if (this.checked) {
          if (!selectedPlatforms.includes(this.value)) selectedPlatforms.push(this.value);
        } else {
          selectedPlatforms = selectedPlatforms.filter(p => p !== this.value);
        }
        renderPlatformTrigger();
        sendField('supported_platforms', JSON.stringify(selectedPlatforms));
      });
    });
  }

  function renderPlatformTrigger() {
    const trigger = el('platforms-trigger');
    const placeholder = el('platforms-placeholder');
    const chips = trigger.querySelectorAll('.multi-chip');
    chips.forEach(c => c.remove());
    placeholder.textContent = selectedPlatforms.length ? '' : 'All supported if blank';
    selectedPlatforms.forEach(p => {
      const chip = document.createElement('span');
      chip.className = 'multi-chip';
      chip.innerHTML = \`\${escapeHtml(p)} <span class="multi-chip-remove" data-value="\${escapeHtml(p)}">&times;</span>\`;
      chip.querySelector('.multi-chip-remove').addEventListener('click', function(e) {
        e.stopPropagation();
        selectedPlatforms = selectedPlatforms.filter(x => x !== this.dataset.value);
        renderPlatformTrigger();
        renderPlatformOptions();
        sendField('supported_platforms', JSON.stringify(selectedPlatforms));
      });
      trigger.insertBefore(chip, placeholder);
    });
  }

  el('platforms-trigger').addEventListener('click', function() {
    el('platforms-dropdown').classList.toggle('open');
  });
  el('platforms-trigger').addEventListener('blur', function() {
    setTimeout(() => el('platforms-dropdown').classList.remove('open'), 150);
  });
  renderPlatformOptions();
  renderPlatformTrigger();

  // --- Category input ---
  el('category-input').addEventListener('focus', function() {
    renderCategoryDropdown(this.value);
    el('category-dropdown').classList.add('open');
  });
  el('category-input').addEventListener('blur', function() {
    setTimeout(() => el('category-dropdown').classList.remove('open'), 200);
  });
  el('category-input').addEventListener('input', function() {
    renderCategoryDropdown(this.value);
    el('category-dropdown').classList.add('open');
  });
  el('category-input').addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      const val = this.value.trim();
      selectedCategory = val;
      el('category-dropdown').classList.remove('open');
      this.blur();
      sendField('category', val);
    }
  });
  el('category-input').addEventListener('change', function() {
    const val = this.value.trim();
    if (val !== selectedCategory) {
      selectedCategory = val;
      sendField('category', val);
    }
  });

  function renderCategoryDropdown(filter) {
    const dd = el('category-dropdown');
    let list;
    const f = (filter || '').toLowerCase();
    if (f) {
      list = categories.filter(c => c.toLowerCase().includes(f));
      const exact = categories.some(c => c.toLowerCase() === f);
      if (!exact) list = [{ _new: true, name: filter }, ...list];
    } else if (categories.length > 0) {
      list = categories;
    } else {
      list = [];
    }
    if (list.length === 0 && f) {
      list = [{ _new: true, name: filter }];
    } else if (list.length === 0) {
      list = [{ _new: false, name: 'No categories found' }];
    }
    dd.innerHTML = list.map(item => {
      if (item._new) return \`<div class="multi-select-option" data-value="\${escapeHtml(item.name)}">+ Add "\${escapeHtml(item.name)}"</div>\`;
      if (item._new === false) return \`<div class="multi-select-option" style="opacity:0.5;cursor:default">\${escapeHtml(item.name)}</div>\`;
      return \`<div class="multi-select-option" data-value="\${escapeHtml(item)}">\${escapeHtml(item)}</div>\`;
    }).join('');
    dd.querySelectorAll('.multi-select-option[data-value]').forEach(opt => {
      opt.addEventListener('mousedown', function(e) {
        e.preventDefault();
        selectedCategory = this.dataset.value;
        el('category-input').value = selectedCategory;
        el('category-dropdown').classList.remove('open');
        el('category-input').blur();
        sendField('category', selectedCategory);
      });
    });
  }

  // --- Sortable list (args, env vars) ---
  function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function initSortableList(containerId) {
    const container = el(containerId);
    const listEl = document.createElement('div');
    listEl.className = 'sortable-item-list';
    container.insertBefore(listEl, container.querySelector('.sortable-add-wrap'));
    const addInput = container.querySelector('.sortable-add-input');
    let draggedIndex = null;
    let _list = [];
    let _onChange = null;

    addInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = this.value.trim();
        if (val) {
          _list.push(val);
          this.value = '';
          render();
          _onChange && _onChange(_list);
        }
      }
    });

    addInput.addEventListener('blur', function() {
      const val = this.value.trim();
      if (val) {
        _list.push(val);
        this.value = '';
        render();
        _onChange && _onChange(_list);
      }
    });

    return { setData };

    function setData(list, onChange) {
      _list = list;
      _onChange = onChange;
      render();
    }

    function render() {
      listEl.innerHTML = _list.map((v, i) => \`
        <div class="sortable-item" draggable="true" data-index="\${i}">
          <span class="drag-handle">&#x283F;</span>
          <span class="item-text">\${escapeHtml(v)}</span>
          <span class="item-remove" data-index="\${i}">&times;</span>
        </div>
      \`).join('');

      listEl.querySelectorAll('.sortable-item').forEach(item => {
        item.addEventListener('dragstart', function(e) {
          draggedIndex = parseInt(this.dataset.index);
          this.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
        });
        item.addEventListener('dragend', function() {
          this.classList.remove('dragging');
          listEl.querySelectorAll('.sortable-item').forEach(el => el.classList.remove('drag-over'));
          draggedIndex = null;
        });
        item.addEventListener('dragover', function(e) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          listEl.querySelectorAll('.sortable-item').forEach(el => el.classList.remove('drag-over'));
          if (parseInt(this.dataset.index) !== draggedIndex) {
            this.classList.add('drag-over');
          }
        });
        item.addEventListener('dragleave', function() {
          this.classList.remove('drag-over');
        });
        item.addEventListener('drop', function(e) {
          e.preventDefault();
          listEl.querySelectorAll('.sortable-item').forEach(el => el.classList.remove('drag-over'));
          if (draggedIndex === null) return;
          const fromIdx = draggedIndex;
          const toIdx = parseInt(this.dataset.index);
          if (fromIdx === toIdx) return;
          const item = _list.splice(fromIdx, 1)[0];
          _list.splice(toIdx, 0, item);
          draggedIndex = null;
          render();
          _onChange && _onChange(_list);
        });
      });

      listEl.querySelectorAll('.item-remove').forEach(btn => {
        btn.addEventListener('click', function() {
          const idx = parseInt(this.dataset.index);
          _list.splice(idx, 1);
          render();
          _onChange && _onChange(_list);
        });
      });

      listEl.querySelectorAll('.item-text').forEach(span => {
        span.addEventListener('dblclick', function() {
          const item = this.closest('.sortable-item');
          const idx = parseInt(item.dataset.index);
          const oldVal = _list[idx];
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'sortable-edit-input';
          input.value = oldVal;
          this.replaceWith(input);
          input.focus();
          input.select();

          function finishEdit() {
            const newVal = input.value.trim();
            if (newVal && newVal !== oldVal) {
              _list[idx] = newVal;
            }
            render();
            _onChange && _onChange(_list);
          }

          input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); finishEdit(); }
            if (e.key === 'Escape') { e.preventDefault(); render(); }
            e.stopPropagation();
          });
          input.addEventListener('blur', function() {
            finishEdit();
          });
        });
      });
    }
  }

  // --- Init sortable lists once ---
  const argsSortable = initSortableList('args-container');
  const envSortable = initSortableList('env-container');

  // --- Agent search ---
  el('agent-search').addEventListener('focus', function() {
    renderAgentDropdown(this.value.toLowerCase());
    el('agent-dropdown').classList.add('open');
  });
  el('agent-search').addEventListener('blur', function() {
    setTimeout(() => el('agent-dropdown').classList.remove('open'), 150);
  });
  el('agent-search').addEventListener('input', function() {
    renderAgentDropdown(this.value.toLowerCase());
    el('agent-dropdown').classList.add('open');
  });
  el('agent-refresh').addEventListener('click', function() {
    this.disabled = true;
    send('getAgents', {});
    setTimeout(() => { el('agent-refresh').disabled = false; }, 2000);
  });

  function renderAgentDropdown(filter) {
    const dd = el('agent-dropdown');
    const list = agents.filter(a => !filter || a.hostname.toLowerCase().includes(filter) || (a.agent_id && String(a.agent_id).toLowerCase().includes(filter)));

    const clients = {};
    list.forEach(a => {
      const c = a.client_name || '(no client)';
      const s = a.site_name || '(no site)';
      if (!clients[c]) clients[c] = {};
      if (!clients[c][s]) clients[c][s] = [];
      clients[c][s].push(a);
    });

    const hostCounts = {};
    agents.forEach(a => { hostCounts[a.hostname] = (hostCounts[a.hostname] || 0) + 1; });

    let html = '';
    const clientKeys = Object.keys(clients).sort();
    clientKeys.forEach((c, ci) => {
      html += \`<div class="agent-group-header client">\${escapeHtml(c)}</div>\`;
      const siteKeys = Object.keys(clients[c]).sort();
      siteKeys.forEach(s => {
        html += \`<div class="agent-group-header site">\${escapeHtml(s)}</div>\`;
        // Online agents first; repeated hostnames get a short id so they can be told apart
        const rank = a => (a.status === 'online' ? 0 : a.status === 'offline' ? 1 : 2);
        clients[c][s].slice().sort((x, y) => rank(x) - rank(y) || String(x.hostname).localeCompare(String(y.hostname))).forEach(a => {
          const dup = (hostCounts[a.hostname] || 0) > 1;
          const idHint = dup ? ' · ' + String(a.agent_id).slice(-6) : '';
          const statusHtml = a.status
            ? '<span class="agent-status ' + escapeHtml(a.status) + '">' + escapeHtml(a.status) + '</span>'
            : '';
          html += \`<div class="agent-option \${String(a.agent_id) === selectedAgentId ? 'selected' : ''}" data-id="\${escapeHtml(a.agent_id)}">
            \${escapeHtml(a.hostname)}<span class="agent-plat">\${escapeHtml((a.plat || '') + idHint)}</span>\${statusHtml}
          </div>\`;
        });
      });
    });
    dd.innerHTML = html;
    dd.querySelectorAll('.agent-option').forEach(el => {
      el.addEventListener('mousedown', function(e) {
        e.preventDefault();
        const id = this.dataset.id;
        selectAgent(id);
      });
    });
  }

  function selectAgent(id) {
    const agent = agents.find(a => String(a.agent_id) === id);
    if (!agent) return;
    selectedAgentId = id;
    el('agent-search').value = agent.hostname;
    el('agent-dropdown').classList.remove('open');
    const info = agent.hostname + (agent.plat ? '  ' + agent.plat : '');
    el('agent-selected').textContent = 'Selected: ' + info;
    el('agent-selected').style.display = 'block';
    updateButtons();
  }

  function updateButtons() {
    const hasBody = hasScript && metadata && metadata.script_body;
    el('btn-test-agent').disabled = !selectedAgentId || !hasBody;
    el('btn-test-server').disabled = !hasBody;
  }

  // --- Test actions ---
  el('btn-test-agent').addEventListener('click', function() {
    if (!selectedAgentId || !hasScript) return;
    send('testOnAgent', { agentId: selectedAgentId });
  });

  el('btn-test-server').addEventListener('click', function() {
    if (!hasScript) return;
    send('testOnServer', {});
  });

  // --- Message handler ---
  window.addEventListener('message', event => {
    const msg = event.data;
    switch (msg.type) {
      case 'init':
        configValid = msg.configValid;
        if (!configValid) {
          el('no-script').style.display = 'none';
          el('editor-panel').style.display = 'none';
          el('no-config').style.display = 'flex';
          el('no-config-detail').textContent = msg.configError || '';
        }
        break;

      case 'metadataUpdate':
        fieldGeneration++;
        hasScript = msg.hasScript;
        metadata = msg.metadata;
        if (!configValid) {
          el('no-script').style.display = 'none';
          el('editor-panel').style.display = 'none';
          el('no-config').style.display = 'flex';
          return;
        }
        if (!hasScript || !metadata) {
          el('editor-panel').style.display = 'none';
          el('no-script').style.display = 'flex';
          el('no-config').style.display = 'none';
          el('no-script-reason').textContent = msg.reason || '';
          return;
        }
        el('no-script').style.display = 'none';
        el('no-config').style.display = 'none';
        el('editor-panel').style.display = 'flex';

        // Update form fields
        el('field-name').value = metadata.name || '';
        el('field-description').value = metadata.description || '';
        el('field-shell').value = metadata.shell || 'powershell';
        el('field-timeout').value = metadata.default_timeout || 90;
        el('field-syntax').value = metadata.syntax || '';
        el('field-run-as-user').checked = !!metadata.run_as_user;

        // Platforms
        selectedPlatforms = (metadata.supported_platforms || []).filter(p => platformOptions.includes(p));
        renderPlatformOptions();
        renderPlatformTrigger();

        // Category
        selectedCategory = metadata.category || '';
        el('category-input').value = selectedCategory;

        // Args
        argsList.length = 0;
        (metadata.args || []).forEach(a => argsList.push(a));
        argsSortable.setData(argsList, (list) => {
          sendField('args', JSON.stringify(list));
        });

        // Env vars
        envList.length = 0;
        (metadata.env_vars || []).forEach(e => envList.push(e));
        envSortable.setData(envList, (list) => {
          sendField('env_vars', JSON.stringify(list));
        });

        updateButtons();
        break;

      case 'agentsUpdate':
        agents = msg.agents || [];
        el('agent-loading').style.display = 'none';
        el('agent-error').style.display = 'none';
        el('agent-search').disabled = false;
        el('agent-search').placeholder = 'Search agents...';
        if (selectedAgentId && !agents.some(a => String(a.agent_id) === selectedAgentId)) {
          selectedAgentId = null;
          el('agent-selected').style.display = 'none';
          el('agent-search').value = '';
        }
        renderAgentDropdown(el('agent-search').value.toLowerCase());
        break;

      case 'agentsLoading':
        el('agent-loading').style.display = 'block';
        el('agent-error').style.display = 'none';
        el('agent-search').disabled = true;
        el('agent-search').placeholder = 'Loading...';
        break;

      case 'agentsError':
        el('agent-loading').style.display = 'none';
        el('agent-error').textContent = msg.error || 'Failed to load agents';
        el('agent-error').style.display = 'block';
        el('agent-search').disabled = false;
        el('agent-search').placeholder = 'Search agents...';
        break;

      case 'categoriesUpdate':
        categories = msg.categories || [];
        break;
    }
  });

  // --- Click-outside for dropdowns ---
  document.addEventListener('click', function(e) {
    if (!el('field-platforms').contains(e.target)) {
      el('platforms-dropdown').classList.remove('open');
    }
    if (!el('field-category').contains(e.target)) {
      el('category-dropdown').classList.remove('open');
    }
    if (!el('agent-select-wrap').contains(e.target)) {
      el('agent-dropdown').classList.remove('open');
    }
  });

  // --- Notify ready ---
  send('ready');

  // --- Settings button ---
  el('btn-settings').addEventListener('click', () => {
    send('openSettings');
  });
})();
</script>
</body>
</html>`;
}
