import http from 'http';
import fs from 'fs-extra';
import path from 'path';
import { CacheManager } from './cache';
import { FileServer } from './file-server';
import { BehaviorConfig, BehaviorMatcher } from './behavior';
import { FetcherPool } from './fetcher-pool';
import { BehaviorExecutor } from './behavior-executor';
import { LBClient } from './lb-client';
import { ConfigManager } from './config';
import { Logger, proxyLogger } from './logger';

async function main() {
    // Parse CLI arguments
    const { configPath, help } = ConfigManager.parseCliArgs();

    if (help) {
        ConfigManager.printHelp();
        process.exit(0);
    }

    try {
        // Load configuration
        const config = await ConfigManager.loadProxyConfig(configPath);

        // Set up logging
        Logger.setGlobalLevel(config.logLevel);

        proxyLogger.info('Starting proxy server', {
            port: config.port,
            proxyId: config.proxyId,
            lbUrl: config.lbUrl
        });

        // Load behaviors
        const behaviors = await ConfigManager.loadBehaviors(config.behaviorConfigPath);
        proxyLogger.info(`Loaded ${behaviors.length} behaviors`, {
            behaviors: behaviors.map(b => `${b.name} (${b.pathPattern})`)
        });

        // Initialize components
        const cacheManager = new CacheManager();
        const fetcherPool = new FetcherPool(cacheManager);
        const behaviorExecutor = new BehaviorExecutor(cacheManager, fetcherPool);

        // Create server with behavior-based routing
        const server = http.createServer(async function (req, res) {
            if (!req.url) {
                FileServer.sendError(res, 400, 'Bad Request: Missing URL');
                return;
            }

            const requestId = `req-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
            proxyLogger.request(req.method || 'GET', req.url, { requestId });

            try {
                const urlPath = BehaviorMatcher.extractBasePath(req.url);

                // Find matching behavior
                const behavior = BehaviorMatcher.matchBehavior(urlPath, behaviors);

                if (!behavior) {
                    proxyLogger.warn(`No behavior matched for ${urlPath}`, { requestId, urlPath });
                    FileServer.sendError(res, 404, 'No matching behavior found');
                    return;
                }

                proxyLogger.debug(`Matched behavior: ${behavior.name} for ${urlPath}`, {
                    requestId,
                    behavior: behavior.name,
                    urlPath
                });

                // Execute the behavior
                const start = Date.now();
                await behaviorExecutor.handleRequest(req, res, behavior);
                const duration = Date.now() - start;

                proxyLogger.response(res.statusCode || 200, duration, {
                    requestId,
                    behavior: behavior.name
                });

            } catch (error: any) {
                proxyLogger.error('Error handling request', {
                    requestId,
                    error: error.message,
                    stack: error.stack
                });
                FileServer.sendError(res, 500, 'Internal Server Error');
            }
        });

        // Initialize LB client
        // Get public IP address dynamically
        const getPublicIp = async (): Promise<string> => {
            try {
                const res = await fetch('https://api.ipify.org?format=json');
                const data = await res.json() as { ip: string };
                return data.ip;
            } catch (e) {
                proxyLogger.warn('Failed to fetch public IP, defaulting to localhost', { error: (e as Error).message });
                return '127.0.0.1';
            }
        };

        const publicIp = await getPublicIp();
        const lbClient = new LBClient(
            config.lbUrl,
            config.proxyId!,
            `http://${publicIp}:${config.port}`,
            behaviors
        );

        // Start server
        server.listen(config.port, () => {
            proxyLogger.info(`Proxy server listening on port ${config.port}`);
        });

        // Connect to load balancer
        proxyLogger.info('Connecting to load balancer...');
        await lbClient.connect();
        proxyLogger.info('Connected to load balancer successfully');

        // Graceful shutdown
        const shutdown = async () => {
            proxyLogger.info('Shutting down gracefully...');

            try {
                // Disconnect from LB first
                await lbClient.disconnect();
                proxyLogger.info('Disconnected from load balancer');

                // Close cache and server
                cacheManager.close();
                server.close(() => {
                    proxyLogger.info('Server closed');
                    process.exit(0);
                });
            } catch (error: any) {
                proxyLogger.error('Error during shutdown', { error: error.message });
                process.exit(1);
            }
        };

        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        process.on('uncaughtException', (error) => {
            proxyLogger.error('Uncaught exception', { error: error.message, stack: error.stack });
            process.exit(1);
        });

    } catch (error: any) {
        proxyLogger.error('Failed to start server', {
            error: error.message,
            stack: error.stack
        });
        process.exit(1);
    }
}

// Start the application
main();