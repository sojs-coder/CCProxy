import { ProxyFetcher } from './proxy-fetcher';
import { CacheManager } from './cache';
import { BehaviorConfig } from './behavior';

export class FetcherPool {
    private fetchers = new Map<string, ProxyFetcher>();

    constructor(private cacheManager: CacheManager) { }

    get(origin: string): ProxyFetcher {
        if (!this.fetchers.has(origin)) {
            this.fetchers.set(origin, new ProxyFetcher(origin, this.cacheManager));
        }
        return this.fetchers.get(origin)!;
    }

    // Fetch from origin and return response-like object
    async fetch(requestPath: string, origin: string): Promise<{ ok: boolean; status: number; statusText: string; buffer(): Promise<Buffer> }> {
        const fetcher = this.get(origin);

        try {
            // Use the existing fetchAndCache method and simulate a response
            const localFilePath = await fetcher.fetchAndCache(requestPath);
            const buffer = await require('fs-extra').readFile(localFilePath);

            return {
                ok: true,
                status: 200,
                statusText: 'OK',
                buffer: async () => buffer
            };
        } catch (error: any) {
            return {
                ok: false,
                status: 500,
                statusText: error.message || 'Internal Server Error',
                buffer: async () => Buffer.alloc(0)
            };
        }
    }

    clear(): void {
        this.fetchers.clear();
    }
}