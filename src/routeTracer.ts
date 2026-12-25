import { spawn } from 'child_process';
import { RouteHop, TraceResult } from './types';

function isValidHost(host: string): boolean {
  if (!host || host.length > 255) {
    return false;
  }
  return /^[a-zA-Z0-9.:-]+$/.test(host);
}

function commandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const child = spawn(checker, [cmd], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

function parseTracerouteOutput(output: string): RouteHop[] {
  const hops: RouteHop[] = [];
  const lines = output.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const match = line.match(/^(\d+)\s+(.*)$/);
    if (!match) {
      continue;
    }

    const hop = Number(match[1]);
    const rest = match[2].trim();

    if (/^(\*\s*)+$/.test(rest) || /request timed out/i.test(rest)) {
      hops.push({
        hop,
        host: '*',
        ip: '*',
        rttsMs: [],
        raw: line,
        timedOut: true,
      });
      continue;
    }

    const rttMatches = [...rest.matchAll(/(\d+(?:\.\d+)?)\s*ms/gi)];
    const rttsMs = rttMatches.map((m) => Number(m[1]));

    const hostIpMatch = rest.match(/([a-zA-Z0-9.-]+)\s+\((\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]+)\)/);
    let host = '';
    let ip = '';

    if (hostIpMatch) {
      host = hostIpMatch[1];
      ip = hostIpMatch[2];
    } else {
      const ipOnlyMatch = rest.match(/(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]+)/);
      if (ipOnlyMatch) {
        ip = ipOnlyMatch[1];
        host = ip;
      } else {
        host = rest.split(/\s+/)[0] || '*';
        ip = host;
      }
    }

    hops.push({
      hop,
      host,
      ip,
      rttsMs,
      raw: line,
      timedOut: false,
    });
  }

  return hops;
}

export async function traceRouteToHost(rawHost: string): Promise<TraceResult> {
  const host = rawHost.trim().replace(/^\[|\]$/g, '');
  const start = Date.now();

  if (!isValidHost(host)) {
    return {
      host,
      tool: 'none',
      hops: [],
      rawOutput: '',
      error: `Invalid host name: "${host}"`,
      durationMs: 0,
    };
  }

  let tool: string | null = null;
  let args: string[] = [];

  if (process.platform === 'win32') {
    if (await commandExists('tracert')) {
      tool = 'tracert';
      args = ['-h', '20', '-w', '1000', host];
    }
  } else {
    if (await commandExists('traceroute')) {
      tool = 'traceroute';
      args = ['-m', '20', '-w', '1', '-q', '2', host];
    } else if (await commandExists('mtr')) {
      tool = 'mtr';
      args = ['-r', '-c', '1', '-m', '20', host];
    }
  }

  if (!tool) {
    return {
      host,
      tool: 'none',
      hops: [],
      rawOutput: '',
      error:
        process.platform === 'win32'
          ? 'tracert was not found on PATH.'
          : 'Neither "traceroute" nor "mtr" is installed. Install one (e.g. sudo apt install traceroute) to trace network hops.',
      durationMs: Date.now() - start,
    };
  }

  return new Promise<TraceResult>((resolve) => {
    const child = spawn(tool!, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        resolve({
          host,
          tool: tool!,
          hops: parseTracerouteOutput(stdout),
          rawOutput: stdout + (stderr ? `\n${stderr}` : ''),
          error: 'Route trace timed out after 20 seconds (partial hops shown).',
          durationMs: Date.now() - start,
        });
      }
    }, 20000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        host,
        tool: tool!,
        hops: [],
        rawOutput: stdout + (stderr ? `\n${stderr}` : ''),
        error: err.message,
        durationMs: Date.now() - start,
      });
    });

    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const hops = parseTracerouteOutput(stdout);
      resolve({
        host,
        tool: tool!,
        hops,
        rawOutput: stdout + (stderr ? `\n${stderr}` : ''),
        error: code !== 0 && hops.length === 0 ? stderr.trim() || `Exited with code ${code}` : undefined,
        durationMs: Date.now() - start,
      });
    });
  });
}
