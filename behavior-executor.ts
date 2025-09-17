import { IncomingMessage, ServerResponse } from 'http';
import { CacheManager } from './cache';
import { FetcherPool } from './fetcher-pool';
import { FileServer } from './file-server';
import { BehaviorConfig, BehaviorMatcher } from './behavior';
import { cacheLogger, fetcherLogger } from './logger';

export class BehaviorExecutor {
    constructor(
        private cacheManager: CacheManager,
        private fetcherPool: FetcherPool
    ) {}

    async handleRequest(req: IncomingMessage, res: ServerResponse, behavior: BehaviorConfig): Promise<void> {
        const requestPath = req.url!;
        
        try {
            if (behavior.strategy === 'cache-first') {
                await this.handleCacheFirst(requestPath, res, behavior);
            } else {
                await this.handleNetworkFirst(requestPath, res, behavior);
            }
        } catch (error) {
            console.error(`Error executing behavior ${behavior.name}:`, error);
            FileServer.sendError(res, 500, 'Internal Server Error');
        }
    }

    private async handleCacheFirst(requestPath: string, res: ServerResponse, behavior: BehaviorConfig): Promise<void> {
        // Use modified cache key based on behavior settings
        const cacheKey = this.generateCacheKey(requestPath, behavior);
        const localFilePath = this.cacheManager.getLocalFilePath(cacheKey);
        
        // Check if file exists locally
        const fileExists = await this.cacheManager.fileExists(localFilePath);
        
        if (fileExists) {
            // File exists, check if it's fresh
            const isFresh = await this.cacheManager.isFileFresh(cacheKey);
            
            if (isFresh) {
                // Serve from cache
                cacheLogger.cache('hit', cacheKey, { 
                  path: requestPath, 
                  behavior: behavior.name 
                });
                await this.serveWithHeaders(localFilePath, res, behavior, cacheKey);
                return;
            } else {
                // File is stale, refresh cache
                cacheLogger.cache('miss', cacheKey, { 
                  path: requestPath, 
                  behavior: behavior.name, 
                  reason: 'stale' 
                });
            }
        } else {
            // File doesn't exist, fetch and cache
            console.log(`Cache MISS: fetching ${requestPath} (${behavior.name})`);
        }
        
        // Fetch from origin and cache
        const fetcher = this.fetcherPool.get(behavior.origin);
        const newFilePath = await fetcher.fetchAndCache(cacheKey);
        await this.serveWithHeaders(newFilePath, res, behavior, cacheKey);
    }

    private async handleNetworkFirst(requestPath: string, res: ServerResponse, behavior: BehaviorConfig): Promise<void> {
        const cacheKey = this.generateCacheKey(requestPath, behavior);
        const localFilePath = this.cacheManager.getLocalFilePath(cacheKey);
        
        try {
            // Always try network first
            fetcherLogger.debug(`Network FIRST: fetching ${requestPath}`, { 
              behavior: behavior.name, 
              origin: behavior.origin 
            });
            
            const fetcher = this.fetcherPool.get(behavior.origin);
            const newFilePath = await fetcher.fetchAndCache(cacheKey);
            
            cacheLogger.cache('store', cacheKey, { 
              path: requestPath, 
              behavior: behavior.name,
              strategy: 'network-first' 
            });
            
            await this.serveWithHeaders(newFilePath, res, behavior, cacheKey);
            
        } catch (error: any) {
            // Network failed, try to serve stale cache
            fetcherLogger.warn(`Network request failed for ${requestPath}`, {
              behavior: behavior.name,
              origin: behavior.origin,
              error: error.message
            });
            
            const fileExists = await this.cacheManager.fileExists(localFilePath);
            if (fileExists) {
                cacheLogger.cache('hit', cacheKey, { 
                  path: requestPath, 
                  behavior: behavior.name,
                  strategy: 'network-first',
                  fallback: 'stale'
                });
                
                // Check if cached content is within acceptable staleness
                const cacheAge = await this.getCacheAgeSeconds(cacheKey);
                const maxStaleSeconds = (behavior.ttlMs || 3600000) / 1000 * 2; // Allow 2x TTL for stale
                
                if (cacheAge !== null && cacheAge <= maxStaleSeconds) {
                    // Serve stale content with appropriate headers
                    const staleHeaders = {
                        ...behavior.setHeaders,
                        'Warning': `110 - Response is stale (age=${Math.round(cacheAge)}s)`,
                        'X-Cache-Status': 'STALE',
                        'Age': Math.round(cacheAge).toString()
                    };
                    await this.serveWithHeaders(localFilePath, res, { ...behavior, setHeaders: staleHeaders }, cacheKey);
                } else {
                    // Content too stale, reject
                    cacheLogger.warn(`Stale content too old for ${requestPath}`, {
                      behavior: behavior.name,
                      cacheAge,
                      maxStaleSeconds
                    });
                    throw new Error('Content too stale and network unavailable');
                }
            } else {
                // No cache fallback available
                cacheLogger.cache('miss', cacheKey, { 
                  path: requestPath, 
                  behavior: behavior.name,
                  strategy: 'network-first',
                  fallback: 'none'
                });
                throw error;
            }
        }
    }

    private generateCacheKey(requestPath: string, behavior: BehaviorConfig): string {
        return BehaviorMatcher.generateCacheKey(requestPath, behavior);
    }

    private async getCacheAgeSeconds(cacheKey: string): Promise<number | null> {
        try {
            const lastUpdated = await this.cacheManager.getCacheAge(cacheKey);
            if (!lastUpdated) return null;
            return (Date.now() - lastUpdated) / 1000;
        } catch (error) {
            cacheLogger.warn('Failed to get cache age', { cacheKey, error });
            return null;
        }
    }

    private async serveWithHeaders(filePath: string, res: ServerResponse, behavior: BehaviorConfig, cacheKey?: string): Promise<void> {
        // Get stored status code from cache if available
        let statusCode = 200;
        if (cacheKey) {
            const storedStatusCode = await this.cacheManager.getStatusCode(cacheKey);
            if (storedStatusCode) {
                statusCode = storedStatusCode;
            }
        }
        
        // Set custom headers if specified
        if (behavior.setHeaders) {
            Object.entries(behavior.setHeaders).forEach(([key, value]) => {
                res.setHeader(key, value);
            });
        }
        
        // Add behavior identification header
        res.setHeader('X-Behavior', behavior.name || behavior.category);
        
        await FileServer.serveFile(filePath, res, statusCode);
    }
}