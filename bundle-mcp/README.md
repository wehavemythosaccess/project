# bundle-mcp

Point it at a website, get an MCP server for the API its JavaScript calls.

```bash
cd bundle-mcp && npm ci        # Node 23.6+ (runs the .ts sources directly)
node src/cli.ts hn.algolia.com
```

```
5 endpoints, 0 GraphQL operations from 2 files -> hn.algolia.com.mcp.json
  GET    /api/v1/items/{objectID}
  GET    /popular.json
  GET    https://hacker-news.firebaseio.com/v0/topstories.json
  GET    https://hn.algolia.com/api/v1/search  (method guessed)
  GET    https://hn.algolia.com/api/v1/search_by_date  (method guessed)

Add it to your agent:
  claude mcp add hn-algolia-com -- node …/bundle-mcp/src/cli.ts serve …/hn.algolia.com.mcp.json
```

Your agent then has `get_api_v1_items_by_objectid`, `get_hn_api_v1_search`, … and `http_request` for anything the scan missed.

## How it works

1. **Crawl** (`src/crawl.ts`). Loads the page, collects `<script src>`, `modulepreload`/preload links and inline scripts, then follows every chunk those scripts mention: `.js` string literals (Vite, Next.js build manifests, RSC payloads) and webpack chunk maps (`"static/chunks/"+e+"."+{42:"a1b2c3"}[e]+".js"`). Only scripts on the site's own domain unless `--all-origins`. Stops at `--max-files` (400).
2. **Extract** (`src/extract.ts`). Parses each file with acorn and looks for
   - `fetch(url, {method, body: JSON.stringify({...})})`, `new Request(...)`
   - axios-style `client.get/post/put/patch/delete(url, data, {params})`
   - `xhr.open("PUT", url)`, `navigator.sendBeacon`, `new EventSource`
   - request objects: `axios({url, method, data, params})`, `$.ajax({url, type})`
   - GraphQL documents (`query Name($id: ID!) {…}`, `gql` tags)
   - any other string that looks like an API path (`/api/…`, `/v2/…`, `https://api.…`), kept with a guessed method
   - `baseURL`/`apiUrl` config values
   - code hidden in `eval("…")` (webpack dev builds)

   URLs built from pieces become templates: `"/api/users/".concat(e.id)` → `/api/users/{id}`; a leading unknown base (`${API}/users`) is dropped. Client router patterns (`/users/:id`), assets and well-known third-party hosts are ignored.
3. **Serve** (`src/server.ts`). Reads the manifest (`<host>.mcp.json`, plain JSON you can edit) and exposes one MCP tool per endpoint (path params, `query`, `body`, `headers`), one per GraphQL operation, plus `http_request`. Responses come back as status line, content type and body (truncated at 50k chars); 4xx/5xx are marked as errors.

## Options

```
bundle-mcp scan <url> [-o file] [--max-files n] [--all-origins] [-H "K: V"]
bundle-mcp serve <manifest> [--base url] [-H "K: V"] [--read-only] [--include regex]
```

- **Logged-in APIs**: copy your cookie or bearer token from the browser and pass `-H "Cookie: …"` / `-H "Authorization: Bearer …"` to `serve`, or set `BUNDLE_MCP_HEADERS='{"authorization":"Bearer …"}'`. They are sent with every call, so only use this with your own account.
- **`--base`**: relative paths go to the scanned origin by default. Point them elsewhere when the app talks to a separate API host (the manifest's `baseUrls` lists the ones found in the bundle).
- **`--read-only`**: only GET/HEAD endpoints and GraphQL queries; `http_request` is limited to GET/HEAD.
- **`--include`**: e.g. `--include "/api/v1/(items|search)"` to keep the tool list short.

## Limits

Static analysis only: no headless browser, so endpoints built at runtime from config the bundle does not contain, WebSockets, and pages behind a login or bot wall (Cloudflare 403) are missed. Request body shapes are just the top-level keys the bundle shows. Check the site's terms before automating it.

## Check

```bash
npm run check   # tsc --noEmit + node --test (fixture site → scan → MCP over stdio → real HTTP calls)
```
