# CCProxy - CloudFront-like Edge Proxy

A comprehensive edge proxy system with behavior-based routing, multi-origin support, synthetic load balancer, and dynamic service discovery.

## Features

- **Behavior-Based Routing**: Configure different caching strategies per path pattern
- **Multi-Origin Support**: Route requests to different backend services
- **Synthetic Load Balancer**: WebSocket-based coordination and service discovery
- **Advanced Caching**: Cache-first, network-first strategies with TTL management
- **Background Refresh**: Proactive cache updates based on TTL
- **Structured Logging**: Configurable logging with request tracing
- **Configuration Management**: CLI, environment variables, and JSON config files
- **Service Discovery**: Dynamic proxy registration via servers.txt manifest

## Quick Start

### 1. Install Dependencies
```bash
bun install
```

### 2. Start Load Balancer
```bash
# Default configuration
bun run dev:lb

# With custom config
bun run dev:lb-config
```

### 3. Start Proxy Server
```bash
# Default configuration
bun run dev

# With custom config  
bun run dev:config
```

## Configuration

### Proxy Configuration (`proxy.config.json`)
```json
{
  "port": 8080,
  "proxyId": "proxy-production-01",
  "lbUrl": "ws://localhost:9000",
  "behaviorConfigPath": "behaviors.config.json",
  "cacheDir": "files",
  "dbPath": "db.sqlite",
  "logLevel": "info",
  "maxConcurrentRequests": 100,
  "requestTimeout": 30000
}
```

### Load Balancer Configuration (`lb.config.json`)
```json
{
  "port": 9000,
  "heartbeatInterval": 60000,
  "staleTimeout": 180000,
  "gcInterval": 120000,
  "maxProxies": 100,
  "requireAuth": false,
  "corsOrigins": ["*"]
}
```

### Behavior Configuration (`behaviors.config.json`)
```json
[
  {
    "name": "Games CDN",
    "category": "GAMES", 
    "pathPattern": "/games/*",
    "origin": "https://games-cdn.example.com",
    "strategy": "cache-first",
    "ttlMs": 86400000,
    "cacheKeyMode": "ignore-query",
    "setHeaders": {
      "Cache-Control": "public, max-age=86400"
    }
  }
]
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PROXY_PORT` | Proxy server port | `8080` |
| `PROXY_ID` | Proxy identifier | `proxy-<timestamp>` |
| `LB_URL` | Load balancer WebSocket URL | `ws://localhost:9000` |
| `LB_PORT` | Load balancer port | `9000` |
| `BEHAVIOR_CONFIG` | Behaviors configuration file | `behaviors.config.json` |
| `CACHE_DIR` | Cache directory | `files` |
| `DB_PATH` | SQLite database path | `db.sqlite` |
| `LOG_LEVEL` | Log level (error/warn/info/debug) | `info` |

## CLI Usage

### Proxy Server
```bash
# Show help
bun run index.ts --help

# Use custom config
bun run index.ts --config my-proxy.json

# Environment override
PROXY_PORT=8081 LOG_LEVEL=debug bun run index.ts
```

### Load Balancer
```bash
# Show help
bun run lb/index.ts --help

# Use custom config
bun run lb/index.ts --lb-config my-lb.json

# Environment override
LB_PORT=9001 bun run lb/index.ts
```

## Behavior Configuration

### Cache Strategies

#### Cache-First
Serves from cache if available and fresh, otherwise fetches from origin:
```json
{
  "strategy": "cache-first",
  "ttlMs": 3600000
}
```

#### Network-First  
Always tries origin first, falls back to stale cache on failure:
```json
{
  "strategy": "network-first",
  "ttlMs": 300000
}
```

### Cache Key Modes

#### Ignore Query Parameters
```json
{
  "cacheKeyMode": "ignore-query"
}
```

#### Include All Query Parameters
```json
{
  "cacheKeyMode": "include-query"
}
```

#### Include Specific Query Parameters
```json
{
  "cacheKeyMode": "include-query",
  "includeQueryParams": ["version", "platform"]
}
```

#### Hash Query Parameters
```json
{
  "cacheKeyMode": "hash-query"
}
```

## Load Balancer API

### WebSocket Endpoints
- `ws://localhost:9000/ws` - Proxy registration and heartbeat

### HTTP Endpoints
- `GET /servers.txt` - Full server manifest (hostname:port format)
- `GET /server/:category` - Single server by category
- `GET /health` - Health status

### Server Manifest Format
The `/servers.txt` endpoint returns:
```
games.example.com:8080
roms.example.com:8081  
api.example.com:8082
```

## Development

### Project Structure
```
├── index.ts                 # Main proxy server
├── lb/
│   ├── index.ts            # Load balancer entry point
│   ├── load-balancer.ts    # Load balancer implementation  
│   └── registry.ts         # Proxy registry management
├── behavior.ts             # Behavior matching and config
├── behavior-executor.ts    # Cache strategy execution
├── cache.ts                # Cache management (SQLite)
├── fetcher-pool.ts         # Multi-origin request handling
├── lb-client.ts            # Load balancer client
├── config.ts               # Configuration management
├── logger.ts               # Structured logging
└── background-refresh.ts   # Proactive cache updates
```

### Building
```bash
# Build proxy server
bun run build

# Build load balancer
bun run build:lb
```

### Testing
```bash
# Run tests
bun test

# Test with curl
curl -v http://localhost:8080/games/mario.zip
curl -v http://localhost:9000/health
curl -v http://localhost:9000/servers.txt
```

### Logging
Logs include structured data for monitoring:
```
[2024-01-15T10:30:00.000Z] INFO [proxy] Request GET /games/mario.zip {requestId="req-123", behavior="Games CDN"}
[2024-01-15T10:30:00.100Z] DEBUG [cache] Cache hit: /games/mario.zip {cacheKey="games_mario.zip", behavior="Games CDN"}
[2024-01-15T10:30:00.101Z] INFO [proxy] Response 200 {requestId="req-123", duration=101, behavior="Games CDN"}
```

## Production Deployment

### Docker Compose Example
```yaml
version: '3.8'
services:
  lb:
    build: .
    command: bun run lb/index.ts
    ports:
      - "9000:9000"
    environment:
      - LOG_LEVEL=info
      - LB_PORT=9000

  proxy1:
    build: .
    command: bun run index.ts
    ports:
      - "8080:8080"
    environment:
      - PROXY_PORT=8080
      - PROXY_ID=proxy-1
      - LB_URL=ws://lb:9000
    depends_on:
      - lb

  proxy2:
    build: .  
    command: bun run index.ts
    ports:
      - "8081:8080"
    environment:
      - PROXY_PORT=8080
      - PROXY_ID=proxy-2
      - LB_URL=ws://lb:9000
    depends_on:
      - lb
```

### Monitoring
- Check `/health` endpoint for load balancer status
- Monitor structured logs for request patterns
- Use background refresh stats for cache performance

## License

MIT License - see LICENSE file for details.