import * as vscode from 'vscode';
import { InspectorProxyServer } from './proxyServer';
import { InspectorPanel } from './inspectorPanel';
import { traceRouteToHost } from './routeTracer';
import { runDirectRequest } from './requestRunner';
import {
  CapturedEntry,
  InspectorStateSnapshot,
  WebviewToExtensionMessage,
} from './types';

let proxyServer: InspectorProxyServer | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;
let extensionContext: vscode.ExtensionContext | undefined;

let entries: CapturedEntry[] = [];
let paused = false;
let terminalCaptureEnabled = true;
let vscodeProxyEnabled = false;
let originalVscodeProxy: string | undefined;

function getConfig() {
  const cfg = vscode.workspace.getConfiguration('httpInspector');
  return {
    proxyPort: cfg.get<number>('proxyPort', 8888),
    autoStart: cfg.get<boolean>('autoStart', false),
    autoCaptureTerminal: cfg.get<boolean>('autoCaptureTerminal', true),
    maxEntries: cfg.get<number>('maxEntries', 500),
    maxBodyBytes: cfg.get<number>('maxBodyBytes', 262144),
  };
}

function getSnapshot(): InspectorStateSnapshot {
  return {
    proxyRunning: proxyServer?.running ?? false,
    proxyPort: proxyServer?.port ?? null,
    terminalCaptureEnabled,
    vscodeProxyEnabled,
    paused,
    entries,
  };
}

function broadcastState(): void {
  InspectorPanel.currentPanel?.postMessage({
    type: 'state',
    payload: getSnapshot(),
  });
  updateStatusBar();
}

function sendNotice(level: 'info' | 'warning' | 'error', message: string): void {
  InspectorPanel.currentPanel?.postMessage({
    type: 'notice',
    payload: { level, message },
  });
}

function updateStatusBar(): void {
  if (!statusBarItem) {
    return;
  }
  const running = proxyServer?.running ?? false;
  const port = proxyServer?.port;
  if (running && port !== null) {
    statusBarItem.text = `$(radio-tower) HTTP Inspector :${port} (${entries.length})`;
    statusBarItem.tooltip = `Proxy running on 127.0.0.1:${port}. Terminal capture: ${terminalCaptureEnabled ? 'ON' : 'OFF'}. Click to open.`;
    statusBarItem.backgroundColor = undefined;
  } else {
    statusBarItem.text = `$(circle-slash) HTTP Inspector (${entries.length})`;
    statusBarItem.tooltip = 'HTTP Inspector proxy is stopped. Click to open.';
    statusBarItem.backgroundColor = undefined;
  }
  statusBarItem.show();
}

function addEntry(entry: CapturedEntry): void {
  const { maxEntries } = getConfig();
  entries.push(entry);
  if (entries.length > maxEntries) {
    entries = entries.slice(entries.length - maxEntries);
  }
  InspectorPanel.currentPanel?.postMessage({ type: 'entryAdd', payload: entry });
  updateStatusBar();
}

function updateEntry(entry: CapturedEntry): void {
  const idx = entries.findIndex((e) => e.id === entry.id);
  if (idx >= 0) {
    entries[idx] = entry;
  } else {
    entries.push(entry);
  }
  InspectorPanel.currentPanel?.postMessage({ type: 'entryUpdate', payload: entry });
}

function applyTerminalEnv(): void {
  if (!extensionContext) {
    return;
  }
  const env = extensionContext.environmentVariableCollection;
  const running = proxyServer?.running ?? false;
  const port = proxyServer?.port;

  if (running && port !== null && terminalCaptureEnabled) {
    const proxyUrl = `http://127.0.0.1:${port}`;
    const opts = { applyAtProcessCreation: true };
    env.clear();
    env.persistent = false;
    env.replace('HTTP_PROXY', proxyUrl, opts);
    env.replace('HTTPS_PROXY', proxyUrl, opts);
    env.replace('NO_PROXY', 'localhost,127.0.0.1,::1', opts);
    if (process.platform !== 'win32') {
      env.replace('http_proxy', proxyUrl, opts);
      env.replace('https_proxy', proxyUrl, opts);
      env.replace('no_proxy', 'localhost,127.0.0.1,::1', opts);
    }
  } else {
    env.clear();
  }
}

async function applyVscodeProxy(enable: boolean): Promise<void> {
  const httpConfig = vscode.workspace.getConfiguration('http');
  if (enable) {
    const port = proxyServer?.port;
    if (!proxyServer?.running || port === null) {
      sendNotice('warning', 'Start the proxy server before enabling VS Code http.proxy.');
      return;
    }
    if (!vscodeProxyEnabled) {
      originalVscodeProxy = httpConfig.get<string>('proxy');
    }
    await httpConfig.update('proxy', `http://127.0.0.1:${port}`, vscode.ConfigurationTarget.Global);
    vscodeProxyEnabled = true;
    sendNotice('info', `Set VS Code http.proxy to http://127.0.0.1:${port}`);
  } else {
    await httpConfig.update(
      'proxy',
      originalVscodeProxy || undefined,
      vscode.ConfigurationTarget.Global
    );
    vscodeProxyEnabled = false;
    originalVscodeProxy = undefined;
    sendNotice('info', 'Restored VS Code http.proxy setting.');
  }
  broadcastState();
}

async function toggleProxy(): Promise<void> {
  if (!proxyServer) {
    return;
  }

  if (proxyServer.running) {
    if (vscodeProxyEnabled) {
      await applyVscodeProxy(false);
    }
    await proxyServer.stop();
    applyTerminalEnv();
    broadcastState();
    sendNotice('info', 'Local proxy stopped.');
    return;
  }

  const { proxyPort, maxBodyBytes } = getConfig();
  proxyServer.updateConfig(maxBodyBytes);

  try {
    const boundPort = await proxyServer.start(proxyPort);
    applyTerminalEnv();
    broadcastState();
    sendNotice(
      'info',
      `Proxy listening on http://127.0.0.1:${boundPort}${
        terminalCaptureEnabled ? ' — new integrated terminals will auto-route through it.' : '.'
      }`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`HTTP Inspector failed to start proxy: ${message}`);
    sendNotice('error', `Failed to start proxy: ${message}`);
    broadcastState();
  }
}

async function toggleTerminalCapture(): Promise<void> {
  terminalCaptureEnabled = !terminalCaptureEnabled;
  applyTerminalEnv();
  broadcastState();
  sendNotice(
    'info',
    terminalCaptureEnabled
      ? 'Integrated terminal capture enabled (applies to newly opened terminals).'
      : 'Integrated terminal capture disabled.'
  );
}

async function exportEntriesToJson(): Promise<void> {
  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(`http-inspector-${Date.now()}.json`),
    filters: { JSON: ['json'] },
  });
  if (!uri) {
    return;
  }
  const data = Buffer.from(JSON.stringify(entries, null, 2), 'utf8');
  await vscode.workspace.fs.writeFile(uri, data);
  sendNotice('info', `Exported ${entries.length} entries to ${uri.fsPath}`);
}

async function handleWebviewMessage(msg: WebviewToExtensionMessage): Promise<void> {
  switch (msg.type) {
    case 'ready':
      broadcastState();
      break;
    case 'toggleProxy':
      await toggleProxy();
      break;
    case 'toggleTerminalCapture':
      await toggleTerminalCapture();
      break;
    case 'toggleVscodeProxy':
      await applyVscodeProxy(!vscodeProxyEnabled);
      break;
    case 'togglePause':
      paused = !paused;
      broadcastState();
      break;
    case 'clear':
      entries = [];
      InspectorPanel.currentPanel?.postMessage({ type: 'entriesCleared' });
      updateStatusBar();
      break;
    case 'exportJson':
      await exportEntriesToJson();
      break;
    case 'traceRoute': {
      const { entryId, host } = msg.payload;
      InspectorPanel.currentPanel?.postMessage({
        type: 'traceStart',
        payload: { entryId, host },
      });
      const result = await traceRouteToHost(host);
      InspectorPanel.currentPanel?.postMessage({
        type: 'traceResult',
        payload: { entryId, result },
      });
      break;
    }
    case 'sendRequest': {
      const { maxBodyBytes } = getConfig();
      try {
        await runDirectRequest(
          {
            ...msg.payload,
            maxBodyBytes,
          },
          (entry) => addEntry(entry),
          (entry) => updateEntry(entry)
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendNotice('error', message);
      }
      break;
    }
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  extensionContext = context;
  const cfg = getConfig();
  terminalCaptureEnabled = cfg.autoCaptureTerminal;

  proxyServer = new InspectorProxyServer({
    port: cfg.proxyPort,
    maxBodyBytes: cfg.maxBodyBytes,
    isPaused: () => paused,
  });

  proxyServer.on('entryAdd', (entry: CapturedEntry) => addEntry(entry));
  proxyServer.on('entryUpdate', (entry: CapturedEntry) => updateEntry(entry));

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'httpInspector.open';
  context.subscriptions.push(statusBarItem);
  updateStatusBar();

  context.subscriptions.push(
    vscode.commands.registerCommand('httpInspector.open', () => {
      InspectorPanel.createOrShow(context.extensionUri, (msg) => {
        void handleWebviewMessage(msg);
      });
      broadcastState();
    }),
    vscode.commands.registerCommand('httpInspector.toggleProxy', async () => {
      await toggleProxy();
    }),
    vscode.commands.registerCommand('httpInspector.toggleTerminalCapture', async () => {
      await toggleTerminalCapture();
    }),
    vscode.commands.registerCommand('httpInspector.toggleVscodeProxy', async () => {
      await applyVscodeProxy(!vscodeProxyEnabled);
    }),
    vscode.commands.registerCommand('httpInspector.clear', () => {
      entries = [];
      InspectorPanel.currentPanel?.postMessage({ type: 'entriesCleared' });
      updateStatusBar();
    })
  );

  if (cfg.autoStart) {
    await toggleProxy();
  }
}

export async function deactivate(): Promise<void> {
  if (vscodeProxyEnabled) {
    try {
      const httpConfig = vscode.workspace.getConfiguration('http');
      await httpConfig.update(
        'proxy',
        originalVscodeProxy || undefined,
        vscode.ConfigurationTarget.Global
      );
    } catch {
      // Ignore cleanup errors during shutdown.
    }
  }
  extensionContext?.environmentVariableCollection.clear();
  await proxyServer?.stop();
}
