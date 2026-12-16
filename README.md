# Flag Desk: a Descope-protected MCP server

This repo conatains a small [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server, built with Descope's Express SDK. It manages a few in-memory feature flags and shows how to give each AI agent its own identity and a permission boundary that is enforced per token and per tool.

## The idea in one paragraph

An AI agent that calls tools on a user's behalf shouldn't get *"everything the user can do"*. With this demo, the MCP server never handles passwords or sessions. Descope signs the user in and issues OAuth 2.1 access tokens, and each token carries only the **scopes** the user approved: `flags:read` to look at flags, `flags:write` to change them. The MCP server checks the token on every call and compares its scopes to what the tool requires. If an agent holding only `flags:read` tries `set_flag`, the server refuses with a `403 insufficient_scope`. That response tells the client which scope is missing, so it can send the user back to Descope to consent to it, and the retry succeeds. The agent starts with the least access and asks for more only when a tool actually needs it (**progressive scoping**).

## Architecture

```mermaid
flowchart TD
    U(["👤 User"])

    subgraph C["🤖 MCP Client / Agent"]
        direction TB
        C1["Acts for the user<br/>Identified by its client ID<br/>(the URL of its CIMD file)"]
    end

    subgraph D["🔐 Descope (Authorization Server)"]
        direction TB
        D1["Signs the user in<br/>Shows the consent screen<br/>Issues scoped access tokens<br/>📚 Scope catalog<br/>flags:read, flags:write"]
    end

    subgraph S["🛠️ Flag Desk MCP Server (this repo)"]
        direction TB
        S1["Validates every token<br/>🔎 list_flags needs flags:read<br/>✏️ set_flag needs flags:write"]
    end

    U -. "✅ approves scopes" .-> D
    C -- "① 🔑 authorization request<br/>(client ID, scopes, PKCE)" --> D
    D -- "② 🎟️ code, then access token<br/>(carries the approved scopes)" --> C
    C -- "③ 📨 tool call<br/>Authorization: Bearer token" --> S
    S -- "④ 🧾 verify signature, audience, expiry<br/>(keys fetched from Descope)" --> D
    S -- "⑤ ✅ result, or<br/>🚫 403 insufficient_scope<br/>(client repeats ① with the missing scope)" --> C
```

| Piece | Responsible for | Does **not** do |
| --- | --- | --- |
| **MCP client / agent** | Starts the sign-in, holds the token, sends tool calls with `Authorization: Bearer <token>`, reacts to a `403` by asking for the missing scope | Decide what it is allowed to do |
| **Descope** | User login, consent, issuing and signing tokens, publishing public keys and discovery metadata | Know anything about feature flags |
| **MCP server** | Verifying tokens, and the **read vs. write distinction**: each tool declares the scopes it needs, and the SDK enforces them | Store passwords or issue tokens |

The scope rule lives in one place, in [src/server.ts](src/server.ts): `scopes: ["flags:read"]` on `list_flags` and `scopes: ["flags:write"]` on `set_flag`.

## What's in this repo

| Path | What it is |
| --- | --- |
| [src/server.ts](src/server.ts) | The MCP server based on Descope's Express SDK |
| [cimd/flag-desk-client.json](cimd/flag-desk-client.json) | A Client ID Metadata Document, which allows a client to identify itself to Descope without dynamic registration (see below) |
| [.env.example](.env.example) | Template for the configuration you need |
| [package.json](package.json) | Dependencies and scripts: `npm start`, `npm run dev`, `npm run typecheck` |

## Prerequisites

- **Node.js 20.19 or newer** (the MCP Inspector below needs a newer Node, such as 22.23.4+ or 24.22.1+)
- A free [Descope](https://www.descope.com) account
- An MCP client. This README uses the [MCP Inspector](https://github.com/modelcontextprotocol/inspector).

## Setup

### 1. Create an MCP server in Descope

1. In the [Descope Console](https://app.descope.com/agentic-hub/mcp-servers), go to **Agentic Identity Hub → MCP Servers** and create a server.
2. Set its URL to `http://localhost:3000/mcp`. Include `/mcp`, because tokens are bound to this exact URL.
3. Define two connection scopes: `flags:read` and `flags:write`.  Enable 'Allow user to decline scope' on `flags:write`.
4. Copy the server's **well-known (discovery) URL**.

Docs: [Descope Agentic Identity Hub](https://docs.descope.com/agentic-identity-hub).

### 2. Configure and run

```bash
npm install
cp .env.example .env     # then fill in the two required values
npm start                # or: npm run dev  (restarts on changes)
```

| Variable | Required | Meaning |
| --- | --- | --- |
| `SERVER_URL` | yes | Full URL of the MCP endpoint, including `/mcp` |
| `DESCOPE_MCP_SERVER_WELL_KNOWN_URL` | yes | The discovery URL you copied from Descope |
| `PORT` | no | Defaults to `3000` |
| `HOST` | no | Defaults to `localhost`, so the demo isn't reachable from other machines |

When it starts you'll see `Flag Desk MCP server: http://localhost:3000/mcp` (listening on localhost:3000). The server exits with a clear message if the config is wrong or the port is already in use.

### 3. Check that it's alive

```bash
curl -i -X POST http://localhost:3000/mcp -H 'content-type: application/json' -d '{}'
```

A `401 Unauthorized` with a `WWW-Authenticate` header is the right answer. It means the server is running and needs a token.

### 4. Set up the client identity (CIMD)

An OAuth client has to tell Descope who it is. There are two ways to do it without pre-registering:

- **Dynamic Client Registration (DCR):** the client calls a `/register` endpoint and receives a client ID. This demo *does not* use DCR.
- **Client ID Metadata Document (CIMD):** the client's `client_id` **is a URL** that serves a small JSON file. Descope fetches it and reads the client's name, redirect URIs and settings. There is no registration call.

[cimd/flag-desk-client.json](cimd/flag-desk-client.json) is such a document for the inspector. To use your own:

1. Replace the GitHub username and repo name in `client_id` and `client_uri`.
2. Publish it with GitHub Pages. `client_id` must exactly match the URL that serves the file, and the file must be served as `application/json` (`raw.githubusercontent.com` serves `text/plain`, so use Pages).
3. Make sure `redirect_uris` match the address you open the inspector at. The inspector builds its callback from your browser's address, so `localhost` and `127.0.0.1` count as different hosts. Add both if you aren't sure.
4. Keep `scope` limited to scopes your Descope server defines.
5. Enable CIMD for the MCP server in the Descope Console and disable DCR. Add the exact host that serves your file (for example `<username>.github.io`) to the approved domains. Use that host and not a broader one, because Descope will trust client metadata from every domain on the list.

Docs: [Client ID Metadata Documents (MCP spec)](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization), the [IETF draft](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/) and Descope's [client registration methods](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers/registration-methods).

## Try it: the progressive-scoping walkthrough

1. Run the inspector: `npx @modelcontextprotocol/inspector@latest`
2. Choose **Streamable HTTP** and enter `http://localhost:3000/mcp`.
3. Open the OAuth settings and tell the inspector to identify itself with CIMD, using the public URL of your metadata file (for example `https://<username>.github.io/<repo>/cimd/flag-desk-client.json`). The setting is named differently across inspector versions. Without this step the inspector falls back to dynamic registration, which this demo has disabled.
4. When the inspector sends you to Descope to approve scopes (in the browser), approve **only `flags:read`** by unticking `flags:write`. Sign in, approve, then connect.
5. Run `list_flags`. It succeeds, and the server logs `[list_flags] read by <client> …`.
6. Run `set_flag` with `{"name": "dark-mode", "enabled": false}`. It is **refused**. The server answers `403` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="flags:read flags:write"`. The `scope` value lists the token's current scopes plus the missing one, which is what the client (MCP inspector) asks for next.
7. Authorize again, this time approving `flags:write` on Descope's consent screen.
8. Run `set_flag` again. It succeeds, and the server logs `[set_flag] "dark-mode" turned OFF by <client> …`. The `set_flag` response includes `changedBy` (the client ID) and `tokenScopes`. Both come from the verified token, not from anything the caller typed.

> **Tip:** If the consent screen doesn't allow you to change the scopes on a second try, Descope has saved your earlier approval. Revoke access in the Descope Console (**Agentic Identity Hub → Agentic Identity**) and try again.

## How the code works

Everything is in [src/server.ts](src/server.ts), in the order below.

1. **Config.** `requireEnv` reads `SERVER_URL` and the discovery URL and stops with a helpful message if one is missing. A few sanity checks follow: a valid `PORT`, a `SERVER_URL` that ends in `/mcp`, and a `SERVER_URL` port that matches `PORT`.
2. **Data.** `flags` is a plain in-memory object. It resets when the server restarts. This works fine for a demo, and a real one might use a database.
3. **Tools.** `defineTool` from [`@descope/mcp-express`](https://www.npmjs.com/package/@descope/mcp-express) declares a tool's name, input (a [Zod](https://zod.dev) schema), the `scopes` it requires, and a handler.
   - `list_flags` requires `flags:read`.
   - `set_flag` requires `flags:write`. Its handler reads `extra.authInfo.clientId` and `extra.authInfo.scopes`, which come from the **validated** token.
4. **Provider.** `DescopeMcpProvider` points the SDK at your Descope MCP server. The code passes `dynamicClientRegistrationOptions: { attributeScopes: [] }` because the SDK advertises a default `profile` scope that this Descope server doesn't define. Clients would request it and Descope would reject the request.
5. **Express app.** `express.json()` comes first, so the SDK can read the body and see which tool a request is calling. `descopeMcpAuthRouter` then:
   - serves the OAuth discovery endpoints, such as `/.well-known/oauth-protected-resource/mcp`
   - requires and validates the Bearer token on `/mcp` (signature, audience, expiry)
   - refuses calls whose token lacks a tool's scopes
6. Note **`.enable()` on `set_flag`.** By default the SDK hides tools a token has no scope for. Calling `.enable()` keeps `set_flag` visible in `tools/list`, so a client can discover it, try it, get the `403`, and ask for the missing scope. This allows *progressive scoping* to work properly.
7. **Errors and startup.** A small error handler returns JSON for bad request bodies. `app.listen` checks for bind errors such as a port already in use.

## Troubleshooting

| What you see | Likely cause and fix |
| --- | --- |
| `fetch failed` in the inspector | The MCP server isn't running, or the URL is wrong. Check it with the `curl` above. |
| `invalid_scope … invalid=[profile]` | The client asked for a scope Descope doesn't define. The CIMD `scope` and the server's advertised scopes must only list `flags:read` and `flags:write`. |
| Login fails before the Descope screen appears | The inspector isn't set to use your CIMD URL (it falls back to DCR), or the CIMD host isn't in Descope's approved domains. |
| Redirect URI mismatch | The inspector's address doesn't match `redirect_uris` in the CIMD. Open it at `localhost`, or add the `127.0.0.1` URLs. |
| Can't uncheck `flags:write` on a second login | Descope remembers the earlier consent. Revoke access in the Descope Console (**Agentic Identity Hub → Agentic Identity**). |
| `Failed to start … EADDRINUSE` | Something else is using the port. Stop it, or set `PORT` (and update `SERVER_URL` to match). |
| `401` on every call | The token's audience doesn't match `SERVER_URL`. Make sure `SERVER_URL` includes `/mcp` and matches the URL set in Descope. |

## Notes

- This is a **demo**: the data is in memory, there is no rate limiting, and the server binds to localhost only. Don't expose it publicly without hardening it first.
- To deploy it for real, set `SERVER_URL` to the public **HTTPS** URL and update the MCP server's URL in Descope to match.

## Learn more

- [Model Context Protocol: Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [`@descope/mcp-express` on npm](https://www.npmjs.com/package/@descope/mcp-express)
- [Descope documentation](https://docs.descope.com)
- [OAuth 2.1 draft](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/) and [Protected Resource Metadata (RFC 9728)](https://www.rfc-editor.org/rfc/rfc9728)
- [MCP Inspector](https://github.com/modelcontextprotocol/inspector)

---

**Author:** Manish Hatwalne (Dec 2026)