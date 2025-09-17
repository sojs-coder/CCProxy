# CCProxy Load Balancer - Docker Deployment

This directory contains Docker configuration for deploying the CCProxy Load Balancer.

## Quick Start

### Build and Run with Docker Compose
```bash
# Build and start the load balancer
docker-compose -f docker-compose.lb.yml up -d

# View logs
docker-compose -f docker-compose.lb.yml logs -f ccproxy-lb

# Stop the service
docker-compose -f docker-compose.lb.yml down
```

### Build and Run with Docker
```bash
# Build the image
docker build -f Dockerfile.lb -t ccproxy-lb:latest .

# Run the container
docker run -d \
  --name ccproxy-loadbalancer \
  -p 9000:9000 \
  -v ccproxy-lb-data:/app/data \
  -v $(pwd)/lb.docker.json:/app/lb.config.json:ro \
  ccproxy-lb:latest
```

## Configuration

### Environment Variables
| Variable | Default | Description |
|----------|---------|-------------|
| `NODE_ENV` | `production` | Node.js environment |
| `LB_PORT` | `9000` | WebSocket server port |
| `LB_DB_PATH` | `/app/data/lb-registry.sqlite` | SQLite database path |
| `LOG_LEVEL` | `info` | Logging level (error, warn, info, debug) |
| `LB_HEARTBEAT_INTERVAL` | `60000` | Heartbeat interval in ms |
| `LB_STALE_TIMEOUT` | `180000` | Proxy stale timeout in ms |
| `LB_GC_INTERVAL` | `120000` | Garbage collection interval in ms |
| `LB_MAX_PROXIES` | `100` | Maximum number of proxies |
| `LB_REQUIRE_AUTH` | `false` | Require authentication |

### Configuration File
Mount your custom `lb.config.json` to `/app/lb.config.json` in the container:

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

## Networking

### Ports
The load balancer will be accessible on:
- **Port 9000**: Combined WebSocket and HTTP API for proxy registration, monitoring, and health checks

### API Endpoints
- `GET /health` - Health check endpoint
- `GET /api/servers` - List all registered proxy servers
- `GET /api/servers/{category}` - Get proxy server for specific category
- `GET /api/stats` - Load balancer statistics

## Volumes

### Data Persistence
- `/app/data` - SQLite database and persistent data
- `/app/logs` - Application logs (optional)

### Configuration
- `/app/lb.config.json` - Load balancer configuration (read-only)

## Health Monitoring

The container includes built-in health checks that verify:
- HTTP API responsiveness on port 9000
- Overall service health

Check health status:
```bash
docker ps  # Shows health status
docker inspect ccproxy-loadbalancer | grep Health -A 10
```

## Production Deployment

### With Docker Swarm
```yaml
version: '3.8'

services:
  ccproxy-lb:
    image: ccproxy-lb:latest
    ports:
      - "9000:9000"
    volumes:
      - ccproxy-lb-data:/app/data
    deploy:
      replicas: 2
      restart_policy:
        condition: on-failure
        delay: 5s
        max_attempts: 3
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 256M
    networks:
      - ccproxy-network

volumes:
  ccproxy-lb-data:

networks:
  ccproxy-network:
    external: true
```

### With Kubernetes
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ccproxy-lb
spec:
  replicas: 2
  selector:
    matchLabels:
      app: ccproxy-lb
  template:
    metadata:
      labels:
        app: ccproxy-lb
    spec:
      containers:
      - name: ccproxy-lb
        image: ccproxy-lb:latest
        ports:
        - containerPort: 9000
        env:
        - name: NODE_ENV
          value: "production"
        - name: LB_PORT
          value: "9000"
        volumeMounts:
        - name: data
          mountPath: /app/data
        - name: config
          mountPath: /app/lb.config.json
          subPath: lb.config.json
        livenessProbe:
          httpGet:
            path: /health
            port: 9000
          initialDelaySeconds: 30
          periodSeconds: 10
        readinessProbe:
          httpGet:
            path: /health
            port: 9000
          initialDelaySeconds: 5
          periodSeconds: 5
      volumes:
      - name: data
        persistentVolumeClaim:
          claimName: ccproxy-lb-pvc
      - name: config
        configMap:
          name: ccproxy-lb-config
```

## Security Considerations

1. **Non-root user**: Container runs as user `ccproxy` (UID 1001)
2. **Read-only config**: Configuration file is mounted read-only
3. **Network isolation**: Use Docker networks to isolate services
4. **Resource limits**: Set appropriate memory and CPU limits
5. **Regular updates**: Keep base images updated

## Troubleshooting

### Check logs
```bash
docker logs ccproxy-loadbalancer
# or with docker-compose
docker-compose -f docker-compose.lb.yml logs ccproxy-lb
```

### Connect to container
```bash
docker exec -it ccproxy-loadbalancer sh
```

### Check health
```bash
curl http://localhost:9000/health
```

### View all registered proxies
```bash
curl http://localhost:9000/servers.txt
```

### Get server for specific category
```bash
curl http://localhost:9000/server/GAMES
```

## Development

### Build for development
```bash
# Build with development dependencies
docker build -f Dockerfile.lb --target base -t ccproxy-lb:dev .

# Run in development mode
docker run -it --rm \
  -p 9000:9000 \
  -v $(pwd):/app \
  ccproxy-lb:dev \
  bun run dev:lb
```