# VS Code HTTP & Network Inspector

A VS Code extension that tracks HTTP/HTTPS connections made from VS Code, inspects requests and responses in a Webview UI, and traces network routes hop-by-hop to destination servers.

## Features

- **Live HTTP/HTTPS Inspector Webview UI** — Filterable stream of captured connections with theme-native VS Code styling (`Overview`, `Request`, `Response`, and `Route Trace` tabs).
- **Local Proxy Server** — Built-in Node.js proxy on `127.0.0.1:<port>` (default `8888`, configurable via `httpInspector.proxyPort`).
- **VS Code Integrated Terminal Capture** — Automatically injects `HTTP_PROXY` / `HTTPS_PROXY` into newly opened VS Code integrated terminals while the proxy is running (toggleable).
- **VS Code `http.proxy` Toggle** — One-click toggle to route VS Code's own HTTP requests through the inspector and restore your previous setting when turned off.
- **Direct Request Composer** — Send HTTP/HTTPS requests directly from the Webview and inspect full **DNS / TCP / TLS / TTFB / Total** timing breakdowns.
- **Route Trace (`traceroute` / `mtr` / `tracert`)** — Click **Trace Route** on any captured host to view every router hop and latency.
- **Export to JSON** — Save captured traffic logs directly to a `.json` file.

## Note on HTTPS Traffic

- **Plain HTTP** and **Direct Client** requests show full headers, status codes, and response bodies (with automatic JSON pretty-printing).
- **Proxied HTTPS (`CONNECT`)** tunnels capture destination host, IP, port, timing, and bytes transferred **without decrypting TLS** (no root CA certificate required).

## Monitoring Your App (e.g. WinForms / .NET `HttpClient`)

.NET `HttpClient` automatically respects `HTTP_PROXY` / `HTTPS_PROXY` environment variables:

1. Start the proxy in the **HTTP & Network Inspector** panel (`127.0.0.1:8888`).
2. **Option A — Run from VS Code's Integrated Terminal (automatic):** With **Terminal: ON**, open a *new* terminal in VS Code and run `dotnet run`. All `HttpClient` requests route through the inspector.
3. **Option B — Configure in `launch.json` (for F5 debugging):**
   ```json
   "env": {
     "HTTP_PROXY": "http://127.0.0.1:8888",
     "HTTPS_PROXY": "http://127.0.0.1:8888"
   }
   ```
4. **Option C — Explicit proxy in C# (`HttpClientHandler`):**
   ```csharp
   var handler = new HttpClientHandler
   {
       Proxy = new WebProxy("http://127.0.0.1:8888"),
       UseProxy = true
   };
   using var client = new HttpClient(handler);
   ```

> Plain `http://` calls show full request/response headers and bodies. For `https://` calls, this version shows tunnel metadata (host, IP, port, bytes, duration) because TLS payloads are encrypted without a trusted local MITM Root CA certificate.

## Getting Started

```bash
npm install
npm run compile
```

Open the folder in VS Code and press **F5** to launch the **Extension Development Host**.

Then open the command palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run:
- **HTTP Inspector: Open Inspector Panel** (or click the status bar item)

## Commands

| Command | Description |
|---|---|
| `HTTP Inspector: Open Inspector Panel` | Open or focus the Webview UI |
| `HTTP Inspector: Start / Stop Proxy` | Toggle the local capture proxy |
| `HTTP Inspector: Toggle Integrated Terminal Capture` | Toggle proxy env injection for new terminals |
| `HTTP Inspector: Toggle VS Code http.proxy Setting` | Route VS Code's own HTTP setting through the inspector |
| `HTTP Inspector: Clear Captured Traffic` | Clear captured entries in memory |
