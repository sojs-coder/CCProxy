export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface LogContext {
    component?: string;
    requestId?: string;
    proxyId?: string;
    origin?: string;
    path?: string;
    duration?: number;
    [key: string]: any;
}

export class Logger {
    private static instance: Logger;
    private level: LogLevel = 'info';
    private component: string = 'ccproxy';

    private static readonly LEVELS = {
        error: 0,
        warn: 1,
        info: 2,
        debug: 3
    };

    constructor(component: string = 'ccproxy', level: LogLevel = 'info') {
        this.component = component;
        this.level = level;
    }

    static getInstance(component?: string, level?: LogLevel): Logger {
        if (!Logger.instance) {
            Logger.instance = new Logger(component, level);
        }
        return Logger.instance;
    }

    static setGlobalLevel(level: LogLevel): void {
        if (Logger.instance) {
            Logger.instance.level = level;
        }
    }

    private shouldLog(level: LogLevel): boolean {
        return Logger.LEVELS[level] <= Logger.LEVELS[this.level];
    }

    private formatMessage(level: LogLevel, message: string, context?: LogContext): string {
        const timestamp = new Date().toISOString();
        const component = context?.component || this.component;

        let logLine = `[${timestamp}] ${level.toUpperCase()} [${component}] ${message}`;

        if (context) {
            const contextStr = Object.entries(context)
                .filter(([key]) => key !== 'component')
                .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
                .join(' ');

            if (contextStr) {
                logLine += ` {${contextStr}}`;
            }
        }

        return logLine;
    }

    error(message: string, context?: LogContext): void {
        if (this.shouldLog('error')) {
            console.error(this.formatMessage('error', message, context));
        }
    }

    warn(message: string, context?: LogContext): void {
        if (this.shouldLog('warn')) {
            console.warn(this.formatMessage('warn', message, context));
        }
    }

    info(message: string, context?: LogContext): void {
        if (this.shouldLog('info')) {
            console.info(this.formatMessage('info', message, context));
        }
    }

    debug(message: string, context?: LogContext): void {
        if (this.shouldLog('debug')) {
            console.debug(this.formatMessage('debug', message, context));
        }
    }

    // Convenience methods for common logging patterns
    request(method: string, url: string, context?: LogContext): void {
        this.info(`${method} ${url}`, { ...context, type: 'request' });
    }

    response(status: number, duration: number, context?: LogContext): void {
        this.info(`Response ${status}`, { ...context, status, duration, type: 'response' });
    }

    cache(action: 'hit' | 'miss' | 'store', key: string, context?: LogContext): void {
        this.debug(`Cache ${action}: ${key}`, { ...context, cacheKey: key, type: 'cache' });
    }

    proxy(action: string, target: string, context?: LogContext): void {
        this.debug(`Proxy ${action}: ${target}`, { ...context, target, type: 'proxy' });
    }

    lb(action: string, context?: LogContext): void {
        this.info(`LB ${action}`, { ...context, type: 'loadbalancer' });
    }
}

// Global logger instances
export const logger = Logger.getInstance();
export const proxyLogger = new Logger('proxy');
export const lbLogger = new Logger('lb');
export const cacheLogger = new Logger('cache');
export const fetcherLogger = new Logger('fetcher');