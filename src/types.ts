export type CaptureSource = 'proxy-http' | 'proxy-tunnel' | 'direct-client';

export interface HttpTimings {
  dnsMs?: number;
  tcpMs?: number;
  tlsMs?: number;
  ttfbMs?: number;
  totalMs: number;
}

export interface CapturedEntry {
  id: string;
  timestamp: number;
  source: CaptureSource;
  protocol: 'HTTP' | 'HTTPS';
  method: string;
  url: string;
  host: string;
  path: string;
  remoteIp?: string;
  remotePort?: number;
  statusCode?: number;
  statusMessage?: string;
  requestHeaders: Record<string, string>;
  requestBody: string;
  requestBodyTruncated?: boolean;
  responseHeaders: Record<string, string>;
  responseBody: string;
  responseBodyTruncated?: boolean;
  requestSize: number;
  responseSize: number;
  durationMs: number;
  timings?: HttpTimings;
  state: 'pending' | 'complete' | 'error';
  error?: string;
  note?: string;
}

export interface RouteHop {
  hop: number;
  host: string;
  ip: string;
  rttsMs: number[];
  raw: string;
  timedOut: boolean;
}

export interface TraceResult {
  host: string;
  tool: string;
  hops: RouteHop[];
  rawOutput: string;
  error?: string;
  durationMs: number;
}

export interface InspectorStateSnapshot {
  proxyRunning: boolean;
  proxyPort: number | null;
  terminalCaptureEnabled: boolean;
  vscodeProxyEnabled: boolean;
  paused: boolean;
  entries: CapturedEntry[];
}

export type ExtensionToWebviewMessage =
  | { type: 'state'; payload: InspectorStateSnapshot }
  | { type: 'entryAdd'; payload: CapturedEntry }
  | { type: 'entryUpdate'; payload: CapturedEntry }
  | { type: 'entriesCleared' }
  | { type: 'traceStart'; payload: { entryId: string; host: string } }
  | { type: 'traceResult'; payload: { entryId: string; result: TraceResult } }
  | { type: 'notice'; payload: { level: 'info' | 'warning' | 'error'; message: string } };

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'toggleProxy' }
  | { type: 'toggleTerminalCapture' }
  | { type: 'toggleVscodeProxy' }
  | { type: 'togglePause' }
  | { type: 'clear' }
  | { type: 'traceRoute'; payload: { entryId: string; host: string } }
  | {
      type: 'sendRequest';
      payload: {
        method: string;
        url: string;
        headers: Record<string, string>;
        body: string;
      };
    }
  | { type: 'exportJson' };
