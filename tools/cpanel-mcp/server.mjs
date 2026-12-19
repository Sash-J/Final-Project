#!/usr/bin/env node
// Minimal, dependency-free MCP (stdio) server for the cPanel UAPI.
//
// Credentials are read ONLY from environment variables (or tools/cpanel-mcp/.env) and never echoed:
//   CPANEL_HOST      e.g. node247.r-sg.register.lk   (required)
//   CPANEL_PORT      default 2083
//   CPANEL_USERNAME  cPanel account username       (required)
//   CPANEL_API_TOKEN preferred; used if set
//   CPANEL_PASSWORD  fallback when no API token is available
//
// Tools:
//   uapi_read  - read-only UAPI calls (function names like list_*, get_*, parse_* ...)
//   uapi_call  - any UAPI call, including changes (gate with an "ask" permission)
//   + a few convenience read tools.

import readline from "node:readline";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Load credentials from tools/cpanel-mcp/.env if present (real env vars take precedence).
const envFile = join(import.meta.dirname, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const SERVER_INFO = { name: "cpanel-uapi", version: "0.1.0" };
const MAX_OUTPUT = 60_000;
const READ_PREFIX = /^(list|get|fetch|parse|count|has|is|check|stat|search|show|validate)/i;

function config() {
  const host = process.env.CPANEL_HOST;
  const user = process.env.CPANEL_USERNAME;
  const token = process.env.CPANEL_API_TOKEN;
  const password = process.env.CPANEL_PASSWORD;
  const port = process.env.CPANEL_PORT || "2083";
  const missing = [];
  if (!host) missing.push("CPANEL_HOST");
  if (!user) missing.push("CPANEL_USERNAME");
  if (!token && !password) missing.push("CPANEL_API_TOKEN or CPANEL_PASSWORD");
  if (missing.length) throw new Error(`Missing environment variable(s): ${missing.join(", ")}`);
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error("CPANEL_HOST must be a bare hostname");
  if (!/^\d{1,5}$/.test(port)) throw new Error("CPANEL_PORT must be numeric");
  const auth = token
    ? `cpanel ${user}:${token}`
    : `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  return { base: `https://${host}:${port}`, auth };
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

async function uapi(module, fn, params = {}) {
  if (!NAME_RE.test(module) || !NAME_RE.test(fn)) throw new Error("Invalid module or function name");
  const { base, auth } = config();
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (Array.isArray(v)) v.forEach((item) => body.append(k, String(item)));
    else if (v !== undefined && v !== null) body.append(k, String(v));
  }
  const res = await fetch(`${base}/execute/${module}/${fn}`, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`cPanel rejected the credentials (HTTP ${res.status}). Check CPANEL_USERNAME and the token/password.`);
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected non-JSON response from cPanel (HTTP ${res.status}).`);
  }
  return json;
}

function format(result) {
  let text = JSON.stringify(result, null, 2);
  if (text.length > MAX_OUTPUT) text = text.slice(0, MAX_OUTPUT) + `\n... [truncated, ${text.length} chars total]`;
  const failed = result && result.status === 0;
  return { content: [{ type: "text", text }], isError: Boolean(failed) };
}

const paramsSchema = {
  type: "object",
  description: "UAPI parameters as key/value pairs. Arrays repeat the key.",
  additionalProperties: true,
};

const TOOLS = [
  {
    name: "uapi_read",
    description:
      "Call a read-only cPanel UAPI function (name must start with list/get/fetch/parse/count/has/is/check/stat/search/show/validate). Example: module 'Email', function 'list_pops'.",
    inputSchema: {
      type: "object",
      properties: { module: { type: "string" }, function: { type: "string" }, params: paramsSchema },
      required: ["module", "function"],
    },
    run: async ({ module, function: fn, params }) => {
      if (!READ_PREFIX.test(fn ?? "")) throw new Error(`'${fn}' is not a read-only function. Use uapi_call instead.`);
      return uapi(module, fn, params);
    },
  },
  {
    name: "uapi_call",
    description:
      "Call ANY cPanel UAPI function, including ones that create, change or delete things on the live hosting account. Docs: https://api.docs.cpanel.net/cpanel/introduction",
    inputSchema: {
      type: "object",
      properties: { module: { type: "string" }, function: { type: "string" }, params: paramsSchema },
      required: ["module", "function"],
    },
    run: async ({ module, function: fn, params }) => uapi(module, fn, params),
  },
  {
    name: "list_domains",
    description: "List the account's main, addon, sub and parked domains.",
    inputSchema: { type: "object", properties: {} },
    run: () => uapi("DomainInfo", "list_domains"),
  },
  {
    name: "list_email_accounts",
    description: "List email accounts with disk usage.",
    inputSchema: { type: "object", properties: {} },
    run: () => uapi("Email", "list_pops_with_disk"),
  },
  {
    name: "list_databases",
    description: "List MySQL databases and their users.",
    inputSchema: { type: "object", properties: {} },
    run: () => uapi("Mysql", "list_databases"),
  },
  {
    name: "get_dns_zone",
    description: "Show the DNS zone records for a domain.",
    inputSchema: {
      type: "object",
      properties: { zone: { type: "string", description: "Domain, e.g. example.com" } },
      required: ["zone"],
    },
    run: ({ zone }) => uapi("DNS", "parse_zone", { zone }),
  },
  {
    name: "list_files",
    description: "List files in a directory of the home folder.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string", description: "Path, e.g. public_html" } },
      required: ["dir"],
    },
    run: ({ dir }) => uapi("Fileman", "list_files", { dir, include_mime: 0, show_hidden: 1 }),
  },
  {
    name: "account_stats",
    description: "Disk, bandwidth, email, database and domain usage for the account.",
    inputSchema: { type: "object", properties: {} },
    run: () =>
      uapi("StatsBar", "get_stats", {
        display: "diskusage|bandwidthusage|emailaccounts|sqldatabases|addondomains|subdomains|ftpaccounts",
      }),
  },
];

// ---- JSON-RPC over stdio (newline-delimited) ----
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case "initialize":
        return reply(id, {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions:
            "Tools for the user's live cPanel hosting account. Prefer read tools; only use uapi_call for changes the user asked for.",
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
        try {
          return reply(id, format(await tool.run(params?.arguments ?? {})));
        } catch (err) {
          return reply(id, { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true });
        }
      }
      default:
        if (method?.startsWith("notifications/")) return; // no response for notifications
        if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (isRequest) fail(id, -32603, err.message);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return fail(null, -32700, "Parse error");
  }
  handle(msg);
});
