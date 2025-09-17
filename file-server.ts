import fs from 'fs-extra';
import path from 'path';
import { IncomingMessage, ServerResponse } from 'http';

export class FileServer {
    public static getMimeType(filePath: string): string {
        const ext = path.extname(filePath).toLowerCase();
        const mimeTypes: { [key: string]: string } = {
            '.html': 'text/html',
            '.htm': 'text/html',
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
            '.txt': 'text/plain',
            '.xml': 'application/xml',
            '.pdf': 'application/pdf',
            '.zip': 'application/zip',
        };
        return mimeTypes[ext] || 'application/octet-stream';
    }

    public static async serveFile(filePath: string, res: ServerResponse, statusCode: number = 200): Promise<void> {
        try {
            const stats = await fs.stat(filePath);
            const mimeType = this.getMimeType(filePath);

            res.writeHead(statusCode, {
                'Content-Type': mimeType,
                'Content-Length': stats.size,
                'Cache-Control': 'public, max-age=3600', // 1 hour cache
            });

            const readStream = fs.createReadStream(filePath);
            readStream.pipe(res);

            readStream.on('error', (err) => {
                console.error('Error reading file:', err);
                if (!res.headersSent) {
                    res.writeHead(500);
                    res.end('Internal Server Error');
                }
            });
        } catch (error) {
            console.error('Error serving file:', error);
            if (!res.headersSent) {
                res.writeHead(404);
                res.end('File not found');
            }
        }
    }

    public static sendError(res: ServerResponse, statusCode: number, message: string): void {
        if (!res.headersSent) {
            res.writeHead(statusCode, { 'Content-Type': 'text/plain' });
            res.end(message);
        }
    }
}