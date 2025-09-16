import https from 'https';
import http from 'http';
import fs from 'fs-extra';
import { URL } from 'url';
import { CacheManager } from './cache';

export class ProxyFetcher {
    private targetHost: string;
    private cacheManager: CacheManager;

    constructor(targetHost: string, cacheManager: CacheManager) {
        this.targetHost = targetHost;
        this.cacheManager = cacheManager;
    }

    public async fetchAndCache(requestPath: string): Promise<string> {
        const localFilePath = this.cacheManager.getLocalFilePath(requestPath);

        try {
            // Ensure the directory exists
            await this.cacheManager.ensureDirectoryExists(localFilePath);

            // Fetch the file from remote server
            await this.downloadFile(requestPath, localFilePath);

            // Update cache record
            await this.cacheManager.updateCacheRecord(requestPath);

            console.log(`Cached file: ${requestPath}`);
            return localFilePath;
        } catch (error) {
            console.error(`Failed to fetch and cache ${requestPath}:`, error);
            throw error;
        }
    }

    private async downloadFile(requestPath: string, localFilePath: string): Promise<void> {
        return new Promise((resolve, reject) => {
            const targetUrl = new URL(requestPath, this.targetHost);
            const protocol = targetUrl.protocol === 'https:' ? https : http;

            const request = protocol.get(targetUrl, (response) => {
                if (response.statusCode !== 200) {
                    // For 404s, create an empty file to avoid repeated requests
                    if (response.statusCode === 404) {
                        const errorContent = `404 - Not Found: ${requestPath}`;
                        fs.writeFile(localFilePath, errorContent, 'utf8')
                            .then(() => resolve())
                            .catch(reject);
                        return;
                    }
                    reject(new Error(`HTTP ${response.statusCode}: ${response.statusMessage}`));
                    return;
                }

                const writeStream = fs.createWriteStream(localFilePath);
                response.pipe(writeStream);

                writeStream.on('finish', () => {
                    writeStream.close();
                    resolve();
                });

                writeStream.on('error', (err) => {
                    fs.unlink(localFilePath, () => { }); // Clean up partial file
                    reject(err);
                });
            });

            request.on('error', (err) => {
                reject(err);
            });

            // Set timeout for the request
            request.setTimeout(30000, () => {
                request.destroy();
                reject(new Error('Request timeout'));
            });
        });
    }
}