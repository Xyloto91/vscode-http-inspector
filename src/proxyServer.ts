import * as http from 'http';
import * as net from 'net';
import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import { CapturedEntry } from './types';

export interface ProxyServerOptions {
  port: number;
  maxBodyBytes: number;
  isPaused: () => boolean;
}

function normalizeHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue;
    }
    result[key] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return result;
}

function appendLimited(
  chunks: Buffer[],
  currentBytes: number,
  chunk: Buffer,
  maxBytes: number
): { bytes: number; truncated: boolean } {
  if (currentBytes >= maxBytes) {
    return { bytes: currentBytes, truncated: true };
  }
  const remaining = maxBytes - currentBytes;
  if (chunk.length > remaining) {
    chunks.push(chunk.subarray(0, remaining));
    return { bytes: maxBytes, truncated: true };
  }
  chunks.push(chunk);
  return { bytes: currentBytes + chunk.length, truncated: false };
}

function formatBody(chunks: Buffer[], contentType?: string): string {
  if (chunks.length === 0) {
    return '';
  }
  const buf = Buffer.concat(chunks);
  const ct = (contentType ?? '').toLowerCase();
  const isBinary =
    ct.startsWith('image/') ||
    ct.startsWith('audio/') ||
    ct.startsWith('video/') ||
    ct.includes('octet-stream') ||
    ct.includes('pdf') ||
    ct.includes('zip') ||
    ct.includes('gzip');

  if (isBinary) {
    return `[binary payload: ${buf.length} bytes (${contentType || 'unknown'})]`;
  }
  return buf.toString('utf8');
}

export class InspectorProxyServer extends EventEmitter {
  private server: http.Server | null = null;
  private sockets = new Set<net.Socket>();
  private actualPort: number | null = null;
  private maxBodyBytes: number;
  private isPaused: () => boolean;

  constructor(private readonly options: ProxyServerOptions) {
    super();
    this.maxBodyBytes = options.maxBodyBytes;
    this.isPaused = options.isPaused;
  }

  public get running(): boolean {
    return this.server !== null;
  }

  public get port(): number | null {
    return this.actualPort;
  }

  public updateConfig(maxBodyBytes: number): void {
    this.maxBodyBytes = maxBodyBytes;
  }

  public async start(requestedPort?: number): Promise<number> {
    if (this.server) {
      return this.actualPort ?? 0;
    }

    const port = requestedPort ?? this.options.port;

    const server = http.createServer((clientReq, clientRes) => {
      this.handleHttpRequest(clientReq, clientRes);
    });

    server.on('connect', (req, clientSocket, head) => {
      this.handleConnectTunnel(req, clientSocket as net.Socket, head);
    });

    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => {
        this.sockets.delete(socket);
      });
    });

    return new Promise<number>((resolve, reject) => {
      server.once('error', (err) => {
        this.server = null;
        this.actualPort = null;
        reject(err);
      });

      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : port;
        this.server = server;
        this.actualPort = boundPort;
        resolve(boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.actualPort = null;

    if (!server) {
      return;
    }

    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private handleHttpRequest(clientReq: http.IncomingMessage, clientRes: http.ServerResponse): void {
    const rawUrl = clientReq.url ?? '/';
    let targetUrl: URL;

    try {
      if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
        targetUrl = new URL(rawUrl);
      } else {
        const hostHeader = clientReq.headers.host ?? 'localhost';
        targetUrl = new URL(`http://${hostHeader}${rawUrl}`);
      }
    } catch {
      clientRes.writeHead(400, { 'Content-Type': 'text/plain' });
      clientRes.end('Bad Request: invalid proxy URL');
      return;
    }

    const startTime = Date.now();
    const record = !this.isPaused();
    const entryId = crypto.randomUUID();
    const reqChunks: Buffer[] = [];
    let reqCapturedBytes = 0;
    let reqTotalBytes = 0;
    let reqTruncated = false;

    const reqHeaders = normalizeHeaders(clientReq.headers);
    const outHeaders: http.OutgoingHttpHeaders = { ...clientReq.headers };
    delete outHeaders['proxy-connection'];
    delete outHeaders['proxy-authorization'];

    const entry: CapturedEntry = {
      id: entryId,
      timestamp: startTime,
      source: 'proxy-http',
      protocol: 'HTTP',
      method: (clientReq.method ?? 'GET').toUpperCase(),
      url: targetUrl.toString(),
      host: targetUrl.hostname,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      remotePort: Number(targetUrl.port || 80),
      requestHeaders: reqHeaders,
      requestBody: '',
      responseHeaders: {},
      responseBody: '',
      requestSize: 0,
      responseSize: 0,
      durationMs: 0,
      state: 'pending',
    };

    if (record) {
      this.emit('entryAdd', { ...entry });
    }

    const upstreamReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || 80,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: clientReq.method,
        headers: outHeaders,
      },
      (upstreamRes) => {
        const ttfbMs = Date.now() - startTime;
        const respChunks: Buffer[] = [];
        let respCapturedBytes = 0;
        let respTotalBytes = 0;
        let respTruncated = false;

        entry.statusCode = upstreamRes.statusCode;
        entry.statusMessage = upstreamRes.statusMessage;
        entry.responseHeaders = normalizeHeaders(upstreamRes.headers);
        entry.remoteIp = upstreamRes.socket?.remoteAddress;
        entry.remotePort = upstreamRes.socket?.remotePort ?? entry.remotePort;
        entry.timings = {
          ttfbMs,
          totalMs: ttfbMs,
        };

        clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);

        upstreamRes.on('data', (chunk: Buffer) => {
          respTotalBytes += chunk.length;
          if (record) {
            const res = appendLimited(respChunks, respCapturedBytes, chunk, this.maxBodyBytes);
            respCapturedBytes = res.bytes;
            respTruncated = respTruncated || res.truncated;
          }
          clientRes.write(chunk);
        });

        upstreamRes.on('end', () => {
          clientRes.end();
          if (record) {
            const totalMs = Date.now() - startTime;
            entry.requestSize = reqTotalBytes;
            entry.responseSize = respTotalBytes;
            entry.requestBody = formatBody(reqChunks, reqHeaders['content-type']);
            entry.requestBodyTruncated = reqTruncated;
            entry.responseBody = formatBody(respChunks, entry.responseHeaders['content-type']);
            entry.responseBodyTruncated = respTruncated;
            entry.durationMs = totalMs;
            entry.timings = {
              ttfbMs,
              totalMs,
            };
            entry.state = 'complete';
            this.emit('entryUpdate', { ...entry });
          }
        });

        upstreamRes.on('error', (err) => {
          if (!clientRes.headersSent) {
            clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
          }
          clientRes.end(`Upstream response error: ${err.message}`);
          if (record) {
            entry.state = 'error';
            entry.error = err.message;
            entry.durationMs = Date.now() - startTime;
            this.emit('entryUpdate', { ...entry });
          }
        });
      }
    );

    upstreamReq.on('error', (err) => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
      }
      clientRes.end(`Proxy upstream error: ${err.message}`);
      if (record) {
        entry.state = 'error';
        entry.error = err.message;
        entry.durationMs = Date.now() - startTime;
        this.emit('entryUpdate', { ...entry });
      }
    });

    clientReq.on('data', (chunk: Buffer) => {
      reqTotalBytes += chunk.length;
      if (record) {
        const res = appendLimited(reqChunks, reqCapturedBytes, chunk, this.maxBodyBytes);
        reqCapturedBytes = res.bytes;
        reqTruncated = reqTruncated || res.truncated;
      }
      upstreamReq.write(chunk);
    });

    clientReq.on('end', () => {
      upstreamReq.end();
    });

    clientReq.on('error', (err) => {
      upstreamReq.destroy(err);
    });
  }

  private handleConnectTunnel(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): void {
    const startTime = Date.now();
    const record = !this.isPaused();
    const target = req.url ?? '';
    const lastColon = target.lastIndexOf(':');
    const host = lastColon > 0 ? target.slice(0, lastColon).replace(/^\[|\]$/g, '') : target;
    const port = lastColon > 0 ? Number(target.slice(lastColon + 1)) || 443 : 443;

    const entry: CapturedEntry = {
      id: crypto.randomUUID(),
      timestamp: startTime,
      source: 'proxy-tunnel',
      protocol: 'HTTPS',
      method: 'CONNECT',
      url: `https://${host}${port === 443 ? '' : `:${port}`}`,
      host,
      path: `(TLS tunnel :${port})`,
      remotePort: port,
      requestHeaders: normalizeHeaders(req.headers),
      requestBody: '',
      responseHeaders: {},
      responseBody: '',
      requestSize: head?.length ?? 0,
      responseSize: 0,
      durationMs: 0,
      state: 'pending',
      note: 'HTTPS traffic is end-to-end encrypted. Tunnel metadata (host, IP, timing, bytes transferred) is captured without decrypting TLS.',
    };

    if (record) {
      this.emit('entryAdd', { ...entry });
    }

    const upstreamSocket = net.connect(port, host, () => {
      entry.remoteIp = upstreamSocket.remoteAddress;
      entry.statusCode = 200;
      entry.statusMessage = 'Connection Established';

      clientSocket.write(
        'HTTP/1.1 200 Connection Established\r\nProxy-Agent: vscode-http-inspector\r\n\r\n'
      );

      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }

      if (record) {
        entry.durationMs = Date.now() - startTime;
        this.emit('entryUpdate', { ...entry });
      }

      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
    });

    this.sockets.add(upstreamSocket);

    clientSocket.on('data', (chunk: Buffer) => {
      entry.requestSize += chunk.length;
    });

    upstreamSocket.on('data', (chunk: Buffer) => {
      entry.responseSize += chunk.length;
    });

    const isBenignTunnelClose = (err: Error): boolean => {
      const code = (err as NodeJS.ErrnoException).code;
      return (
        entry.statusCode === 200 &&
        (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED')
      );
    };

    const finalize = (err?: Error) => {
      this.sockets.delete(upstreamSocket);
      if (record) {
        entry.durationMs = Date.now() - startTime;
        if (err && entry.state !== 'complete' && !isBenignTunnelClose(err)) {
          entry.state = 'error';
          entry.error = err.message;
        } else {
          entry.state = 'complete';
        }
        this.emit('entryUpdate', { ...entry });
      }
    };

    let finalized = false;
    const finishOnce = (err?: Error) => {
      if (finalized) {
        return;
      }
      finalized = true;
      finalize(err);
    };

    upstreamSocket.on('error', (err) => {
      if (!clientSocket.destroyed) {
        if (entry.statusCode !== 200) {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        }
        clientSocket.end();
      }
      finishOnce(err);
    });

    clientSocket.on('error', (err) => {
      upstreamSocket.destroy();
      finishOnce(err);
    });

    upstreamSocket.on('close', () => finishOnce());
    clientSocket.on('close', () => {
      upstreamSocket.destroy();
      finishOnce();
    });
  }
}
