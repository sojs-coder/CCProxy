import { IncomingMessage } from 'http';
import { URL } from 'url';
import { logger } from './logger';

export interface SecurityConfig {
    allowedOrigins?: string[];
    allowedHosts?: string[];
    maxRequestSize?: number;
    rateLimiting?: {
        windowMs: number;
        maxRequests: number;
    };
    blockedPaths?: string[];
    blockedHeaders?: string[];
    requireHttps?: boolean;
    validateReferer?: boolean;
}

export interface SecurityResult {
    allowed: boolean;
    reason?: string;
    action?: 'block' | 'sanitize' | 'warn';
}

export class SecurityManager {
    private requestCounts = new Map<string, { count: number; resetTime: number }>();

    constructor(private config: SecurityConfig) {
        // Clean up rate limiting data periodically
        if (config.rateLimiting) {
            setInterval(() => this.cleanupRateLimiting(), 60000); // Every minute
        }
    }

    // Main security validation entry point
    validateRequest(req: IncomingMessage): SecurityResult {
        // Check request size
        const sizeCheck = this.validateRequestSize(req);
        if (!sizeCheck.allowed) return sizeCheck;

        // Check rate limiting
        const rateLimitCheck = this.validateRateLimit(req);
        if (!rateLimitCheck.allowed) return rateLimitCheck;

        // Check blocked paths
        const pathCheck = this.validatePath(req);
        if (!pathCheck.allowed) return pathCheck;

        // Check blocked headers
        const headerCheck = this.validateHeaders(req);
        if (!headerCheck.allowed) return headerCheck;

        // Check HTTPS requirement
        const httpsCheck = this.validateHttps(req);
        if (!httpsCheck.allowed) return httpsCheck;

        // Check referer if required
        const refererCheck = this.validateReferer(req);
        if (!refererCheck.allowed) return refererCheck;

        return { allowed: true };
    }

    // Validate origin against whitelist
    validateOrigin(origin: string): SecurityResult {
        if (!this.config.allowedOrigins || this.config.allowedOrigins.length === 0) {
            return { allowed: true }; // No restrictions
        }

        // Check for wildcard
        if (this.config.allowedOrigins.includes('*')) {
            return { allowed: true };
        }

        // Check exact matches and patterns
        for (const allowedOrigin of this.config.allowedOrigins) {
            if (this.matchesPattern(origin, allowedOrigin)) {
                return { allowed: true };
            }
        }

        logger.warn('Origin not whitelisted', { origin, allowedOrigins: this.config.allowedOrigins });
        return {
            allowed: false,
            reason: `Origin '${origin}' not in whitelist`,
            action: 'block'
        };
    }

    // Validate host against whitelist
    validateHost(host: string): SecurityResult {
        if (!this.config.allowedHosts || this.config.allowedHosts.length === 0) {
            return { allowed: true }; // No restrictions
        }

        for (const allowedHost of this.config.allowedHosts) {
            if (this.matchesPattern(host, allowedHost)) {
                return { allowed: true };
            }
        }

        logger.warn('Host not whitelisted', { host, allowedHosts: this.config.allowedHosts });
        return {
            allowed: false,
            reason: `Host '${host}' not in whitelist`,
            action: 'block'
        };
    }

    // Sanitize request path to prevent path traversal
    sanitizePath(path: string): { path: string; warnings: string[] } {
        const warnings: string[] = [];
        let sanitized = path;

        // Remove null bytes
        if (sanitized.includes('\0')) {
            sanitized = sanitized.replace(/\0/g, '');
            warnings.push('Removed null bytes from path');
        }

        // Prevent path traversal
        const traversalPatterns = ['../', '..\\', '%2e%2e/', '%2e%2e\\'];
        for (const pattern of traversalPatterns) {
            if (sanitized.toLowerCase().includes(pattern)) {
                sanitized = sanitized.replace(new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
                warnings.push('Removed path traversal sequences');
            }
        }

        // Ensure path starts with /
        if (!sanitized.startsWith('/')) {
            sanitized = '/' + sanitized;
            warnings.push('Added leading slash to path');
        }

        // Remove double slashes
        sanitized = sanitized.replace(/\/+/g, '/');

        // Log warnings if any
        if (warnings.length > 0) {
            logger.warn('Path sanitized', { originalPath: path, sanitizedPath: sanitized, warnings });
        }

        return { path: sanitized, warnings };
    }

    // Sanitize headers by removing blocked ones
    sanitizeHeaders(headers: { [key: string]: string | string[] | undefined }): {
        headers: { [key: string]: string | string[] | undefined };
        warnings: string[]
    } {
        const warnings: string[] = [];
        const sanitized = { ...headers };

        if (this.config.blockedHeaders) {
            for (const blockedHeader of this.config.blockedHeaders) {
                const headerKey = Object.keys(sanitized).find(key =>
                    key.toLowerCase() === blockedHeader.toLowerCase()
                );

                if (headerKey) {
                    delete sanitized[headerKey];
                    warnings.push(`Removed blocked header: ${headerKey}`);
                }
            }
        }

        if (warnings.length > 0) {
            logger.warn('Headers sanitized', { warnings });
        }

        return { headers: sanitized, warnings };
    }

    private validateRequestSize(req: IncomingMessage): SecurityResult {
        if (!this.config.maxRequestSize) return { allowed: true };

        const contentLength = parseInt(req.headers['content-length'] || '0');
        if (contentLength > this.config.maxRequestSize) {
            logger.warn('Request size exceeded limit', {
                contentLength,
                maxSize: this.config.maxRequestSize,
                url: req.url
            });
            return {
                allowed: false,
                reason: `Request size ${contentLength} exceeds limit ${this.config.maxRequestSize}`,
                action: 'block'
            };
        }

        return { allowed: true };
    }

    private validateRateLimit(req: IncomingMessage): SecurityResult {
        if (!this.config.rateLimiting) return { allowed: true };

        const clientId = this.getClientId(req);
        const now = Date.now();
        const window = this.config.rateLimiting.windowMs;
        const maxRequests = this.config.rateLimiting.maxRequests;

        let clientData = this.requestCounts.get(clientId);
        if (!clientData || now > clientData.resetTime) {
            clientData = { count: 1, resetTime: now + window };
            this.requestCounts.set(clientId, clientData);
            return { allowed: true };
        }

        clientData.count++;
        if (clientData.count > maxRequests) {
            logger.warn('Rate limit exceeded', {
                clientId,
                count: clientData.count,
                maxRequests,
                url: req.url
            });
            return {
                allowed: false,
                reason: `Rate limit exceeded: ${clientData.count}/${maxRequests}`,
                action: 'block'
            };
        }

        return { allowed: true };
    }

    private validatePath(req: IncomingMessage): SecurityResult {
        if (!this.config.blockedPaths || !req.url) return { allowed: true };

        const path = new URL(req.url, 'http://localhost').pathname;

        for (const blockedPath of this.config.blockedPaths) {
            if (this.matchesPattern(path, blockedPath)) {
                logger.warn('Blocked path accessed', { path, blockedPattern: blockedPath });
                return {
                    allowed: false,
                    reason: `Path '${path}' matches blocked pattern '${blockedPath}'`,
                    action: 'block'
                };
            }
        }

        return { allowed: true };
    }

    private validateHeaders(req: IncomingMessage): SecurityResult {
        if (!this.config.blockedHeaders) return { allowed: true };

        for (const blockedHeader of this.config.blockedHeaders) {
            const headerValue = req.headers[blockedHeader.toLowerCase()];
            if (headerValue) {
                logger.warn('Blocked header present', { header: blockedHeader, value: headerValue });
                return {
                    allowed: false,
                    reason: `Blocked header '${blockedHeader}' present`,
                    action: 'sanitize'  // Allow but remove the header
                };
            }
        }

        return { allowed: true };
    }

    private validateHttps(req: IncomingMessage): SecurityResult {
        if (!this.config.requireHttps) return { allowed: true };

        const isHttps = req.headers['x-forwarded-proto'] === 'https' ||
            (req.connection as any)?.encrypted ||
            req.headers['x-forwarded-ssl'] === 'on';

        if (!isHttps) {
            logger.warn('HTTPS required but request not secure', {
                url: req.url,
                headers: req.headers
            });
            return {
                allowed: false,
                reason: 'HTTPS required',
                action: 'block'
            };
        }

        return { allowed: true };
    }

    private validateReferer(req: IncomingMessage): SecurityResult {
        if (!this.config.validateReferer) return { allowed: true };

        const referer = req.headers.referer || req.headers.referrer;
        if (!referer) {
            logger.warn('Referer validation enabled but no referer present', { url: req.url });
            return {
                allowed: false,
                reason: 'Referer header required',
                action: 'block'
            };
        }

        // Additional referer validation could be added here
        return { allowed: true };
    }

    private matchesPattern(value: string, pattern: string): boolean {
        // Support wildcards
        if (pattern.includes('*')) {
            const regexPattern = pattern.replace(/\*/g, '.*');
            return new RegExp(`^${regexPattern}$`, 'i').test(value);
        }

        return value.toLowerCase() === pattern.toLowerCase();
    }

    private getClientId(req: IncomingMessage): string {
        // Use X-Forwarded-For if available, otherwise use remote address
        const forwarded = req.headers['x-forwarded-for'];
        if (forwarded && typeof forwarded === 'string') {
            return forwarded.split(',')[0].trim();
        }
        return req.socket.remoteAddress || 'unknown';
    }

    private cleanupRateLimiting(): void {
        const now = Date.now();
        for (const [clientId, data] of this.requestCounts.entries()) {
            if (now > data.resetTime) {
                this.requestCounts.delete(clientId);
            }
        }
    }
}