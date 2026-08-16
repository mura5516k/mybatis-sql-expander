// UI wiring for the MyBatis SQL expander tool.
//
// IMPORTANT: this file never performs any network I/O (no fetch/XHR/WebSocket,
// no external resources). Everything the user pastes stays in this tab's
// memory and, for persistence between reloads, in localStorage only.
//
// Wrapped in an IIFE so its top-level names never collide with parser.js /
// renderer.js, which are inlined into the same <script> ahead of this file.
(() => {
  const STORAGE_KEY = 'mybatis-sql-expander:v1';
  const TYPES = ['String', 'Integer', 'Long', 'BigDecimal', 'Boolean', 'Date', 'null'];

  const DEFAULT_XML = `SELECT * FROM users
WHERE 1=1
<if test="name != null">
  AND name LIKE #{name}
</if>
<if test="ids != null">
  AND id IN
  <foreach item="i" collection="ids" open="(" close=")" separator=",">
    #{i}
  </foreach>
</if>`;

  const state = {
    xml: '',
    theme: 'dark',
    flags: {},
    paramTypes: {},
    paramValues: {},
    foreachCounts: {},
  };

  let currentAst = null;
  let currentAnalysis = { params: [], foreachNodes: [] };

  const xmlInputEl = document.getElementById('xml-input');
  const errorEl = document.getElementById('parse-error');
  const outputEl = document.getElementById('sql-output');
  const copyBtn = document.getElementById('copy-btn');
  const clearBtn = document.getElementById('clear-btn');
  const themeToggleBtn = document.getElementById('theme-toggle');
  const paramTableBody = document.getElementById('param-table-body');
  const paramEmptyHint = document.getElementById('param-table-empty');
  const branchPanelEl = document.getElementById('branch-panel');
  const foreachPanelEl = document.getElementById('foreach-panel');

  function debounce(fn, ms) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function inferType(name) {
    const n = name.toLowerCase();
    if (n.includes('id') || n.includes('count')) return 'Integer';
    if (n.includes('date') || n.includes('time') || n.includes('at')) return 'Date';
    return 'String';
  }

  function convertValue(type, raw) {
    switch (type) {
      case 'null':
        return null;
      case 'Boolean':
        return raw === 'true';
      case 'Date':
        return raw ? new Date(raw) : null;
      case 'Integer':
      case 'Long':
      case 'BigDecimal':
        return raw === '' || raw === undefined ? null : rawLiteral(raw);
      case 'String':
      default:
        return raw ?? '';
    }
  }

  // ---- error display -------------------------------------------------

  function showError(err) {
    errorEl.textContent = err && err.message ? err.message : String(err);
    errorEl.hidden = false;
  }

  function hideError() {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  // ---- branch panel (if / choose tree) --------------------------------

  function buildBranchHtml(children, depth) {
    let html = '';
    for (const node of children) {
      if (node.type === 'if') {
        const checked = state.flags[node.id] ? 'checked' : '';
        html += `<div class="branch-node" style="margin-left:${depth}em">
          <label class="branch-label">
            <input type="checkbox" data-flag-kind="if" data-flag-id="${escapeHtml(node.id)}" ${checked} />
            <span class="branch-tag">if</span>
            <code class="branch-test">${escapeHtml(node.test)}</code>
          </label>
        </div>`;
        html += buildBranchHtml(node.children, depth + 1);
      } else if (node.type === 'where' || node.type === 'trim' || node.type === 'foreach') {
        html += buildBranchHtml(node.children, depth);
      } else if (node.type === 'choose') {
        const current = state.flags[node.id];
        html += `<div class="branch-node choose-node" style="margin-left:${depth}em">
          <div class="branch-tag">choose</div>`;
        for (const w of node.whens) {
          const value = `when:${w.index}`;
          const checked = current === value ? 'checked' : '';
          html += `<div class="branch-node" style="margin-left:${depth + 1}em">
            <label class="branch-label">
              <input type="radio" name="${escapeHtml(node.id)}" data-flag-kind="choose"
                     data-flag-id="${escapeHtml(node.id)}" value="${value}" ${checked} />
              <span class="branch-tag">when</span>
              <code class="branch-test">${escapeHtml(w.test)}</code>
            </label>
          </div>`;
          html += buildBranchHtml(w.children, depth + 2);
        }
        if (node.otherwise) {
          const checked = current === 'otherwise' ? 'checked' : '';
          html += `<div class="branch-node" style="margin-left:${depth + 1}em">
            <label class="branch-label">
              <input type="radio" name="${escapeHtml(node.id)}" data-flag-kind="choose"
                     data-flag-id="${escapeHtml(node.id)}" value="otherwise" ${checked} />
              <span class="branch-tag">otherwise</span>
            </label>
          </div>`;
          html += buildBranchHtml(node.otherwise.children, depth + 2);
        }
        html += `</div>`;
      }
    }
    return html;
  }

  branchPanelEl.addEventListener('change', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || !el.dataset.flagKind) return;
    const id = el.dataset.flagId;
    if (el.dataset.flagKind === 'if') {
      state.flags[id] = el.checked;
    } else {
      state.flags[id] = el.value;
    }
    scheduleOutputUpdate();
    schedulePersist();
  });

  // ---- foreach panel ---------------------------------------------------

  function buildForeachHtml(foreachNodes) {
    if (foreachNodes.length === 0) return '<p class="muted">foreach はありません</p>';
    return foreachNodes
      .map((f) => {
        const count = state.foreachCounts[f.id] ?? 0;
        return `<div class="foreach-row">
          <label>
            <code>${escapeHtml(f.collection)}</code>
            <span class="muted">(${escapeHtml(f.id)})</span>
            <input type="number" min="0" step="1" inputmode="numeric"
                   data-foreach-id="${escapeHtml(f.id)}" value="${count}" />
          </label>
        </div>`;
      })
      .join('');
  }

  foreachPanelEl.addEventListener('input', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || !el.dataset.foreachId) return;
    let n = parseInt(el.value, 10);
    if (!Number.isFinite(n) || n < 0) n = 0;
    state.foreachCounts[el.dataset.foreachId] = n;
    syncParamTable();
    scheduleOutputUpdate();
    schedulePersist();
  });

  // ---- parameter table ---------------------------------------------------

  function renderNameCell(nameTd, key, meta) {
    nameTd.innerHTML = '';
    const code = document.createElement('code');
    code.textContent = key;
    nameTd.appendChild(code);
    if (meta.isForeachItem) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-foreach';
      badge.textContent = 'foreach';
      nameTd.appendChild(badge);
    }
    if (meta.isDollar) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-dollar';
      badge.textContent = '${}';
      badge.title = 'クォートされずそのまま埋め込まれます';
      nameTd.appendChild(badge);
    }
  }

  function rebuildValueCell(tr, key) {
    const valueTd = tr.querySelector('.param-value');
    valueTd.innerHTML = '';
    const type = state.paramTypes[key];

    if (type === 'null') {
      const span = document.createElement('span');
      span.className = 'muted';
      span.textContent = 'NULL';
      valueTd.appendChild(span);
      return;
    }

    if (type === 'Boolean') {
      const select = document.createElement('select');
      select.setAttribute('aria-label', `${key} の値`);
      for (const v of ['true', 'false']) {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = v;
        select.appendChild(opt);
      }
      if (state.paramValues[key] !== 'true' && state.paramValues[key] !== 'false') {
        state.paramValues[key] = 'false';
      }
      select.value = state.paramValues[key];
      select.addEventListener('change', () => {
        state.paramValues[key] = select.value;
        scheduleOutputUpdate();
        schedulePersist();
      });
      valueTd.appendChild(select);
      return;
    }

    if (type === 'Date') {
      const input = document.createElement('input');
      input.type = 'datetime-local';
      input.step = '1';
      input.setAttribute('aria-label', `${key} の値`);
      input.value = state.paramValues[key] ?? '';
      input.addEventListener('input', () => {
        state.paramValues[key] = input.value;
        scheduleOutputUpdate();
        schedulePersist();
      });
      valueTd.appendChild(input);
      return;
    }

    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.setAttribute('aria-label', `${key} の値`);
    input.value = state.paramValues[key] ?? '';
    input.addEventListener('input', () => {
      state.paramValues[key] = input.value;
      scheduleOutputUpdate();
      schedulePersist();
    });
    valueTd.appendChild(input);
  }

  function buildParamRow(key, meta) {
    const tr = document.createElement('tr');
    tr.dataset.key = key;

    const nameTd = document.createElement('td');
    nameTd.className = 'param-name';
    tr.appendChild(nameTd);
    renderNameCell(nameTd, key, meta);

    const typeTd = document.createElement('td');
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${key} の型`);
    for (const t of TYPES) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      select.appendChild(opt);
    }
    if (!(key in state.paramTypes)) state.paramTypes[key] = inferType(key);
    select.value = state.paramTypes[key];
    select.addEventListener('change', () => {
      state.paramTypes[key] = select.value;
      rebuildValueCell(tr, key);
      scheduleOutputUpdate();
      schedulePersist();
    });
    typeTd.appendChild(select);
    tr.appendChild(typeTd);

    const valueTd = document.createElement('td');
    valueTd.className = 'param-value';
    tr.appendChild(valueTd);
    rebuildValueCell(tr, key);

    return tr;
  }

  function syncParamTable() {
    const desired = [];
    for (const p of currentAnalysis.params) {
      desired.push({ key: p.name, isDollar: p.usedAsDollar, isForeachItem: false });
    }
    for (const f of currentAnalysis.foreachNodes) {
      const count = state.foreachCounts[f.id] ?? 0;
      for (let i = 0; i < count; i++) {
        desired.push({ key: `${f.collection}[${i}]`, isDollar: false, isForeachItem: true });
      }
    }

    const existing = new Map();
    for (const tr of Array.from(paramTableBody.children)) existing.set(tr.dataset.key, tr);

    const desiredKeys = new Set(desired.map((d) => d.key));
    for (const [key, tr] of existing) {
      if (!desiredKeys.has(key)) tr.remove();
    }

    for (const meta of desired) {
      let tr = existing.get(meta.key);
      if (!tr) {
        tr = buildParamRow(meta.key, meta);
      } else {
        renderNameCell(tr.querySelector('.param-name'), meta.key, meta);
      }
      paramTableBody.appendChild(tr);
    }

    paramEmptyHint.hidden = desired.length > 0;
  }

  function buildRenderParams() {
    const params = {};
    for (const p of currentAnalysis.params) {
      const type = state.paramTypes[p.name] ?? inferType(p.name);
      params[p.name] = convertValue(type, state.paramValues[p.name] ?? '');
    }
    for (const f of currentAnalysis.foreachNodes) {
      const count = state.foreachCounts[f.id] ?? 0;
      const arr = [];
      for (let i = 0; i < count; i++) {
        const key = `${f.collection}[${i}]`;
        const type = state.paramTypes[key] ?? inferType(f.collection);
        arr.push(convertValue(type, state.paramValues[key] ?? ''));
      }
      params[f.collection] = arr;
    }
    return params;
  }

  // ---- main pipeline ---------------------------------------------------

  function reparseAndRender() {
    let ast;
    try {
      ast = parseMybatisXml(state.xml);
    } catch (err) {
      showError(err);
      return;
    }
    hideError();
    currentAst = ast;
    currentAnalysis = analyzeParams(ast);
    branchPanelEl.innerHTML = buildBranchHtml(ast.children, 0) || '<p class="muted">if / choose はありません</p>';
    foreachPanelEl.innerHTML = buildForeachHtml(currentAnalysis.foreachNodes);
    syncParamTable();
    updateOutput();
  }

  function updateOutput() {
    if (!currentAst) return;
    try {
      const params = buildRenderParams();
      outputEl.value = renderSql(currentAst, params, state.flags);
    } catch (err) {
      showError(err);
    }
  }

  const scheduleReparse = debounce(reparseAndRender, 250);
  const scheduleOutputUpdate = debounce(updateOutput, 80);
  const schedulePersist = debounce(persist, 300);

  // ---- persistence ---------------------------------------------------

  function persist() {
    const payload = {
      xml: state.xml,
      theme: state.theme,
      flags: state.flags,
      paramTypes: state.paramTypes,
      paramValues: state.paramValues,
      foreachCounts: state.foreachCounts,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // storage unavailable/full: silently skip persistence
    }
  }

  function restore() {
    let saved = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch {
      saved = null;
    }

    if (saved && typeof saved === 'object') {
      state.xml = typeof saved.xml === 'string' ? saved.xml : DEFAULT_XML;
      state.theme = saved.theme === 'light' ? 'light' : 'dark';
      state.flags = saved.flags && typeof saved.flags === 'object' ? saved.flags : {};
      state.paramTypes = saved.paramTypes && typeof saved.paramTypes === 'object' ? saved.paramTypes : {};
      state.paramValues = saved.paramValues && typeof saved.paramValues === 'object' ? saved.paramValues : {};
      state.foreachCounts =
        saved.foreachCounts && typeof saved.foreachCounts === 'object' ? saved.foreachCounts : {};
    } else {
      state.xml = DEFAULT_XML;
    }

    xmlInputEl.value = state.xml;
    applyTheme(state.theme);
    reparseAndRender();
  }

  // ---- theme -----------------------------------------------------------

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    themeToggleBtn.textContent = theme === 'dark' ? '☀ ライト表示' : '☽ ダーク表示';
    themeToggleBtn.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
  }

  themeToggleBtn.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(state.theme);
    persist();
  });

  // ---- copy --------------------------------------------------------------

  copyBtn.addEventListener('click', async () => {
    const text = outputEl.value;
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        outputEl.focus();
        outputEl.select();
        ok = document.execCommand('copy');
        outputEl.setSelectionRange(0, 0);
      } catch {
        ok = false;
      }
    }
    const original = copyBtn.textContent;
    copyBtn.textContent = ok ? 'コピーしました' : 'コピーに失敗しました';
    copyBtn.disabled = true;
    setTimeout(() => {
      copyBtn.textContent = original;
      copyBtn.disabled = false;
    }, 1500);
  });

  // ---- clear -------------------------------------------------------------

  clearBtn.addEventListener('click', () => {
    if (!confirm('入力とすべての設定をクリアしますか？')) return;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    state.xml = '';
    state.flags = {};
    state.paramTypes = {};
    state.paramValues = {};
    state.foreachCounts = {};
    currentAst = null;
    currentAnalysis = { params: [], foreachNodes: [] };

    xmlInputEl.value = '';
    hideError();
    outputEl.value = '';
    branchPanelEl.innerHTML = '<p class="muted">if / choose はありません</p>';
    foreachPanelEl.innerHTML = '<p class="muted">foreach はありません</p>';
    syncParamTable();
    xmlInputEl.focus();
  });

  // ---- wire the main textarea --------------------------------------------

  xmlInputEl.addEventListener('input', () => {
    state.xml = xmlInputEl.value;
    scheduleReparse();
    schedulePersist();
  });

  restore();
})();
