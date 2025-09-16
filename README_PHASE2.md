# Phase 2 Implementation - CloudFront-like Edge Node with Load Balancer

## What's Been Implemented

✅ **Behavior System**: Path-based routing with configurable origins and caching strategies
✅ **Multi-Origin Support**: Different behaviors can route to different upstream servers  
✅ **Caching Strategies**: cache-first and network-first with TTL management
✅ **Load Balancer (lb)**: WebSocket-based proxy registration and heartbeat system
✅ **Discovery Service**: `/servers.txt` manifest and `/server/:category` endpoints
✅ **Graceful Integration**: Proxy auto-registers with lb and handles shutdown properly

## Quick Start

### 1. Start the Load Balancer
```bash
# Terminal 1
cd "c:\Users\matfu\Documents\programming\Interceptor\CCProxy"
bun run lb/index.ts
```

### 2. Start the Proxy Server  
```bash
# Terminal 2
cd "c:\Users\matfu\Documents\programming\Interceptor\CCProxy"  
bun run index.ts
```

### 3. Test the System
```bash
# Check lb health
curl http://localhost:9000/health

# Get all servers
curl http://localhost:9000/servers.txt

# Get a single GAMES server
curl http://localhost:9000/server/GAMES

# Test proxy with different behaviors
curl http://localhost:8080/                    # HOST behavior 
curl http://localhost:8080/games/test.js       # GAMES behavior
curl http://localhost:8080/roms/file.bin       # ROMS behavior
```

## Architecture Overview

```
[Client] -> [Proxy:8080] -> [Origin servers via behaviors]
              |
              v (WebSocket)
          [LoadBalancer:9000] -> [/servers.txt, /server/:type, /health]
```

### Behavior Configuration (behaviors.config.json)
- **GAMES**: `/games/*` -> cache-first with query hashing
- **ROMS**: `/roms/*` -> cache-first with query hashing  
- **HOST**: `/*` -> catch-all for main website content

### Load Balancer Features
- **Registration**: Proxies auto-register their behaviors on startup
- **Heartbeat**: 60s PING/PONG to detect stale proxies
- **Discovery**: Text-based server manifest for client consumption
- **Selection**: Fastest-responding proxy per category

### Cache Behavior
- **cache-first**: Check local cache → serve if fresh → else fetch & cache & serve
- **network-first**: Always fetch → if fail and cached → serve stale with warning
- **TTL**: Configurable per-behavior (default: 7 days)
- **Query Handling**: Hash query params for unique cache keys

## What Changed from Phase 1

1. **Single Origin → Multi-Origin**: Each behavior can target different upstream servers
2. **Simple Proxy → Behavior Router**: Path-based routing with strategy selection  
3. **Standalone → Coordinated**: Proxy registers with central lb for service discovery
4. **Static Config → Dynamic Discovery**: Clients get live proxy list via lb endpoints

## Next Steps for Production

- [ ] Add authentication between proxy and lb
- [ ] Implement proper logging and metrics  
- [ ] Add configuration file loading from CLI args
- [ ] Create Docker containers for easy deployment
- [ ] Add health checks and circuit breakers
- [ ] Implement weighted selection and geographic routing

## File Structure
```
CCProxy/
├── behavior.ts              # Core behavior matching logic
├── behavior-executor.ts     # Strategy execution (cache-first/network-first)
├── behaviors.config.json    # Behavior definitions  
├── fetcher-pool.ts         # Multi-origin fetcher management
├── lb-client.ts            # WebSocket client for lb communication
├── lb/                     # Load balancer implementation
│   ├── index.ts           # LB entry point
│   ├── load-balancer.ts   # HTTP + WebSocket server
│   └── registry.ts        # Proxy registry management
├── index.ts               # Main proxy server (refactored)
└── [existing cache/file-server modules...]
```

The system is now a complete distributed caching edge network with service discovery!