import { BehaviorConfig } from '../behavior';
import sqlite3 from 'sqlite3';
import { lbLogger } from '../logger';

export interface RegisteredProxy {
    id: string;
    host: string;
    behaviors: BehaviorConfig[];
    lastSeen: number;
    lastAck: number;
    health?: ProxyHealth;
}

export interface ProxyHealth {
    latency: number;
    successRate: number;
    lastHealthCheck: number;
    errorCount: number;
    totalRequests: number;
}

export interface WSMessage {
    type: 'REGISTER' | 'UNREGISTER' | 'PING' | 'PONG' | 'REGISTERED' | 'ERROR' | 'ACK' | 'HEALTH_CHECK';
    id?: string;
    host?: string;
    behaviors?: BehaviorConfig[];
    message?: string;
    at?: number;
    health?: ProxyHealth;
}

export class ProxyRegistry {
    private proxies = new Map<string, RegisteredProxy>();
    private db: sqlite3.Database | null = null;
    private persistenceEnabled: boolean = false;

    constructor(dbPath?: string) {
        if (dbPath) {
            this.initializePersistence(dbPath);
        }
    }

    private async initializePersistence(dbPath: string): Promise<void> {
        try {
            this.db = new sqlite3.Database(dbPath);
            
            // Create proxies table
            await new Promise<void>((resolve, reject) => {
                this.db!.serialize(() => {
                    this.db!.run(`
                        CREATE TABLE IF NOT EXISTS proxies (
                            id TEXT PRIMARY KEY,
                            host TEXT NOT NULL,
                            behaviors TEXT NOT NULL,
                            last_seen INTEGER NOT NULL,
                            last_ack INTEGER NOT NULL,
                            health TEXT
                        )
                    `, (err) => {
                        if (err) reject(err);
                        else resolve();
                    });
                });
            });

            // Load existing proxies from database
            await this.loadPersistedProxies();
            this.persistenceEnabled = true;
            
            lbLogger.info('Proxy registry persistence initialized', { dbPath });
        } catch (error: any) {
            lbLogger.error('Failed to initialize proxy registry persistence', { 
                dbPath, 
                error: error.message 
            });
        }
    }

    private async loadPersistedProxies(): Promise<void> {
        return new Promise((resolve, reject) => {
            this.db!.all('SELECT * FROM proxies', (err, rows: any[]) => {
                if (err) {
                    reject(err);
                    return;
                }

                for (const row of rows) {
                    try {
                        const proxy: RegisteredProxy = {
                            id: row.id,
                            host: row.host,
                            behaviors: JSON.parse(row.behaviors),
                            lastSeen: row.last_seen,
                            lastAck: row.last_ack,
                            health: row.health ? JSON.parse(row.health) : undefined
                        };
                        this.proxies.set(proxy.id, proxy);
                    } catch (parseError) {
                        lbLogger.warn('Failed to parse persisted proxy data', { 
                            proxyId: row.id, 
                            error: parseError 
                        });
                    }
                }

                lbLogger.info('Loaded persisted proxies', { count: rows.length });
                resolve();
            });
        });
    }

    private async persistProxy(proxy: RegisteredProxy): Promise<void> {
        if (!this.persistenceEnabled || !this.db) return;

        return new Promise((resolve, reject) => {
            this.db!.run(
                'INSERT OR REPLACE INTO proxies (id, host, behaviors, last_seen, last_ack, health) VALUES (?, ?, ?, ?, ?, ?)',
                [
                    proxy.id,
                    proxy.host,
                    JSON.stringify(proxy.behaviors),
                    proxy.lastSeen,
                    proxy.lastAck,
                    proxy.health ? JSON.stringify(proxy.health) : null
                ],
                (err) => {
                    if (err) {
                        lbLogger.error('Failed to persist proxy', { proxyId: proxy.id, error: err.message });
                        reject(err);
                    } else {
                        resolve();
                    }
                }
            );
        });
    }

    private async removePersistedProxy(id: string): Promise<void> {
        if (!this.persistenceEnabled || !this.db) return;

        return new Promise((resolve, reject) => {
            this.db!.run('DELETE FROM proxies WHERE id = ?', [id], (err) => {
                if (err) {
                    lbLogger.error('Failed to remove persisted proxy', { proxyId: id, error: err.message });
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    }
    
    register(proxy: Omit<RegisteredProxy, 'lastSeen' | 'lastAck'>): RegisteredProxy {
        const now = Date.now();
        const registered: RegisteredProxy = {
            ...proxy,
            lastSeen: now,
            lastAck: now
        };
        
        this.proxies.set(proxy.id, registered);
        
        // Persist to database
        this.persistProxy(registered).catch(error => {
            lbLogger.warn('Failed to persist proxy registration', { 
                proxyId: proxy.id, 
                error: error.message 
            });
        });
        
        lbLogger.info(`Registered proxy ${proxy.id} with ${proxy.behaviors.length} behaviors`, {
            proxyId: proxy.id,
            host: proxy.host,
            behaviorCount: proxy.behaviors.length
        });
        
        return registered;
    }
    
    unregister(id: string): boolean {
        const existed = this.proxies.has(id);
        this.proxies.delete(id);
        
        if (existed) {
            // Remove from database
            this.removePersistedProxy(id).catch(error => {
                lbLogger.warn('Failed to remove persisted proxy', { 
                    proxyId: id, 
                    error: error.message 
                });
            });
            
            lbLogger.info(`Unregistered proxy ${id}`, { proxyId: id });
        }
        return existed;
    }
    
    touch(id: string): void {
        const proxy = this.proxies.get(id);
        if (proxy) {
            proxy.lastSeen = Date.now();
            
            // Persist updated timestamp
            this.persistProxy(proxy).catch(error => {
                lbLogger.debug('Failed to persist proxy touch', { 
                    proxyId: id, 
                    error: error.message 
                });
            });
        }
    }
    
    updateAck(id: string): void {
        const proxy = this.proxies.get(id);
        if (proxy) {
            proxy.lastAck = Date.now();
        }
    }

    updateHealth(id: string, health: Partial<ProxyHealth>): void {
        const proxy = this.proxies.get(id);
        if (proxy) {
            proxy.health = {
                ...proxy.health,
                ...health,
                lastHealthCheck: Date.now()
            } as ProxyHealth;
            
            // Persist updated health
            this.persistProxy(proxy).catch(error => {
                lbLogger.debug('Failed to persist proxy health', { 
                    proxyId: id, 
                    error: error.message 
                });
            });
        }
    }

    recordRequest(id: string, success: boolean, latency?: number): void {
        const proxy = this.proxies.get(id);
        if (proxy) {
            const health = proxy.health || {
                latency: 0,
                successRate: 1,
                lastHealthCheck: Date.now(),
                errorCount: 0,
                totalRequests: 0
            };

            health.totalRequests++;
            if (!success) {
                health.errorCount++;
            }
            if (latency !== undefined) {
                // Exponential moving average for latency
                health.latency = health.latency * 0.9 + latency * 0.1;
            }
            health.successRate = (health.totalRequests - health.errorCount) / health.totalRequests;
            
            proxy.health = health;
        }
    }
    
    listByCategory(category: string): RegisteredProxy[] {
        return Array.from(this.proxies.values())
            .filter(proxy => proxy.behaviors.some(b => b.category === category))
            .sort((a, b) => this.calculateProxyScore(b) - this.calculateProxyScore(a)); // Best score first
    }

    getBestProxyForCategory(category: string): RegisteredProxy | undefined {
        const candidates = this.listByCategory(category);
        return candidates.length > 0 ? candidates[0] : undefined;
    }

    // Calculate proxy score based on latency, success rate, and response time
    private calculateProxyScore(proxy: RegisteredProxy): number {
        const now = Date.now();
        const health = proxy.health;
        
        // Base score factors
        let score = 100;
        
        // Penalty for high latency (normalized to 0-50 penalty points)
        if (health?.latency) {
            score -= Math.min(50, health.latency / 10); // 10ms = 1 point penalty
        }
        
        // Penalty for low success rate (0-40 penalty points)
        if (health?.successRate !== undefined) {
            score -= (1 - health.successRate) * 40; // 10% error rate = 4 points
        }
        
        // Penalty for slow acknowledgment (0-20 penalty points)
        const ackDelay = now - proxy.lastAck;
        score -= Math.min(20, ackDelay / 1000); // 1 second = 1 point penalty
        
        // Penalty for being stale (0-30 penalty points)
        const staleness = now - proxy.lastSeen;
        score -= Math.min(30, staleness / 10000); // 10 seconds = 1 point penalty
        
        return Math.max(0, score);
    }
    
    getAllProxies(): RegisteredProxy[] {
        return Array.from(this.proxies.values());
    }
    
    gcStale(timeoutMs: number): number {
        const now = Date.now();
        let removed = 0;
        
        for (const [id, proxy] of this.proxies) {
            if (now - proxy.lastSeen > timeoutMs) {
                this.proxies.delete(id);
                removed++;
                console.log(`Removed stale proxy ${id} (last seen: ${new Date(proxy.lastSeen)})`);
            }
        }
        
        return removed;
    }
    
    getProxy(id: string): RegisteredProxy | undefined {
        return this.proxies.get(id);
    }
}