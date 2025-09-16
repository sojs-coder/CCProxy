# CCProxy Deployment Guide

## Production Deployment

### Prerequisites
- Node.js 18+ or Bun runtime
- SQLite3
- Linux/Windows/macOS server

### 1. Environment Setup

```bash
# Install dependencies
bun install

# Build applications
bun run build
bun run build:lb
```

### 2. Configuration Files

Create production configuration files:

**`proxy.prod.json`**
```json
{
  "port": 8080,
  "proxyId": "proxy-prod-01", 
  "lbUrl": "ws://lb.internal:9000",
  "behaviorConfigPath": "behaviors.prod.json",
  "cacheDir": "/var/cache/ccproxy",
  "dbPath": "/var/lib/ccproxy/proxy.sqlite",
  "logLevel": "info",
  "maxConcurrentRequests": 500,
  "requestTimeout": 30000
}
```

**`lb.prod.json`**
```json
{
  "port": 9000,
  "heartbeatInterval": 30000,
  "staleTimeout": 90000, 
  "gcInterval": 60000,
  "maxProxies": 50,
  "requireAuth": true,
  "corsOrigins": ["https://dashboard.example.com"]
}
```

**`behaviors.prod.json`**
```json
[
  {
    "name": "Games CDN Production",
    "category": "GAMES",
    "pathPattern": "/games/*", 
    "origin": "https://games-cdn.prod.example.com",
    "strategy": "cache-first",
    "ttlMs": 86400000,
    "cacheKeyMode": "ignore-query",
    "setHeaders": {
      "Cache-Control": "public, max-age=86400",
      "X-CDN-Server": "ccproxy"
    }
  }
]
```

### 3. Environment Variables

```bash
# Load Balancer
export LB_PORT=9000
export LB_DB_PATH=/var/lib/ccproxy/lb-registry.sqlite
export LOG_LEVEL=info

# Proxy Servers  
export PROXY_PORT=8080
export PROXY_ID=proxy-prod-01
export LB_URL=ws://lb.internal:9000
export CACHE_DIR=/var/cache/ccproxy
export DB_PATH=/var/lib/ccproxy/proxy.sqlite
```

### 4. Directory Structure

```bash
# Create required directories
sudo mkdir -p /var/lib/ccproxy
sudo mkdir -p /var/cache/ccproxy
sudo mkdir -p /var/log/ccproxy
sudo chown -R ccproxy:ccproxy /var/lib/ccproxy /var/cache/ccproxy /var/log/ccproxy
```

### 5. Systemd Services

**`/etc/systemd/system/ccproxy-lb.service`**
```ini
[Unit]
Description=CCProxy Load Balancer
After=network.target

[Service]
Type=simple
User=ccproxy
Group=ccproxy
WorkingDirectory=/opt/ccproxy
ExecStart=/usr/local/bin/bun run dist/lb-index.js --lb-config /opt/ccproxy/lb.prod.json
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=LB_PORT=9000
Environment=LB_DB_PATH=/var/lib/ccproxy/lb-registry.sqlite
StandardOutput=append:/var/log/ccproxy/lb.log
StandardError=append:/var/log/ccproxy/lb-error.log

[Install]
WantedBy=multi-user.target
```

**`/etc/systemd/system/ccproxy@.service`**
```ini
[Unit]
Description=CCProxy Server %i
After=network.target ccproxy-lb.service
Requires=ccproxy-lb.service

[Service]
Type=simple
User=ccproxy
Group=ccproxy
WorkingDirectory=/opt/ccproxy
ExecStart=/usr/local/bin/bun run dist/index.js --config /opt/ccproxy/proxy-%i.json
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=PROXY_ID=proxy-%i
StandardOutput=append:/var/log/ccproxy/proxy-%i.log
StandardError=append:/var/log/ccproxy/proxy-%i-error.log

[Install]
WantedBy=multi-user.target
```

### 6. Load Balancer Setup

```bash
# Enable and start load balancer
sudo systemctl enable ccproxy-lb
sudo systemctl start ccproxy-lb

# Check status
sudo systemctl status ccproxy-lb
```

### 7. Proxy Servers Setup

```bash
# Start multiple proxy instances
sudo systemctl enable ccproxy@01
sudo systemctl enable ccproxy@02
sudo systemctl enable ccproxy@03

sudo systemctl start ccproxy@01
sudo systemctl start ccproxy@02
sudo systemctl start ccproxy@03

# Check proxy status
sudo systemctl status ccproxy@01
```

### 8. Reverse Proxy (Nginx)

**`/etc/nginx/sites-available/ccproxy`**
```nginx
upstream ccproxy_backends {
    server 127.0.0.1:8080;
    server 127.0.0.1:8081; 
    server 127.0.0.1:8082;
}

server {
    listen 80;
    server_name cdn.example.com;
    
    # Redirect HTTP to HTTPS
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name cdn.example.com;
    
    ssl_certificate /etc/ssl/certs/cdn.example.com.crt;
    ssl_certificate_key /etc/ssl/private/cdn.example.com.key;
    
    # Rate limiting
    limit_req_zone $binary_remote_addr zone=ccproxy:10m rate=10r/s;
    limit_req zone=ccproxy burst=20 nodelay;
    
    location / {
        proxy_pass http://ccproxy_backends;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        
        # Timeouts
        proxy_connect_timeout 5s;
        proxy_send_timeout 30s;
        proxy_read_timeout 30s;
        
        # Buffer settings
        proxy_buffering on;
        proxy_buffer_size 4k;
        proxy_buffers 8 4k;
    }
    
    # Load balancer admin interface
    location /lb/ {
        proxy_pass http://127.0.0.1:9000/;
        proxy_set_header Host $host;
        
        # Restrict access
        allow 10.0.0.0/8;
        allow 192.168.0.0/16;
        deny all;
    }
}
```

## Docker Deployment

### 1. Dockerfile

```dockerfile
FROM oven/bun:alpine

WORKDIR /app

# Copy package files
COPY package.json bun.lockb ./

# Install dependencies
RUN bun install --production

# Copy source code
COPY . .

# Build applications
RUN bun run build && bun run build:lb

# Create cache and db directories
RUN mkdir -p /app/cache /app/db

# Set permissions
RUN chown -R bun:bun /app

USER bun

# Default command
CMD ["bun", "run", "dist/index.js"]
```

### 2. Docker Compose

```yaml
version: '3.8'

services:
  lb:
    build: .
    command: bun run dist/lb-index.js
    ports:
      - "9000:9000"
    environment:
      - NODE_ENV=production
      - LB_PORT=9000
      - LB_DB_PATH=/app/db/lb-registry.sqlite
      - LOG_LEVEL=info
    volumes:
      - lb_data:/app/db
      - ./lb.prod.json:/app/lb.prod.json
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:9000/health"]
      interval: 30s
      timeout: 10s
      retries: 3

  proxy1:
    build: .
    command: bun run dist/index.js --config proxy.prod.json
    ports:
      - "8080:8080"
    environment:
      - NODE_ENV=production
      - PROXY_ID=proxy-docker-01
      - LB_URL=ws://lb:9000
    volumes:
      - proxy1_cache:/app/cache
      - proxy1_db:/app/db
      - ./proxy.prod.json:/app/proxy.prod.json
      - ./behaviors.prod.json:/app/behaviors.prod.json
    depends_on:
      - lb
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/health"]
      interval: 30s
      timeout: 10s
      retries: 3

  proxy2:
    build: .
    command: bun run dist/index.js --config proxy.prod.json
    ports:
      - "8081:8080"
    environment:
      - NODE_ENV=production
      - PROXY_ID=proxy-docker-02
      - LB_URL=ws://lb:9000
    volumes:
      - proxy2_cache:/app/cache
      - proxy2_db:/app/db
      - ./proxy.prod.json:/app/proxy.prod.json
      - ./behaviors.prod.json:/app/behaviors.prod.json
    depends_on:
      - lb

  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf
      - ./ssl:/etc/ssl/certs
    depends_on:
      - proxy1
      - proxy2

volumes:
  lb_data:
  proxy1_cache:
  proxy1_db:
  proxy2_cache:
  proxy2_db:
```

## Monitoring and Operations

### 1. Health Check Endpoints

```bash
# Load Balancer Health
curl http://localhost:9000/health

# Proxy Registry Status  
curl http://localhost:9000/servers.txt

# Individual Category Status
curl http://localhost:9000/server/GAMES
```

### 2. Logging

```bash
# View real-time logs
tail -f /var/log/ccproxy/lb.log
tail -f /var/log/ccproxy/proxy-01.log

# Search for errors
grep "ERROR" /var/log/ccproxy/*.log

# Monitor specific request
grep "req-123456" /var/log/ccproxy/proxy-01.log
```

### 3. Performance Monitoring

Monitor key metrics:
- Request rate and latency
- Cache hit ratio
- Circuit breaker states
- Proxy health scores
- Error rates by category

### 4. Database Maintenance

```bash
# Backup registry
cp /var/lib/ccproxy/lb-registry.sqlite /backup/

# Analyze cache database
sqlite3 /var/lib/ccproxy/proxy.sqlite "SELECT COUNT(*) FROM cache;"

# Clean old cache entries
sqlite3 /var/lib/ccproxy/proxy.sqlite "DELETE FROM cache WHERE last_updated < strftime('%s', 'now', '-30 days') * 1000;"
```

## Security Considerations

### 1. Network Security
- Use internal networks for LB-proxy communication
- Implement firewall rules
- Use TLS for external traffic

### 2. Access Control
- Restrict LB admin endpoints
- Use strong proxy IDs
- Monitor connection patterns

### 3. Resource Limits
- Configure memory limits
- Set disk space quotas
- Monitor CPU usage

### 4. Updates
- Regular dependency updates
- Security patch management
- Configuration audits

This deployment guide provides a production-ready setup for the CCProxy system with high availability, monitoring, and security best practices.