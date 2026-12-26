(() => {
  // @ts-ignore - provided by VS Code Webview runtime
  const vscode = acquireVsCodeApi();

  const state = {
    proxyRunning: false,
    proxyPort: null,
    terminalCaptureEnabled: true,
    vscodeProxyEnabled: false,
    paused: false,
    entries: [],
    selectedId: null,
    activeTab: 'overview',
    traces: {},
    tracingIds: {},
  };

  const el = {
    btnProxy: document.getElementById('btnProxy'),
    proxyBadge: document.getElementById('proxyBadge'),
    btnTerminal: document.getElementById('btnTerminal'),
    btnVscodeProxy: document.getElementById('btnVscodeProxy'),
    btnComposer: document.getElementById('btnComposer'),
    btnPause: document.getElementById('btnPause'),
    btnClear: document.getElementById('btnClear'),
    btnExport: document.getElementById('btnExport'),
    noticeBar: document.getElementById('noticeBar'),
    composerPanel: document.getElementById('composerPanel'),
    reqMethod: document.getElementById('reqMethod'),
    reqUrl: document.getElementById('reqUrl'),
    reqHeaders: document.getElementById('reqHeaders'),
    reqBody: document.getElementById('reqBody'),
    btnSendRequest: document.getElementById('btnSendRequest'),
    filterText: document.getElementById('filterText'),
    filterProto: document.getElementById('filterProto'),
    filterSource: document.getElementById('filterSource'),
    entryCount: document.getElementById('entryCount'),
    trafficBody: document.getElementById('trafficBody'),
    emptyState: document.getElementById('emptyState'),
    detailPlaceholder: document.getElementById('detailPlaceholder'),
    detailContent: document.getElementById('detailContent'),
    detailMethod: document.getElementById('detailMethod'),
    detailStatus: document.getElementById('detailStatus'),
    detailUrl: document.getElementById('detailUrl'),
    tabBody: document.getElementById('tabBody'),
  };

  let noticeTimer = null;

  function showNotice(level, message) {
    el.noticeBar.className = `notice ${level === 'info' ? '' : level}`;
    el.noticeBar.textContent = message;
    el.noticeBar.classList.remove('hidden');
    if (noticeTimer) {
      clearTimeout(noticeTimer);
    }
    noticeTimer = setTimeout(() => {
      el.noticeBar.classList.add('hidden');
    }, 6000);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(ts) {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour12: false });
  }

  function statusClass(entry) {
    if (entry.state === 'pending') return 'status-pending';
    if (entry.state === 'error' || (entry.statusCode && entry.statusCode >= 400)) return 'status-err';
    if (entry.statusCode && entry.statusCode >= 300) return 'status-redir';
    if (entry.statusCode && entry.statusCode >= 200) return 'status-ok';
    return 'status-pending';
  }

  function tryPrettyJson(text, contentType) {
    if (!text) return '';
    const trimmed = text.trim();
    const looksJson =
      (contentType && contentType.toLowerCase().includes('json')) ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[');
    if (!looksJson) {
      return text;
    }
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }

  function getFilteredEntries() {
    const q = el.filterText.value.trim().toLowerCase();
    const proto = el.filterProto.value;
    const source = el.filterSource.value;

    return state.entries.filter((entry) => {
      if (proto !== 'ALL' && entry.protocol !== proto) return false;
      if (source !== 'ALL' && entry.source !== source) return false;
      if (!q) return true;
      const hay = `${entry.method} ${entry.statusCode ?? ''} ${entry.host} ${entry.path} ${entry.url}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function renderToolbar() {
    el.btnProxy.textContent = state.proxyRunning ? 'Stop Proxy' : 'Start Proxy';
    if (state.proxyRunning) {
      el.proxyBadge.textContent = `127.0.0.1:${state.proxyPort}`;
      el.proxyBadge.className = 'badge badge-on';
    } else {
      el.proxyBadge.textContent = 'Stopped';
      el.proxyBadge.className = 'badge badge-off';
    }

    el.btnTerminal.textContent = `Terminal: ${state.terminalCaptureEnabled ? 'ON' : 'OFF'}`;
    el.btnTerminal.classList.toggle('btn-active', state.terminalCaptureEnabled);

    el.btnVscodeProxy.textContent = `VS Code Proxy: ${state.vscodeProxyEnabled ? 'ON' : 'OFF'}`;
    el.btnVscodeProxy.classList.toggle('btn-active', state.vscodeProxyEnabled);

    el.btnPause.textContent = state.paused ? 'Resume' : 'Pause';
    el.btnPause.classList.toggle('btn-active', state.paused);
  }

  function renderTable() {
    const list = getFilteredEntries();
    el.entryCount.textContent = `${list.length} ${list.length === 1 ? 'entry' : 'entries'}`;
    el.emptyState.classList.toggle('hidden', list.length > 0);

    const rows = list
      .slice()
      .reverse()
      .map((entry) => {
        const selected = entry.id === state.selectedId ? 'selected' : '';
        const statusText =
          entry.state === 'error'
            ? 'ERR'
            : entry.statusCode !== undefined
            ? String(entry.statusCode)
            : '...';
        const durText =
          entry.state === 'pending'
            ? '...'
            : entry.durationMs >= 1000
            ? `${(entry.durationMs / 1000).toFixed(1)} s`
            : `${entry.durationMs} ms`;
        const sizeTotal = (entry.responseSize || 0) + (entry.source === 'proxy-tunnel' ? entry.requestSize || 0 : 0);

        return `<tr class="${selected}" data-id="${escapeHtml(entry.id)}">
          <td>${escapeHtml(formatTime(entry.timestamp))}</td>
          <td><strong>${escapeHtml(entry.method)}</strong></td>
          <td class="${statusClass(entry)}">${escapeHtml(statusText)}</td>
          <td>${escapeHtml(entry.protocol)}</td>
          <td title="${escapeHtml(entry.host)}">${escapeHtml(entry.host)}</td>
          <td title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
          <td>${escapeHtml(formatBytes(sizeTotal))}</td>
          <td>${escapeHtml(durText)}</td>
        </tr>`;
      })
      .join('');

    el.trafficBody.innerHTML = rows;
  }

  function renderKvTable(obj) {
    const entries = Object.entries(obj || {});
    if (entries.length === 0) {
      return '<p style="color: var(--vscode-descriptionForeground);">None</p>';
    }
    return `<table class="kv-table">${entries
      .map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`)
      .join('')}</table>`;
  }

  function renderTimings(timings) {
    if (!timings || !timings.totalMs) {
      return '';
    }
    const max = Math.max(timings.totalMs, 1);
    const items = [
      ['DNS', timings.dnsMs],
      ['TCP', timings.tcpMs],
      ['TLS', timings.tlsMs],
      ['TTFB', timings.ttfbMs],
      ['Total', timings.totalMs],
    ].filter(([, val]) => val !== undefined);

    return `<div class="section-title">Timing Breakdown</div>${items
      .map(([label, val]) => {
        const pct = Math.min(100, Math.max(2, Math.round((val / max) * 100)));
        return `<div class="timing-row">
          <span>${escapeHtml(label)}</span>
          <div class="timing-bar-track"><div class="timing-bar-fill" style="width:${pct}%"></div></div>
          <span>${val} ms</span>
        </div>`;
      })
      .join('')}`;
  }

  function renderDetail() {
    const entry = state.entries.find((e) => e.id === state.selectedId);
    if (!entry) {
      el.detailPlaceholder.classList.remove('hidden');
      el.detailContent.classList.add('hidden');
      return;
    }

    el.detailPlaceholder.classList.add('hidden');
    el.detailContent.classList.remove('hidden');

    el.detailMethod.textContent = entry.method;
    el.detailStatus.textContent =
      entry.state === 'error'
        ? 'ERROR'
        : entry.statusCode !== undefined
        ? `${entry.statusCode} ${entry.statusMessage || ''}`.trim()
        : 'PENDING';
    el.detailStatus.className = `pill ${statusClass(entry)}`;
    el.detailUrl.textContent = entry.url;
    el.detailUrl.title = entry.url;

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
    });

    if (state.activeTab === 'overview') {
      const noteHtml = entry.note ? `<div class="note-box">${escapeHtml(entry.note)}</div>` : '';
      const errHtml = entry.error
        ? `<div class="note-box" style="border-color: rgba(248,81,73,.5); background: rgba(248,81,73,.14);"><strong>Error:</strong> ${escapeHtml(entry.error)}</div>`
        : '';

      el.tabBody.innerHTML = `${noteHtml}${errHtml}
        <div class="section-title">General</div>
        ${renderKvTable({
          URL: entry.url,
          Method: entry.method,
          Protocol: entry.protocol,
          Source: entry.source,
          Status: entry.statusCode !== undefined ? `${entry.statusCode} ${entry.statusMessage || ''}` : entry.state,
          'Remote Address': entry.remoteIp ? `${entry.remoteIp}:${entry.remotePort ?? ''}` : `(port ${entry.remotePort ?? '?'})`,
          'Request Size': formatBytes(entry.requestSize),
          'Response Size': formatBytes(entry.responseSize),
          Duration: `${entry.durationMs} ms`,
          Timestamp: new Date(entry.timestamp).toISOString(),
        })}
        ${renderTimings(entry.timings)}`;
    } else if (state.activeTab === 'request') {
      const bodyText = entry.requestBody
        ? escapeHtml(tryPrettyJson(entry.requestBody, entry.requestHeaders?.['content-type']))
        : '(empty)';
      const trunc = entry.requestBodyTruncated ? '<p class="field-label">Body truncated to configured maxBodyBytes.</p>' : '';
      el.tabBody.innerHTML = `
        <div class="section-title">Request Headers</div>
        ${renderKvTable(entry.requestHeaders)}
        <div class="section-title">Request Body</div>
        ${trunc}
        <pre class="code-block">${bodyText}</pre>`;
    } else if (state.activeTab === 'response') {
      const bodyText = entry.responseBody
        ? escapeHtml(tryPrettyJson(entry.responseBody, entry.responseHeaders?.['content-type']))
        : entry.source === 'proxy-tunnel'
        ? '(encrypted TLS tunnel payload — use a direct request or HTTP to inspect body)'
        : '(empty)';
      const trunc = entry.responseBodyTruncated ? '<p class="field-label">Body truncated to configured maxBodyBytes.</p>' : '';
      el.tabBody.innerHTML = `
        <div class="section-title">Response Headers</div>
        ${renderKvTable(entry.responseHeaders)}
        <div class="section-title">Response Body</div>
        ${trunc}
        <pre class="code-block">${bodyText}</pre>`;
    } else if (state.activeTab === 'route') {
      const tracing = Boolean(state.tracingIds[entry.id]);
      const result = state.traces[entry.id];

      let content = `<div class="row-actions">
        <button id="btnRunTrace" class="btn btn-primary" ${tracing ? 'disabled' : ''}>
          ${tracing ? 'Tracing...' : result ? 'Re-trace Route' : 'Trace Route'}
        </button>
        <span class="count-label">Destination: ${escapeHtml(entry.host)}</span>
      </div>`;

      if (result) {
        if (result.error) {
          content += `<div class="note-box">${escapeHtml(result.error)}</div>`;
        }
        if (result.hops && result.hops.length > 0) {
          const maxRtt = Math.max(
            1,
            ...result.hops.flatMap((h) => h.rttsMs || [])
          );
          content += `<div class="section-title">Hops (${escapeHtml(result.tool)} · ${result.durationMs} ms)</div>
          <table class="kv-table">
            ${result.hops
              .map((h) => {
                const avg = h.rttsMs && h.rttsMs.length
                  ? (h.rttsMs.reduce((a, b) => a + b, 0) / h.rttsMs.length).toFixed(1)
                  : null;
                const width = avg ? Math.max(4, Math.min(100, Math.round((Number(avg) / maxRtt) * 100))) : 0;
                return `<tr>
                  <td>#${h.hop}</td>
                  <td>${
                    h.timedOut
                      ? '<span style="color:var(--vscode-descriptionForeground);">* * * (no reply)</span>'
                      : `<strong>${escapeHtml(h.host)}</strong> ${h.ip !== h.host ? `(${escapeHtml(h.ip)})` : ''} — ${avg ? `${avg} ms` : ''}${avg ? `<span class="hop-bar" style="width:${width}px"></span>` : ''}`
                  }</td>
                </tr>`;
              })
              .join('')}
          </table>`;
        }
        if (result.rawOutput) {
          content += `<div class="section-title">Raw Output</div><pre class="code-block">${escapeHtml(result.rawOutput)}</pre>`;
        }
      } else if (!tracing) {
        content += `<p style="color:var(--vscode-descriptionForeground);">Click <strong>Trace Route</strong> to run <code>traceroute</code> / <code>mtr</code> / <code>tracert</code> and inspect every router hop from your machine to <strong>${escapeHtml(entry.host)}</strong>.</p>`;
      }

      el.tabBody.innerHTML = content;
      const traceBtn = document.getElementById('btnRunTrace');
      if (traceBtn) {
        traceBtn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'traceRoute',
            payload: { entryId: entry.id, host: entry.host },
          });
        });
      }
    }
  }

  function renderAll() {
    renderToolbar();
    renderTable();
    renderDetail();
  }

  // Event listeners
  el.btnProxy.addEventListener('click', () => vscode.postMessage({ type: 'toggleProxy' }));
  el.btnTerminal.addEventListener('click', () => vscode.postMessage({ type: 'toggleTerminalCapture' }));
  el.btnVscodeProxy.addEventListener('click', () => vscode.postMessage({ type: 'toggleVscodeProxy' }));
  el.btnPause.addEventListener('click', () => vscode.postMessage({ type: 'togglePause' }));
  el.btnClear.addEventListener('click', () => vscode.postMessage({ type: 'clear' }));
  el.btnExport.addEventListener('click', () => vscode.postMessage({ type: 'exportJson' }));

  el.btnComposer.addEventListener('click', () => {
    el.composerPanel.classList.toggle('hidden');
  });

  el.btnSendRequest.addEventListener('click', () => {
    let headers = {};
    const rawHeaders = el.reqHeaders.value.trim();
    if (rawHeaders) {
      try {
        headers = JSON.parse(rawHeaders);
      } catch {
        showNotice('error', 'Headers must be valid JSON.');
        return;
      }
    }
    vscode.postMessage({
      type: 'sendRequest',
      payload: {
        method: el.reqMethod.value,
        url: el.reqUrl.value.trim(),
        headers,
        body: el.reqBody.value,
      },
    });
  });

  el.filterText.addEventListener('input', renderTable);
  el.filterProto.addEventListener('change', renderTable);
  el.filterSource.addEventListener('change', renderTable);

  el.trafficBody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    state.selectedId = tr.dataset.id;
    renderTable();
    renderDetail();
  });

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      renderDetail();
    });
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'state':
        state.proxyRunning = msg.payload.proxyRunning;
        state.proxyPort = msg.payload.proxyPort;
        state.terminalCaptureEnabled = msg.payload.terminalCaptureEnabled;
        state.vscodeProxyEnabled = msg.payload.vscodeProxyEnabled;
        state.paused = msg.payload.paused;
        state.entries = msg.payload.entries || [];
        renderAll();
        break;
      case 'entryAdd':
        state.entries.push(msg.payload);
        renderTable();
        if (!state.selectedId) {
          state.selectedId = msg.payload.id;
          renderDetail();
        }
        break;
      case 'entryUpdate': {
        const idx = state.entries.findIndex((e) => e.id === msg.payload.id);
        if (idx >= 0) {
          state.entries[idx] = msg.payload;
        } else {
          state.entries.push(msg.payload);
        }
        renderTable();
        if (state.selectedId === msg.payload.id) {
          renderDetail();
        }
        break;
      }
      case 'entriesCleared':
        state.entries = [];
        state.selectedId = null;
        state.traces = {};
        renderAll();
        break;
      case 'traceStart':
        state.tracingIds[msg.payload.entryId] = true;
        if (state.selectedId === msg.payload.entryId && state.activeTab === 'route') {
          renderDetail();
        }
        break;
      case 'traceResult':
        delete state.tracingIds[msg.payload.entryId];
        state.traces[msg.payload.entryId] = msg.payload.result;
        if (state.selectedId === msg.payload.entryId && state.activeTab === 'route') {
          renderDetail();
        }
        break;
      case 'notice':
        showNotice(msg.payload.level, msg.payload.message);
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
