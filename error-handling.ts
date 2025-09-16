import { logger } from './logger';

export interface CircuitBreakerConfig {
    failureThreshold: number;
    recoveryTimeout: number;
    monitoringPeriod: number;
    halfOpenMaxRequests: number;
}

export enum CircuitState {
    CLOSED = 'CLOSED',
    OPEN = 'OPEN',
    HALF_OPEN = 'HALF_OPEN'
}

export interface CircuitBreakerStats {
    state: CircuitState;
    failureCount: number;
    successCount: number;
    totalRequests: number;
    lastFailureTime?: number;
    stateChangeTime: number;
}

export class CircuitBreaker {
    private state: CircuitState = CircuitState.CLOSED;
    private failureCount: number = 0;
    private successCount: number = 0;
    private totalRequests: number = 0;
    private lastFailureTime?: number;
    private stateChangeTime: number = Date.now();
    private halfOpenRequests: number = 0;

    constructor(
        private name: string,
        private config: CircuitBreakerConfig
    ) { }

    async execute<T>(operation: () => Promise<T>): Promise<T> {
        if (this.state === CircuitState.OPEN) {
            if (this.shouldAttemptReset()) {
                this.moveToHalfOpen();
            } else {
                throw new CircuitBreakerError(`Circuit breaker ${this.name} is OPEN`, this.getStats());
            }
        }

        if (this.state === CircuitState.HALF_OPEN && this.halfOpenRequests >= this.config.halfOpenMaxRequests) {
            throw new CircuitBreakerError(`Circuit breaker ${this.name} half-open limit exceeded`, this.getStats());
        }

        if (this.state === CircuitState.HALF_OPEN) {
            this.halfOpenRequests++;
        }

        this.totalRequests++;

        try {
            const result = await operation();
            this.recordSuccess();
            return result;
        } catch (error) {
            this.recordFailure();
            throw error;
        }
    }

    private recordSuccess(): void {
        this.successCount++;

        if (this.state === CircuitState.HALF_OPEN) {
            // Successful request in half-open state, move back to closed
            this.moveToClosed();
            logger.info(`Circuit breaker ${this.name} recovered`, {
                stats: this.getStats()
            });
        }
    }

    private recordFailure(): void {
        this.failureCount++;
        this.lastFailureTime = Date.now();

        if (this.state === CircuitState.CLOSED && this.failureCount >= this.config.failureThreshold) {
            this.moveToOpen();
            logger.warn(`Circuit breaker ${this.name} opened due to failures`, {
                stats: this.getStats()
            });
        } else if (this.state === CircuitState.HALF_OPEN) {
            this.moveToOpen();
            logger.warn(`Circuit breaker ${this.name} failed during half-open, reopening`, {
                stats: this.getStats()
            });
        }
    }

    private shouldAttemptReset(): boolean {
        if (!this.lastFailureTime) return true;
        return Date.now() - this.lastFailureTime >= this.config.recoveryTimeout;
    }

    private moveToClosed(): void {
        this.state = CircuitState.CLOSED;
        this.failureCount = 0;
        this.halfOpenRequests = 0;
        this.stateChangeTime = Date.now();
    }

    private moveToOpen(): void {
        this.state = CircuitState.OPEN;
        this.halfOpenRequests = 0;
        this.stateChangeTime = Date.now();
    }

    private moveToHalfOpen(): void {
        this.state = CircuitState.HALF_OPEN;
        this.halfOpenRequests = 0;
        this.stateChangeTime = Date.now();
        logger.info(`Circuit breaker ${this.name} moved to half-open state`);
    }

    getStats(): CircuitBreakerStats {
        return {
            state: this.state,
            failureCount: this.failureCount,
            successCount: this.successCount,
            totalRequests: this.totalRequests,
            lastFailureTime: this.lastFailureTime,
            stateChangeTime: this.stateChangeTime
        };
    }

    reset(): void {
        this.moveToClosed();
        this.successCount = 0;
        this.totalRequests = 0;
        this.lastFailureTime = undefined;
        logger.info(`Circuit breaker ${this.name} manually reset`);
    }
}

export class CircuitBreakerError extends Error {
    constructor(
        message: string,
        public readonly stats: CircuitBreakerStats
    ) {
        super(message);
        this.name = 'CircuitBreakerError';
    }
}

// Global circuit breaker manager
export class CircuitBreakerManager {
    private breakers = new Map<string, CircuitBreaker>();

    getOrCreate(
        name: string,
        config: CircuitBreakerConfig = {
            failureThreshold: 5,
            recoveryTimeout: 60000, // 1 minute
            monitoringPeriod: 300000, // 5 minutes
            halfOpenMaxRequests: 3
        }
    ): CircuitBreaker {
        if (!this.breakers.has(name)) {
            this.breakers.set(name, new CircuitBreaker(name, config));
        }
        return this.breakers.get(name)!;
    }

    getAllStats(): Record<string, CircuitBreakerStats> {
        const stats: Record<string, CircuitBreakerStats> = {};
        for (const [name, breaker] of this.breakers) {
            stats[name] = breaker.getStats();
        }
        return stats;
    }

    resetAll(): void {
        for (const breaker of this.breakers.values()) {
            breaker.reset();
        }
        logger.info('All circuit breakers reset');
    }
}

// Global error handler types and utilities
export interface ErrorContext {
    component: string;
    operation: string;
    requestId?: string;
    userId?: string;
    metadata?: Record<string, any>;
}

export enum ErrorSeverity {
    LOW = 'low',
    MEDIUM = 'medium',
    HIGH = 'high',
    CRITICAL = 'critical'
}

export interface ErrorInfo {
    code: string;
    message: string;
    severity: ErrorSeverity;
    context: ErrorContext;
    timestamp: number;
    stackTrace?: string;
}

export class ErrorHandler {
    private static instance: ErrorHandler;
    private errorCounts = new Map<string, { count: number; lastSeen: number }>();

    static getInstance(): ErrorHandler {
        if (!ErrorHandler.instance) {
            ErrorHandler.instance = new ErrorHandler();
        }
        return ErrorHandler.instance;
    }

    handleError(error: Error, context: ErrorContext): ErrorInfo {
        const errorInfo: ErrorInfo = {
            code: this.getErrorCode(error),
            message: error.message,
            severity: this.determineSeverity(error, context),
            context,
            timestamp: Date.now(),
            stackTrace: error.stack
        };

        // Track error frequency
        this.trackError(errorInfo.code);

        // Log based on severity
        this.logError(errorInfo);

        // Trigger alerts for critical errors
        if (errorInfo.severity === ErrorSeverity.CRITICAL) {
            this.triggerAlert(errorInfo);
        }

        return errorInfo;
    }

    private getErrorCode(error: Error): string {
        if (error instanceof CircuitBreakerError) return 'CIRCUIT_BREAKER_OPEN';
        if (error.name === 'TimeoutError') return 'REQUEST_TIMEOUT';
        if (error.message.includes('ENOTFOUND')) return 'DNS_RESOLUTION_FAILED';
        if (error.message.includes('ECONNREFUSED')) return 'CONNECTION_REFUSED';
        if (error.message.includes('ETIMEDOUT')) return 'CONNECTION_TIMEOUT';
        return 'UNKNOWN_ERROR';
    }

    private determineSeverity(error: Error, context: ErrorContext): ErrorSeverity {
        if (error instanceof CircuitBreakerError) return ErrorSeverity.HIGH;
        if (context.component === 'cache' && error.message.includes('SQLITE')) return ErrorSeverity.MEDIUM;
        if (context.component === 'lb' && error.message.includes('registry')) return ErrorSeverity.HIGH;
        if (error.message.includes('ENOTFOUND')) return ErrorSeverity.MEDIUM;
        if (error.message.includes('timeout')) return ErrorSeverity.MEDIUM;
        return ErrorSeverity.LOW;
    }

    private trackError(errorCode: string): void {
        const existing = this.errorCounts.get(errorCode);
        if (existing) {
            existing.count++;
            existing.lastSeen = Date.now();
        } else {
            this.errorCounts.set(errorCode, { count: 1, lastSeen: Date.now() });
        }
    }

    private logError(errorInfo: ErrorInfo): void {
        const logContext = {
            errorCode: errorInfo.code,
            severity: errorInfo.severity,
            component: errorInfo.context.component,
            operation: errorInfo.context.operation,
            requestId: errorInfo.context.requestId,
            metadata: errorInfo.context.metadata
        };

        switch (errorInfo.severity) {
            case ErrorSeverity.CRITICAL:
                logger.error(`CRITICAL ERROR: ${errorInfo.message}`, logContext);
                break;
            case ErrorSeverity.HIGH:
                logger.error(`HIGH SEVERITY: ${errorInfo.message}`, logContext);
                break;
            case ErrorSeverity.MEDIUM:
                logger.warn(`MEDIUM SEVERITY: ${errorInfo.message}`, logContext);
                break;
            case ErrorSeverity.LOW:
                logger.info(`LOW SEVERITY: ${errorInfo.message}`, logContext);
                break;
        }
    }

    private triggerAlert(errorInfo: ErrorInfo): void {
        // In a real implementation, this would integrate with alerting systems
        // like PagerDuty, Slack, email, etc.
        logger.error('CRITICAL ERROR ALERT TRIGGERED', {
            code: errorInfo.code,
            message: errorInfo.message,
            context: errorInfo.context,
            timestamp: new Date(errorInfo.timestamp).toISOString()
        });
    }

    getErrorStats(): Record<string, { count: number; lastSeen: string }> {
        const stats: Record<string, { count: number; lastSeen: string }> = {};
        for (const [code, data] of this.errorCounts) {
            stats[code] = {
                count: data.count,
                lastSeen: new Date(data.lastSeen).toISOString()
            };
        }
        return stats;
    }

    clearErrorStats(): void {
        this.errorCounts.clear();
        logger.info('Error statistics cleared');
    }
}

// Global instances
export const circuitBreakerManager = new CircuitBreakerManager();
export const errorHandler = ErrorHandler.getInstance();