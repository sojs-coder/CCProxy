import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { URL } from 'url';
import { ProxyRegistry, RegisteredProxy, WSMessage } from './registry';
import { LBConfig } from '../config';
import { lbLogger } from '../logger';

export class LoadBalancer {
    private registry: ProxyRegistry;
    private wss: WebSocketServer;
    private server: http.Server;
    private heartbeatInterval: NodeJS.Timeout | null = null;
    private gcInterval: NodeJS.Timeout | null = null;
    private config: LBConfig;
    
    constructor(config: LBConfig | number = { port: 9000, heartbeatInterval: 60000, staleTimeout: 180000, gcInterval: 120000 }) {
        // Support legacy number parameter for backward compatibility
        if (typeof config === 'number') {
            this.config = {
                port: config,
                heartbeatInterval: 60000,
                staleTimeout: 180000,
                gcInterval: 120000
            };
        } else {
            this.config = config;
        }

        // Initialize registry with persistence if enabled
        const dbPath = process.env.LB_DB_PATH || 'lb-registry.sqlite';
        this.registry = new ProxyRegistry(dbPath);
        this.server = this.createHttpServer();
        this.wss = new WebSocketServer({ server: this.server });
        this.setupWebSocketHandlers();
    }
    
    private createHttpServer(): http.Server {
        return http.createServer((req, res) => {
            const url = new URL(req.url || '/', `http://localhost:${this.config.port}`);
            
            // CORS headers
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            
            if (req.method === 'OPTIONS') {
                res.writeHead(200);
                res.end();
                return;
            }
            
            try {
                if (url.pathname === '/servers.txt') {
                    this.handleServersRequest(res);
                } else if (url.pathname === '/health') {
                    this.handleHealthRequest(res);
                } else if (url.pathname.startsWith('/server/')) {
                    const category = url.pathname.substring(8); // Remove '/server/'
                    this.handleSingleServerRequest(res, category);
                } else {
                    res.writeHead(404, { 'Content-Type': 'text/plain' });
                    res.end('Not Found');
                }
            } catch (error) {
                console.error('Error handling HTTP request:', error);
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end('Internal Server Error');
            }
        });
    }
    
    private setupWebSocketHandlers(): void {
        this.wss.on('connection', (ws: WebSocket) => {
            console.log('New WebSocket connection');
            
            ws.on('message', (data: Buffer) => {
                try {
                    const message: WSMessage = JSON.parse(data.toString());
                    this.handleWebSocketMessage(ws, message);
                } catch (error) {
                    console.error('Error parsing WebSocket message:', error);
                    this.sendError(ws, 'Invalid JSON message');
                }
            });
            
            ws.on('close', () => {
                console.log('WebSocket connection closed');
            });
            
            ws.on('error', (error) => {
                console.error('WebSocket error:', error);
            });
        });
    }
    
    private handleWebSocketMessage(ws: WebSocket, message: WSMessage): void {
        switch (message.type) {
            case 'REGISTER':
                this.handleRegister(ws, message);
                break;
            case 'UNREGISTER':
                this.handleUnregister(ws, message);
                break;
            case 'PONG':
                this.handlePong(ws, message);
                break;
            default:
                this.sendError(ws, `Unknown message type: ${message.type}`);
        }
    }
    
    private handleRegister(ws: WebSocket, message: WSMessage): void {
        if (!message.id || !message.host || !message.behaviors) {
            this.sendError(ws, 'Missing required fields: id, host, behaviors');
            return;
        }
        
        const proxy = this.registry.register({
            id: message.id,
            host: message.host,
            behaviors: message.behaviors
        });
        
        // Store WebSocket reference
        (ws as any).proxyId = message.id;
        
        this.sendMessage(ws, {
            type: 'REGISTERED',
            id: message.id
        });
    }
    
    private handleUnregister(ws: WebSocket, message: WSMessage): void {
        if (!message.id) {
            this.sendError(ws, 'Missing proxy id');
            return;
        }
        
        this.registry.unregister(message.id);
        ws.close();
    }
    
    private handlePong(ws: WebSocket, message: WSMessage): void {
        const proxyId = (ws as any).proxyId;
        if (proxyId) {
            this.registry.updateAck(proxyId);
            console.log(`Received PONG from ${proxyId}`);
        }
    }
    
    private handleServersRequest(res: http.ServerResponse): void {
        const proxies = this.registry.getAllProxies();
        const lines: string[] = [
            `# Generated at ${new Date().toISOString()}`,
            `# Active proxies: ${proxies.length}`,
            `# Format: <category> hostname:port proxy-id path [score=XX] [health=latency/success]`,
            ''
        ];
        
        // Sort proxies by score for better server selection
        const sortedProxies = proxies.sort((a, b) => 
            (this.registry as any).calculateProxyScore(b) - (this.registry as any).calculateProxyScore(a)
        );
        
        for (const proxy of sortedProxies) {
            for (const behavior of proxy.behaviors) {
                // Extract hostname:port from proxy host URL
                let hostWithPort: string;
                try {
                    const url = new URL(proxy.host);
                    const defaultPort = url.protocol === 'https:' ? '443' : '80';
                    const port = url.port || defaultPort;
                    hostWithPort = port === defaultPort ? url.hostname : `${url.hostname}:${port}`;
                } catch {
                    // Fallback to original host if URL parsing fails
                    hostWithPort = proxy.host;
                }
                
                const pathPrefix = behavior.pathPattern.endsWith('*') 
                    ? behavior.pathPattern.slice(0, -1) // Remove '*'
                    : behavior.pathPattern;
                
                // Add score and health information
                const score = (this.registry as any).calculateProxyScore(proxy);
                let healthInfo = '';
                if (proxy.health) {
                    const latency = Math.round(proxy.health.latency);
                    const success = Math.round(proxy.health.successRate * 100);
                    healthInfo = ` [health=${latency}ms/${success}%]`;
                }
                
                lines.push(`<${behavior.category}> ${hostWithPort} ${proxy.id} ${pathPrefix} [score=${score.toFixed(1)}]${healthInfo}`);
            }
        }
        
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(lines.join('\n'));
    }
    
    private handleSingleServerRequest(res: http.ServerResponse, category: string): void {
        const categoryUpper = category.toUpperCase();
        const selectedProxy = this.registry.getBestProxyForCategory(categoryUpper);
        
        if (!selectedProxy) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end(`No servers available for category: ${category}`);
            return;
        }
        
        const behavior = selectedProxy.behaviors.find(b => b.category === categoryUpper);
        
        if (!behavior) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end(`No behavior found for category: ${category}`);
            return;
        }
        
        // Extract hostname:port
        let hostWithPort: string;
        try {
            const url = new URL(selectedProxy.host);
            const defaultPort = url.protocol === 'https:' ? '443' : '80';
            const port = url.port || defaultPort;
            hostWithPort = port === defaultPort ? url.hostname : `${url.hostname}:${port}`;
        } catch {
            hostWithPort = selectedProxy.host;
        }
        
        const pathPrefix = behavior.pathPattern.endsWith('*') 
            ? behavior.pathPattern.slice(0, -1) 
            : behavior.pathPattern;
        
        const result = `<${behavior.category}> ${hostWithPort} ${selectedProxy.id} ${pathPrefix}`;
        
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(result);
    }
    
    private handleHealthRequest(res: http.ServerResponse): void {
        const proxies = this.registry.getAllProxies();
        const health = {
            status: 'OK',
            timestamp: new Date().toISOString(),
            activeProxies: proxies.length,
            categories: {
                GAMES: this.registry.listByCategory('GAMES').length,
                ROMS: this.registry.listByCategory('ROMS').length,
                HOST: this.registry.listByCategory('HOST').length
            }
        };
        
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(health, null, 2));
    }
    
    private sendMessage(ws: WebSocket, message: WSMessage): void {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(message));
        }
    }
    
    private sendError(ws: WebSocket, message: string): void {
        this.sendMessage(ws, {
            type: 'ERROR',
            message
        });
    }
    
    private startHeartbeat(): void {
        this.heartbeatInterval = setInterval(() => {
            this.wss.clients.forEach((ws) => {
                if (ws.readyState === WebSocket.OPEN) {
                    const proxyId = (ws as any).proxyId;
                    if (proxyId) {
                        this.registry.touch(proxyId);
                        this.sendMessage(ws, { type: 'PING' });
                    }
                }
            });
        }, this.config.heartbeatInterval);
    }
    
    private startGarbageCollection(): void {
        this.gcInterval = setInterval(() => {
            this.registry.gcStale(this.config.staleTimeout);
        }, this.config.gcInterval);
    }
    
    public start(): void {
        this.server.listen(this.config.port, () => {
            lbLogger.info(`Load balancer listening on port ${this.config.port}`);
            lbLogger.info(`WebSocket endpoint: ws://localhost:${this.config.port}/ws`);
            lbLogger.info(`HTTP endpoints:`);
            lbLogger.info(`  GET /servers.txt - Full server manifest`);
            lbLogger.info(`  GET /server/:category - Single server by category`);
            lbLogger.info(`  GET /health - Health status`);
        });
        
        this.startHeartbeat();
        this.startGarbageCollection();
    }
    
    public stop(): void {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
        }
        if (this.gcInterval) {
            clearInterval(this.gcInterval);
        }
        
        this.wss.close();
        this.server.close();
    }
}