import fs from 'fs-extra';
import path from 'path';
import { BehaviorConfig } from './behavior';

export interface ProxyConfig {
    port: number;
    proxyId?: string;
    lbUrl: string;
    behaviorConfigPath: string;
    cacheDir: string;
    dbPath: string;
    logLevel: 'error' | 'warn' | 'info' | 'debug';
    maxConcurrentRequests?: number;
    requestTimeout?: number;
}

export interface LBConfig {
    port: number;
    heartbeatInterval: number;
    staleTimeout: number;
    gcInterval: number;
    maxProxies?: number;
    requireAuth?: boolean;
    corsOrigins?: string[];
}

export class ConfigManager {
    static async loadProxyConfig(configPath?: string): Promise<ProxyConfig> {
        const defaultConfig: ProxyConfig = {
            port: parseInt(process.env.PROXY_PORT || '80'),
            proxyId: process.env.PROXY_ID || `proxy-${Date.now()}`,
            lbUrl: process.env.LB_URL || 'ws://lb.ccported.click',
            behaviorConfigPath: process.env.BEHAVIOR_CONFIG || 'behaviors.config.json',
            cacheDir: process.env.CACHE_DIR || 'files',
            dbPath: process.env.DB_PATH || 'db.sqlite',
            logLevel: (process.env.LOG_LEVEL as any) || 'info',
            maxConcurrentRequests: parseInt(process.env.MAX_CONCURRENT || '100'),
            requestTimeout: parseInt(process.env.REQUEST_TIMEOUT || '30000')
        };

        if (configPath && await fs.pathExists(configPath)) {
            try {
                const fileConfig = await fs.readJSON(configPath);
                return { ...defaultConfig, ...fileConfig };
            } catch (error) {
                console.warn(`Failed to load config from ${configPath}, using defaults:`, error);
            }
        }

        return defaultConfig;
    }

    static async loadLBConfig(configPath?: string): Promise<LBConfig> {
        const defaultConfig: LBConfig = {
            port: parseInt(process.env.LB_PORT || '9000'),
            heartbeatInterval: parseInt(process.env.LB_HEARTBEAT_INTERVAL || '60000'),
            staleTimeout: parseInt(process.env.LB_STALE_TIMEOUT || '180000'),
            gcInterval: parseInt(process.env.LB_GC_INTERVAL || '120000'),
            maxProxies: parseInt(process.env.LB_MAX_PROXIES || '100'),
            requireAuth: process.env.LB_REQUIRE_AUTH === 'true',
            corsOrigins: process.env.LB_CORS_ORIGINS?.split(',') || ['*']
        };

        if (configPath && await fs.pathExists(configPath)) {
            try {
                const fileConfig = await fs.readJSON(configPath);
                return { ...defaultConfig, ...fileConfig };
            } catch (error) {
                console.warn(`Failed to load LB config from ${configPath}, using defaults:`, error);
            }
        }

        return defaultConfig;
    }

    static async loadBehaviors(configPath: string): Promise<BehaviorConfig[]> {
        try {
            const fullPath = path.resolve(configPath);
            const behaviors = await fs.readJSON(fullPath);

            if (!Array.isArray(behaviors)) {
                throw new Error('Behaviors config must be an array');
            }

            // Validate behaviors
            behaviors.forEach((behavior, index) => {
                if (!behavior.category || !behavior.pathPattern || !behavior.origin) {
                    throw new Error(`Invalid behavior at index ${index}: missing required fields`);
                }
            });

            return behaviors;
        } catch (error) {
            console.error(`Failed to load behaviors from ${configPath}:`, error);
            throw error;
        }
    }

    static parseCliArgs(): { configPath?: string; lbConfigPath?: string; help?: boolean } {
        const args = process.argv.slice(2);
        const result: any = {};

        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            if (arg === '--config' && i + 1 < args.length) {
                result.configPath = args[++i];
            } else if (arg === '--lb-config' && i + 1 < args.length) {
                result.lbConfigPath = args[++i];
            } else if (arg === '--help' || arg === '-h') {
                result.help = true;
            }
        }

        return result;
    }

    static printHelp(): void {
        console.log(`
Usage: bun run [script] [options]

Options:
  --config <path>     Path to proxy configuration file
  --lb-config <path>  Path to load balancer configuration file
  --help, -h          Show this help message

Environment Variables:
  PROXY_PORT          Proxy server port (default: 80)
  PROXY_ID            Proxy identifier (default: proxy-<timestamp>)
  LB_URL              Load balancer WebSocket URL (default: ws://lb.ccported.click)
  LB_PORT             Load balancer port (default: 9000)
  BEHAVIOR_CONFIG     Behaviors configuration file (default: behaviors.config.json)
  CACHE_DIR           Cache directory (default: files)
  DB_PATH             SQLite database path (default: db.sqlite)
  LOG_LEVEL           Log level: error|warn|info|debug (default: info)

Examples:
  bun run index.ts --config proxy.json
  LB_PORT=9001 bun run lb/index.ts
  bun run index.ts --help
`);
    }
}