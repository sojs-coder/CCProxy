import { Database } from 'bun:sqlite';
import fs from 'fs-extra';
import path from 'path';
import crypto from 'crypto';

export class CacheManager {
    private db!: Database;
    private cacheDir: string = path.join(process.cwd(), 'files');
    private dbPath: string = path.join(process.cwd(), 'db.sqlite');
    private oneWeekMs: number = 7 * 24 * 60 * 60 * 1000; // 1 week in milliseconds

    constructor() {
        this.initializeDatabase();
        this.ensureCacheDirectory();
    }

    private initializeDatabase(): void {
        this.db = new Database(this.dbPath);

        // Create the cache table if it doesn't exist
        this.db.run(`
            CREATE TABLE IF NOT EXISTS cache (
                path TEXT PRIMARY KEY,
                last_updated INTEGER NOT NULL,
                status_code INTEGER DEFAULT 200
            )
        `);
        
        // Add status_code column if it doesn't exist (for existing databases)
        try {
            this.db.run('ALTER TABLE cache ADD COLUMN status_code INTEGER DEFAULT 200');
        } catch (error) {
            // Column already exists, ignore error
        }
    }

    private ensureCacheDirectory(): void {
        fs.ensureDirSync(this.cacheDir);
    }

    private generateCacheKey(requestPath: string): string {
        // Use the full path with query parameters as cache key
        return requestPath;
    }

    private generateFileName(requestPath: string): string {
        // Remove leading slash and ensure safe path
        let safePath = requestPath.startsWith('/') ? requestPath.substring(1) : requestPath;

        // Remove query parameters and hash fragments for file path
        const queryIndex = safePath.indexOf('?');
        if (queryIndex !== -1) {
            const baseUrl = safePath.substring(0, queryIndex);
            const query = safePath.substring(queryIndex + 1);

            // Create a hash of the query parameters for unique file names
            const queryHash = crypto.createHash('md5').update(query).digest('hex').substring(0, 8);
            safePath = baseUrl + '_' + queryHash;
        }

        const hashIndex = safePath.indexOf('#');
        if (hashIndex !== -1) {
            safePath = safePath.substring(0, hashIndex);
        }

        // Handle root path
        if (safePath === '' || safePath === '/') {
            safePath = 'index.html';
        }

        // Ensure we have a file extension, default to .html
        if (!path.extname(safePath)) {
            safePath += '.html';
        }

        // Replace any remaining invalid characters for file paths
        safePath = safePath.replace(/[<>:"|*?]/g, '_');

        return safePath;
    }

    public getLocalFilePath(requestPath: string): string {
        const fileName = this.generateFileName(requestPath);
        return path.join(this.cacheDir, fileName);
    }

    public async fileExists(filePath: string): Promise<boolean> {
        try {
            await fs.access(filePath);
            return true;
        } catch {
            return false;
        }
    }

    public async getCacheAge(requestPath: string): Promise<number | null> {
        try {
            const row = this.db.query('SELECT last_updated FROM cache WHERE path = ?').get(requestPath);
            return row ? (row as any).last_updated : null;
        } catch (error) {
            console.error('Error getting cache age:', error);
            return null;
        }
    }

    public async isFileFresh(requestPath: string): Promise<boolean> {
        const lastUpdated = await this.getCacheAge(requestPath);
        if (!lastUpdated) return false;

        const now = Date.now();
        return (now - lastUpdated) < this.oneWeekMs;
    }

    public async updateCacheRecord(requestPath: string, statusCode: number = 200): Promise<void> {
        try {
            const now = Date.now();
            this.db.run('INSERT OR REPLACE INTO cache (path, last_updated, status_code) VALUES (?, ?, ?)', [requestPath, now, statusCode]);
        } catch (error) {
            console.error('Error updating cache record:', error);
        }
    }

    public async getStatusCode(requestPath: string): Promise<number | null> {
        try {
            const result = this.db.prepare('SELECT status_code FROM cache WHERE path = ?').get(requestPath) as { status_code: number } | undefined;
            return result?.status_code || null;
        } catch (error) {
            console.error('Error getting status code:', error);
            return null;
        }
    }

    public async ensureDirectoryExists(filePath: string): Promise<void> {
        const dir = path.dirname(filePath);
        await fs.ensureDir(dir);
    }

    public async storeFile(filePath: string, buffer: Buffer): Promise<void> {
        await this.ensureDirectoryExists(filePath);
        await fs.writeFile(filePath, buffer);
    }

    public async updateMetadata(cacheKey: string, timestamp: number, ttlSeconds: number): Promise<void> {
        try {
            this.db.run('INSERT OR REPLACE INTO cache (path, last_updated) VALUES (?, ?)', [cacheKey, timestamp]);
        } catch (error) {
            console.error('Error updating cache metadata:', error);
        }
    }

    public close(): void {
        this.db.close();
    }
}