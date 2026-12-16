import "dotenv/config";
import express from "express";
import { z } from "zod";
import {
  descopeMcpAuthRouter,
  defineTool,
  DescopeMcpProvider,
} from "@descope/mcp-express";

// 1. Config comes from the environment, never from code.
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
  return value;
}

const SERVER_URL = requireEnv("SERVER_URL");
const WELL_KNOWN_URL = requireEnv("DESCOPE_MCP_SERVER_WELL_KNOWN_URL");
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "localhost";

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Invalid PORT "${process.env.PORT}". Use a number from 1 to 65535.`);
  process.exit(1);
}

// SERVER_URL must be the full MCP endpoint: Descope binds tokens to it.
let serverUrl: URL;
try {
  serverUrl = new URL(SERVER_URL);
} catch {
  console.error(`SERVER_URL "${SERVER_URL}" is not a valid URL.`);
  process.exit(1);
}
if (serverUrl.pathname.replace(/\/+$/, "") !== "/mcp") {
  console.warn(`Warning: SERVER_URL should end with /mcp (got "${serverUrl.pathname}").`);
}
const urlPort = Number(serverUrl.port || (serverUrl.protocol === "https:" ? 443 : 80));
if (["localhost", "127.0.0.1"].includes(serverUrl.hostname) && urlPort !== PORT) {
  console.warn(`Warning: SERVER_URL uses port ${urlPort} but the server listens on ${PORT}.`);
}

// 2. A tiny in-memory "database" of feature flags.
const FLAG_NAMES = ["new-checkout", "dark-mode", "beta-search"] as const;
type FlagName = (typeof FLAG_NAMES)[number];

type Flag = { enabled: boolean; lastChangedBy: string | null };

const flags: Record<FlagName, Flag> = {
  "new-checkout": { enabled: false, lastChangedBy: null },
  "dark-mode": { enabled: true, lastChangedBy: null },
  "beta-search": { enabled: false, lastChangedBy: null },
};

const asText = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

// 3. Read tool. Needs the flags:read scope.
const listFlags = defineTool({
  name: "list_flags",
  description: "List all feature flags and whether each one is enabled.",
  scopes: ["flags:read"],
  handler: async (extra) => {
    console.log(
      `[list_flags] read by ${extra.authInfo.clientId} (scopes: ${extra.authInfo.scopes.join(" ")})`,
    );
    return asText(flags);
  },
});

// 4. Write tool. Needs the flags:write scope.
const setFlag = defineTool({
  name: "set_flag",
  description: "Turn a feature flag on or off.",
  input: {
    name: z.enum(FLAG_NAMES).describe("The flag to change"),
    enabled: z.boolean().describe("true to enable, false to disable"),
  },
  scopes: ["flags:write"],
  handler: async ({ name, enabled }, extra) => {
    // The agent's identity comes from the validated token, not from user input.
    const agent = extra.authInfo.clientId;
    const previous = flags[name].enabled;
    flags[name] = { enabled, lastChangedBy: agent };
    const state = enabled ? "ON" : "OFF";
    console.log(
      previous === enabled
        ? `[set_flag] "${name}" was already ${state} (set by ${agent})`
        : `[set_flag] "${name}" turned ${state} by ${agent} (scopes: ${extra.authInfo.scopes.join(" ")})`,
    );
    return asText({
      changed: name,
      enabled,
      changedBy: agent,
      tokenScopes: extra.authInfo.scopes,
    });
  },
});

// 5. Wire Descope in. The SDK validates tokens (signature, audience, expiry)
//    and serves the OAuth discovery endpoints. Descope is the authorization server.
const provider = new DescopeMcpProvider({
  serverUrl: SERVER_URL,
  descopeMcpServerWellKnownUrl: WELL_KNOWN_URL,
  // The SDK advertises a default "profile" scope (a DCR default) in
  // scopes_supported. This Descope MCP server only defines the flags:* scopes,
  // so advertising "profile" makes clients request it and Descope rejects it.
  dynamicClientRegistrationOptions: { attributeScopes: [] },
});

const app = express();
app.disable("x-powered-by");
// Must come before the Descope router so the SDK can inspect tool calls.
app.use(express.json({ limit: "100kb" }));

app.use(
  descopeMcpAuthRouter((server) => {
    listFlags(server);
    // By default the SDK hides tools the token has no scope for. Re-enabling the
    // tool keeps it visible in tools/list, so a client can discover it and ask
    // for the missing scope. Calls without the scope are still refused with a 403.
    setFlag(server).enable();
  }, provider),
);

// Return JSON errors (e.g. malformed or oversized bodies) instead of HTML stack traces.
app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(`Request error: ${err.message}`);
  res.status(err.status ?? 500).json({ error: err.status && err.status < 500 ? err.message : "Internal server error" });
});

// Bind to localhost only, so the demo server is not reachable from your network.
// Express 5 passes bind errors (e.g. EADDRINUSE) to this callback instead of throwing.
app.listen(PORT, HOST, (error?: Error) => {
  if (error) {
    console.error(`Failed to start on ${HOST}:${PORT}: ${error.message}`);
    process.exit(1);
  }
  console.log(`Flag Desk MCP server: ${SERVER_URL} (listening on ${HOST}:${PORT})`);
});
