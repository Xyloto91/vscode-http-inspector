import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { ExtensionToWebviewMessage, WebviewToExtensionMessage } from './types';

export class InspectorPanel {
  public static currentPanel: InspectorPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly onMessage: (msg: WebviewToExtensionMessage) => void
  ) {
    this.panel = panel;
    this.panel.webview.html = this.getHtmlForWebview(this.panel.webview, extensionUri);

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: WebviewToExtensionMessage) => {
        this.onMessage(message);
      },
      null,
      this.disposables
    );
  }

  public static createOrShow(
    extensionUri: vscode.Uri,
    onMessage: (msg: WebviewToExtensionMessage) => void
  ): InspectorPanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (InspectorPanel.currentPanel) {
      InspectorPanel.currentPanel.panel.reveal(column);
      return InspectorPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      'httpInspector',
      'HTTP & Network Inspector',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
      }
    );

    InspectorPanel.currentPanel = new InspectorPanel(panel, extensionUri, onMessage);
    return InspectorPanel.currentPanel;
  }

  public postMessage(message: ExtensionToWebviewMessage): void {
    this.panel.webview.postMessage(message);
  }

  public dispose(): void {
    InspectorPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      disposable?.dispose();
    }
  }

  private getHtmlForWebview(webview: vscode.Webview, extensionUri: vscode.Uri): string {
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'inspector.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'inspector.js'));
    const nonce = crypto.randomBytes(16).toString('base64');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>HTTP &amp; Network Inspector</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="app">
    <header class="toolbar">
      <div class="toolbar-group">
        <button id="btnProxy" class="btn btn-primary" title="Start or stop the local HTTP/HTTPS proxy server">Start Proxy</button>
        <span id="proxyBadge" class="badge badge-off">Stopped</span>
        <button id="btnTerminal" class="btn" title="Inject HTTP_PROXY / HTTPS_PROXY into new VS Code integrated terminals">Terminal: ON</button>
        <button id="btnVscodeProxy" class="btn" title="Update VS Code's http.proxy setting to point to this inspector">VS Code Proxy: OFF</button>
      </div>
      <div class="toolbar-group">
        <button id="btnComposer" class="btn" title="Send a test HTTP/HTTPS request directly">+ Send Request</button>
        <button id="btnPause" class="btn" title="Pause or resume recording new traffic">Pause</button>
        <button id="btnClear" class="btn" title="Clear all captured entries">Clear</button>
        <button id="btnExport" class="btn" title="Export captured entries to JSON">Export</button>
      </div>
    </header>

    <div id="noticeBar" class="notice hidden"></div>

    <section id="composerPanel" class="composer hidden">
      <div class="composer-row">
        <select id="reqMethod" class="input input-method">
          <option value="GET">GET</option>
          <option value="POST">POST</option>
          <option value="PUT">PUT</option>
          <option value="PATCH">PATCH</option>
          <option value="DELETE">DELETE</option>
          <option value="HEAD">HEAD</option>
        </select>
        <input id="reqUrl" class="input input-url" type="text" value="https://httpbin.org/get" placeholder="https://example.com/api" />
        <button id="btnSendRequest" class="btn btn-primary">Send</button>
      </div>
      <div class="composer-grid">
        <div>
          <label class="field-label" for="reqHeaders">Headers (JSON)</label>
          <textarea id="reqHeaders" class="textarea" rows="3">{"Accept": "application/json"}</textarea>
        </div>
        <div>
          <label class="field-label" for="reqBody">Body</label>
          <textarea id="reqBody" class="textarea" rows="3" placeholder="Optional request body..."></textarea>
        </div>
      </div>
    </section>

    <div class="filterbar">
      <input id="filterText" class="input filter-input" type="text" placeholder="Filter by host, path, URL, or status..." />
      <select id="filterProto" class="input">
        <option value="ALL">All Protocols</option>
        <option value="HTTP">HTTP</option>
        <option value="HTTPS">HTTPS</option>
      </select>
      <select id="filterSource" class="input">
        <option value="ALL">All Sources</option>
        <option value="proxy-http">Proxy HTTP</option>
        <option value="proxy-tunnel">Proxy Tunnel</option>
        <option value="direct-client">Direct Client</option>
      </select>
      <span id="entryCount" class="count-label">0 entries</span>
    </div>

    <main class="workspace">
      <section class="table-pane">
        <table class="traffic-table">
          <thead>
            <tr>
              <th class="col-time">Time</th>
              <th class="col-method">Method</th>
              <th class="col-status">Status</th>
              <th class="col-proto">Proto</th>
              <th class="col-host">Host</th>
              <th class="col-path">Path</th>
              <th class="col-size">Size</th>
              <th class="col-dur">Duration</th>
            </tr>
          </thead>
          <tbody id="trafficBody"></tbody>
        </table>
        <div id="emptyState" class="empty-state">
          <p class="empty-title">No captured traffic yet</p>
          <p class="empty-sub">Click <strong>Start Proxy</strong> and run a request in a new VS Code terminal (e.g. <code>curl http://example.com</code>), enable <strong>VS Code Proxy</strong>, or use <strong>+ Send Request</strong>.</p>
        </div>
      </section>

      <aside class="detail-pane">
        <div id="detailPlaceholder" class="detail-placeholder">
          Select a request or connection to inspect headers, response body, timings, and network route.
        </div>
        <div id="detailContent" class="hidden">
          <div class="detail-header">
            <div class="detail-title-row">
              <span id="detailMethod" class="pill"></span>
              <span id="detailStatus" class="pill"></span>
              <span id="detailUrl" class="detail-url"></span>
            </div>
            <div class="detail-tabs">
              <button class="tab active" data-tab="overview">Overview</button>
              <button class="tab" data-tab="request">Request</button>
              <button class="tab" data-tab="response">Response</button>
              <button class="tab" data-tab="route">Route Trace</button>
            </div>
          </div>
          <div id="tabBody" class="tab-body"></div>
        </div>
      </aside>
    </main>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
