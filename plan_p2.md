# Phase 2 Plan: Behaviors, Multi-Origin Routing, Synthetic Load Balancer (lb)

## Overview
This phase extends the existing single-origin cache proxy into a flexible, CloudFront-like edge node with:

1. Behavior-based routing (path pattern + origin + fetch strategy)
2. Pluggable caching policies (cache-first vs network-first + weekly refresh)
3. A lightweight coordination service (lb) that tracks active proxy nodes
4. A dynamic `servers.txt` manifest file for clients to discover game/content/CDN endpoints
5. A WebSocket-based registration + heartbeat protocol between proxies and the lb
6. Extensible categories: GAMES, ROMS, HOST (clarify roles for consumer apps)

The system is still intentionally simple (no real load balancing logic yet) but structured for future scaling (e.g., latency scoring, region tags, health degradation, etc.).

---
## 1. Behavior System

### 1.1 Behavior Definition
Create a `Behavior` class / interface:
```ts
interface BehaviorConfig {
  name?: string;                // Optional identifier, e.g. "GamesContent"
  category: 'GAMES' | 'ROMS' | 'HOST';
  pathPattern: string;          // e.g. '/games/*', '/roms/*', '/*'
  origin: string;               // Base URL: e.g. 'https://ccported.click'
  strategy: 'cache-first' | 'network-first';
  ttlMs?: number;               // Optional override (default: 7 days)
  cacheKeyMode?: 'ignore-query' | 'include-query' | 'hash-query';
  includeQueryParams?: string[];// If cacheKeyMode === 'include-query', restrict to these keys
  passThroughHeaders?: string[];// Headers to forward to origin
  setHeaders?: Record<string,string>; // Headers to add to client response
}
```

### 1.2 Matching Logic
- Maintain an ordered array of behaviors. First match wins.
- Path pattern supports:
  - Exact: `/sw.js`
  - Wildcard suffix: `/games/*` (prefix match)
  - Root catch-all: `/*`
- Future extension: add simple glob or regex handling.

Pseudo-code:
```ts
function matchBehavior(urlPath: string, behaviors: BehaviorConfig[]): BehaviorConfig | null {
  for (const b of behaviors) {
    if (b.pathPattern === '/*') return b; // last fallback
    if (b.pathPattern.endsWith('*')) {
      const base = b.pathPattern.slice(0, -1); // remove '*'
      if (urlPath.startsWith(base)) return b;
    } else if (b.pathPattern === urlPath) {
      return b;
    }
  }
  return null;
}
```

### 1.3 Strategy Semantics
| Strategy        | Flow |
|-----------------|------|
| cache-first     | If cached + fresh => serve; else fetch, update cache, serve |
| network-first   | Always attempt network; if failure and cached => serve stale; else propagate error |

### 1.4 Cache Key Policy
- Current approach uses path + hashed query. We'll refine:
  - `ignore-query`: strip entire query when generating key.
  - `include-query`: include only whitelisted query params (stable ordering -> canonical key string).
  - `hash-query`: append `_md5(<query>)` (existing style) to base path.

### 1.5 Refresh Policy
- Each behavior may set its own `ttlMs` (default: one week = 604800000 ms).
- Add a background refresher (optional future): schedule asynchronous refreshes near expiration.

### 1.6 Response Customization
- `setHeaders` lets us inject headers (e.g. `Cache-Control`, `X-Behavior`, `Access-Control-Allow-Origin`).
- For stale fallback (network-first failure), add `Warning: 110 - Response is stale` header.

---
## 2. Integrating Behaviors Into the Proxy

### 2.1 New Modules
- `behavior.ts`: defines `BehaviorConfig`, matcher, and helper functions.
- `behavior-router.ts`: encapsulates selection + execution logic.
- Refactor existing `index.ts` to:
  1. Parse URL path
  2. Match a behavior
  3. Delegate to `BehaviorExecutor` which uses `CacheManager` + enhanced `ProxyFetcher` (now per-origin)

### 2.2 Multi-Origin Support
- Replace single `ProxyFetcher` with a map keyed by origin.
- Lazy-create fetchers: `fetcherPool.get(origin) || new ProxyFetcher(origin, cacheManager)`
- Each fetcher inherits behavior-specific headers.

### 2.3 Execution Flow
```mermaid
graph TD;
A[Incoming Request] --> B[Parse URL]
B --> C[Match Behavior]
C -->|No Match| F[404]
C --> D{Strategy}
D -->|cache-first| E1[Check Cache -> Fresh? Serve : Fetch -> Cache -> Serve]
D -->|network-first| E2[Fetch -> Success? Cache & Serve : Fallback Cache? -> Serve Stale : Error]
```

### 2.4 Error Handling
- Network timeout -> if strategy === network-first && stale exists -> serve stale
- Origin 404 -> cache a small 404 marker file (to avoid repeated upstream hits)
- Other 5xx upstream -> do not overwrite cache unless explicitly allowed (future flag)

---
## 3. Synthetic Load Balancer (lb)

### 3.1 Purpose
- Tracks active proxy nodes
- Provides discovery endpoints for clients (text-based)
- Does NOT reverse-proxy traffic yet; only metadata.

### 3.2 Components
- `lb/index.ts`: Express or native HTTP + WebSocket server
- SQLite registry with shape:
```ts
interface RegisteredProxy {
  id: string;                // generated or provided
  host: string;              // public base URL (e.g. http://proxy1.example.com:8080)
  behaviors: BehaviorConfig[];
  lastSeen: number;          // unix ms
  lastAck: number;               // How quick they respond to ping/pong polling
}
```

### 3.3 WebSocket Protocol
Client (proxy) connects: `ws://lb-host:port/ws`

Messages (JSON):
```jsonc
// Sent by proxy after connect
{ "type": "REGISTER", "id": "proxy-1", "host": "http://127.0.0.1:8080", "behaviors": [ ...BehaviorConfig ] }

// Heartbeat
{ "type": "PING" }
{ "type": "PONG" }

// Graceful shutdown
{ "type": "UNREGISTER", "id": "proxy-1" }
```

Server responses / pushes:
```jsonc
{ "type": "REGISTERED", "id": "proxy-1" }
{ "type": "ERROR", "message": "Missing behaviors" }
{ "type": "ACK", "at": 1690000000000 }
```

### 3.4 Heartbeats
- lb sends `PING` every 60s to all proxies.
- Proxy must respond with `PONG` within timeout (e.g., 10s) -> else mark stale.
- Stale entries older than 2 intervals are purged.

### 3.5 Shutdown Flow
- On SIGINT in proxy -> send `UNREGISTER` then close.
- lb removes proxy record immediately.

---
## 4. servers.txt Format
Plaintext, line-delimited, grouped by category.
List of possible behaviors a client can hit to recieve files.
Eg: A client wants a game behavior, can parse and extract `<GAMES>` category behaviors.

Current format (provided):
```
<GAMES> ccgstatic.com Charlie games/
<GAMES> ccported.click Ellay games/
<HOST>  ccported.click Ellay
```
`<BEHAVIOR CATEGORY> PROXY_HOST PROXY_ID BEHAVIOR_PATH`

### 4.1 Extended Format Generated by lb
```
# Generated at 2025-09-16T12:00:00Z
# Active proxies: 3
<GAMES> some-proxy.example.com proxy-1 games/
<GAMES> other-proxy.example.com proxy-2 games/
<ROMS>  roms.proxy.other.com proxy-1 roms/
<HOST>  example.com proxy-3 /
```
Fields:
1. Tag: <GAMES|ROMS|HOST>
2. Proxy Hostname
3. Proxy ID
4. Proxy Path

### 4.2 Single Category Endpoints
- `/server/GAMES` -> returns one (selection rule: random or round-robin)
- `/server/HOST` -> same for host category
- `/SERVER/:param` -> returns one :param 
- 404 if category empty

### 4.3 Selection Policy 
- quickest polling proxy (`registeredProxy.lastAck`)

---
## 5. API / Endpoints (lb)
| Method | Path            | Purpose |
|--------|-----------------|---------|
| GET    | /servers.txt    | Full manifest |
| GET    | /server/:type   | Single server for type (GAMES/ROMS/HOST) |
| GET    | /health         | Simple OK + counts |
| WS     | /ws             | Registration + heartbeats |

---
## 6. Proxy Node Changes

### 6.1 Config Structure
Add a `behaviors.config.json` or inline define in code:
```json
[
  {
    "name": "GamesBehavior",
    "category": "GAMES",
    "pathPattern": "/games/*",
    "origin": "https://games-origin.example.com",
    "strategy": "cache-first",
    "cacheKeyMode": "hash-query"
  },
  {
    "name": "SiteRoot",
    "category": "HOST",
    "pathPattern": "/*",
    "origin": "https://ccported.click",
    "strategy": "cache-first"
  }
]
```

### 6.2 Startup Flow
1. Load behaviors
2. Validate (no overlapping ambiguous patterns unless intentional)
3. Connect to lb WebSocket
4. Send REGISTER
5. Start HTTP listener
6. Start heartbeat watcher (if lb pings stop -> reconnect)

### 6.3 Shutdown Flow
1. Send UNREGISTER
2. Close WS
3. Close HTTP
4. Flush DB

---
## 7. Data Structures & Internal APIs

### 7.1 BehaviorExecutor
```ts
class BehaviorExecutor {
  constructor(private cache: CacheManager, private fetcherPool: FetcherPool) {}
  async handle(req, res, behavior: BehaviorConfig) { /* strategy dispatch */ }
}
```

### 7.2 FetcherPool
```ts
class FetcherPool {
  private map = new Map<string, ProxyFetcher>();
  get(origin: string) { /* create if missing */ }
}
```

### 7.3 Registry (lb)
```ts
class ProxyRegistry {
  private proxies = new Map<string, RegisteredProxy>();
  register(p: RegisteredProxy) {}
  unregister(id: string) {}
  touch(id: string) {}
  listByCategory(cat: string): RegisteredProxy[] {}
  gcStale(timeoutMs: number) {}
}
```

---
## 8. Security Considerations
- Validate origins (whitelist or regex) before accepting REGISTER
- Limit behavior count per proxy
- Reject duplicate proxy IDs (or auto-suffix)
- Sanitize headers before echoing to clients
- Consider signing REGISTER with shared secret (future)

---
## 9. Testing Strategy
### 9.1 Unit Tests (future optional)
- Behavior matching precedence
- Cache key generation policies
- Network-first fallback logic

### 9.2 Manual Flow
1. Start lb (`node lb/index.ts`)
2. Start proxy with behaviors
3. Verify REGISTER -> lb logs
4. Curl `http://lb:port/servers.txt`
5. Hit proxy paths and confirm origin routing + caching
6. Kill proxy -> observe UNREGISTER
7. Force unclean kill -> observe heartbeat timeout removal

---
## 10. Incremental Implementation Order
1. Define `BehaviorConfig`, matcher util
2. Refactor proxy server to use behaviors (still single origin config) 
3. Introduce multi-origin fetcher pool + strategy logic
4. Add cache key policy refinement
5. Implement lb server with registry & WebSocket
6. Add registration + heartbeat from proxy
7. Implement `servers.txt` & single-category endpoints
8. Add graceful shutdown UNREGISTER
9. Polish logging & headers
10. Optional: add CLI flags / config file loading

---
## 11. Example Behavior Resolution Scenarios
| Request Path | Behaviors Ordered | Match | Notes |
|--------------|------------------|-------|-------|
| `/games/abc.js` | `/games/*`, `/*` | `/games/*` | Specific prefix wins |
| `/roms/file.bin`| `/roms/*`, `/games/*`, `/*` | `/roms/*` | Priority order |
| `/favicon.ico`  | `/games/*`, `/*` | `/*` | Fallback |
| `/games?x=1`    | `/games/*`, `/*` | `/games/*` | Query ignored for matching |

---
## 12. Future Extensions (Not in this phase)
- Weighted routing / health scoring
- Regional awareness (geo tags)
- Admin API for dynamic behavior injection
- Streaming partial cache refresh ahead-of-expiry
- Metrics endpoint (Prometheus)
- TLS mutual auth between proxy and lb

---
## 13. Glossary
- Behavior: Rule mapping a request path to an origin with fetch + cache policy
- Origin: Upstream host providing content
- Strategy: How we decide between cache vs network
- lb: Coordination server managing registered proxies
- Proxy: Edge caching node serving client traffic

---
## 14. Acceptance Criteria
- Behavior matcher returns correct first match
- Proxy routes requests to origin based on behavior origins
- Cache-first strategy uses existing CacheManager logic
- Network-first fetch retries upstream each time, caches on success
- lb maintains active proxy list with timestamps
- `/servers.txt` reflects active proxies + their behavior categories
- `/server/{CATEGORY}` returns a valid random proxy URL for that category
- Heartbeat removal works (simulate by stopping proxy)
- Graceful shutdown triggers UNREGISTER

---
## 15. Minimal PoC Scope
To avoid overbuilding initially:
- Hardcode 2 behaviors (games + root)
- Implement only `hash-query` and `ignore-query` cache key modes
- Simple random selection for `/server/:type`
- In-memory registry (no persistence)

Once validated, expand toward full spec.

---
End of Plan.
