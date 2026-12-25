import * as http from 'http';
import * as https from 'https';
import * as crypto from 'crypto';
import { CapturedEntry, HttpTimings } from './types';

export interface DirectRequestInput {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  maxBodyBytes: number;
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

export function runDirectRequest(
  input: DirectRequestInput,
  onAdd: (entry: CapturedEntry) => void,
  onUpdate: (entry: CapturedEntry) => void
): Promise<CapturedEntry> {
  let targetUrl: URL;
  try {
    targetUrl = new URL(input.url.trim());
  } catch {
    throw new Error(`Invalid URL: "${input.url}"`);
  }

  const isHttps = targetUrl.protocol === 'https:';
  const startTime = Date.now();
  const method = (input.method || 'GET').toUpperCase();
  const bodyBuf = input.body ? Buffer.from(input.body, 'utf8') : null;

  const entry: CapturedEntry = {
    id: crypto.randomUUID(),
    timestamp: startTime,
    source: 'direct-client',
    protocol: isHttps ? 'HTTPS' : 'HTTP',
    method,
    url: targetUrl.toString(),
    host: targetUrl.hostname,
    path: `${targetUrl.pathname}${targetUrl.search}`,
    remotePort: Number(targetUrl.port || (isHttps ? 443 : 80)),
    requestHeaders: { ...input.headers },
    requestBody: input.body || '',
    responseHeaders: {},
    responseBody: '',
    requestSize: bodyBuf?.length ?? 0,
    responseSize: 0,
    durationMs: 0,
    state: 'pending',
  };

  onAdd({ ...entry });

  let dnsAt: number | undefined;
  let tcpAt: number | undefined;
  let tlsAt: number | undefined;
  let ttfbAt: number | undefined;

  const buildTimings = (endTime: number): HttpTimings => {
    const dnsMs = dnsAt !== undefined ? Math.max(0, dnsAt - startTime) : undefined;
    const tcpMs =
      tcpAt !== undefined ? Math.max(0, tcpAt - (dnsAt ?? startTime)) : undefined;
    const tlsMs =
      tlsAt !== undefined ? Math.max(0, tlsAt - (tcpAt ?? dnsAt ?? startTime)) : undefined;
    const ttfbMs = ttfbAt !== undefined ? Math.max(0, ttfbAt - startTime) : undefined;
    return {
      dnsMs,
      tcpMs,
      tlsMs,
      ttfbMs,
      totalMs: Math.max(0, endTime - startTime),
    };
  };

  const client = isHttps ? https : http;

  return new Promise<CapturedEntry>((resolve) => {
    const req = client.request(
      targetUrl,
      {
        method,
        headers: {
          ...input.headers,
          ...(bodyBuf && !Object.keys(input.headers).some((k) => k.toLowerCase() === 'content-length')
            ? { 'Content-Length': String(bodyBuf.length) }
            : {}),
        },
        timeout: 30000,
      },
      (res) => {
        ttfbAt = Date.now();
        entry.statusCode = res.statusCode;
        entry.statusMessage = res.statusMessage;
        entry.responseHeaders = normalizeHeaders(res.headers);
        entry.remoteIp = res.socket?.remoteAddress;
        entry.remotePort = res.socket?.remotePort ?? entry.remotePort;

        const chunks: Buffer[] = [];
        let capturedBytes = 0;
        let totalBytes = 0;
        let truncated = false;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (capturedBytes < input.maxBodyBytes) {
            const remaining = input.maxBodyBytes - capturedBytes;
            if (chunk.length > remaining) {
              chunks.push(chunk.subarray(0, remaining));
              capturedBytes = input.maxBodyBytes;
              truncated = true;
            } else {
              chunks.push(chunk);
              capturedBytes += chunk.length;
            }
          } else {
            truncated = true;
          }
        });

        res.on('end', () => {
          const endTime = Date.now();
          entry.responseSize = totalBytes;
          entry.responseBody = Buffer.concat(chunks).toString('utf8');
          entry.responseBodyTruncated = truncated;
          entry.durationMs = endTime - startTime;
          entry.timings = buildTimings(endTime);
          entry.state = 'complete';
          onUpdate({ ...entry });
          resolve({ ...entry });
        });

        res.on('error', (err) => {
          const endTime = Date.now();
          entry.durationMs = endTime - startTime;
          entry.timings = buildTimings(endTime);
          entry.state = 'error';
          entry.error = err.message;
          onUpdate({ ...entry });
          resolve({ ...entry });
        });
      }
    );

    req.on('socket', (socket) => {
      socket.once('lookup', () => {
        dnsAt = Date.now();
      });
      socket.once('connect', () => {
        tcpAt = Date.now();
      });
      socket.once('secureConnect', () => {
        tlsAt = Date.now();
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out after 30s'));
    });

    req.on('error', (err) => {
      const endTime = Date.now();
      entry.durationMs = endTime - startTime;
      entry.timings = buildTimings(endTime);
      entry.state = 'error';
      entry.error = err.message;
      onUpdate({ ...entry });
      resolve({ ...entry });
    });

    if (bodyBuf && bodyBuf.length > 0 && method !== 'GET' && method !== 'HEAD') {
      req.write(bodyBuf);
    }
    req.end();
  });
}
