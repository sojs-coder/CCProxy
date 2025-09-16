import { CacheManager } from './cache';
import { FetcherPool } from './fetcher-pool';
import { BehaviorConfig, BehaviorMatcher } from './behavior';
import { cacheLogger } from './logger';

interface RefreshJob {
  cacheKey: string;
  behavior: BehaviorConfig;
  lastRefresh: number;
  nextRefresh: number;
}

export class BackgroundRefreshManager {
  private refreshJobs = new Map<string, RefreshJob>();
  private refreshInterval: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(
    private cacheManager: CacheManager,
    private fetcherPool: FetcherPool,
    private behaviors: BehaviorConfig[],
    private refreshIntervalMs: number = 60000 // 1 minute
  ) {}

  start(): void {
    if (this.isRunning) return;

    this.isRunning = true;
    this.refreshInterval = setInterval(() => {
      this.processRefreshJobs();
    }, this.refreshIntervalMs);

    cacheLogger.info('Background refresh manager started', {
      refreshIntervalMs: this.refreshIntervalMs
    });
  }

  stop(): void {
    if (!this.isRunning) return;

    this.isRunning = false;
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
      this.refreshInterval = null;
    }

    cacheLogger.info('Background refresh manager stopped');
  }

  // Schedule a cache key for background refresh
  scheduleRefresh(cacheKey: string, behavior: BehaviorConfig): void {
    const now = Date.now();
    const ttlSeconds = (behavior.ttlMs || 3600000) / 1000; // Convert ms to seconds, default 1 hour
    const refreshOffset = Math.min(ttlSeconds * 0.8, ttlSeconds - 300); // Refresh at 80% TTL or 5min before expiry
    const nextRefresh = now + (refreshOffset * 1000);

    const job: RefreshJob = {
      cacheKey,
      behavior,
      lastRefresh: now,
      nextRefresh
    };

    this.refreshJobs.set(cacheKey, job);

    cacheLogger.debug('Scheduled background refresh', {
      cacheKey,
      behavior: behavior.name,
      nextRefreshIn: Math.round(refreshOffset),
      ttlSeconds
    });
  }

  // Remove a cache key from refresh schedule
  unscheduleRefresh(cacheKey: string): void {
    if (this.refreshJobs.has(cacheKey)) {
      this.refreshJobs.delete(cacheKey);
      cacheLogger.debug('Unscheduled background refresh', { cacheKey });
    }
  }

  // Process all pending refresh jobs
  private async processRefreshJobs(): Promise<void> {
    const now = Date.now();
    const jobsToProcess: RefreshJob[] = [];

    // Find jobs that need processing
    for (const job of this.refreshJobs.values()) {
      if (job.nextRefresh <= now) {
        jobsToProcess.push(job);
      }
    }

    if (jobsToProcess.length === 0) return;

    cacheLogger.info('Processing background refresh jobs', {
      jobCount: jobsToProcess.length
    });

    // Process jobs in parallel with limited concurrency
    const concurrency = 5;
    for (let i = 0; i < jobsToProcess.length; i += concurrency) {
      const batch = jobsToProcess.slice(i, i + concurrency);
      await Promise.allSettled(batch.map(job => this.processRefreshJob(job)));
    }
  }

  // Process a single refresh job
  private async processRefreshJob(job: RefreshJob): Promise<void> {
    try {
      cacheLogger.debug('Processing refresh job', {
        cacheKey: job.cacheKey,
        behavior: job.behavior.name
      });

      // Extract original path from cache key (this is simplified - in practice you'd need better key management)
      const originalPath = this.extractPathFromCacheKey(job.cacheKey);
      
      // Fetch from origin
      const fetchStart = Date.now();
      const response = await this.fetcherPool.fetch(originalPath, job.behavior.origin);
      const fetchDuration = Date.now() - fetchStart;

      if (response.ok) {
        // Store in cache
        const localFilePath = this.cacheManager.getLocalFilePath(job.cacheKey);
        const buffer = await response.buffer();
        await this.cacheManager.storeFile(localFilePath, buffer);
        await this.cacheManager.updateMetadata(job.cacheKey, Date.now(), (job.behavior.ttlMs || 3600000) / 1000);

        cacheLogger.info('Background refresh completed', {
          cacheKey: job.cacheKey,
          behavior: job.behavior.name,
          fetchDuration,
          size: buffer.length
        });

        // Reschedule for next refresh
        this.scheduleRefresh(job.cacheKey, job.behavior);

      } else {
        cacheLogger.warn('Background refresh failed', {
          cacheKey: job.cacheKey,
          behavior: job.behavior.name,
          status: response.status,
          statusText: response.statusText
        });

        // Retry later (exponential backoff could be implemented here)
        const retryDelay = 300000; // 5 minutes
        job.nextRefresh = Date.now() + retryDelay;
      }

    } catch (error: any) {
      cacheLogger.error('Background refresh error', {
        cacheKey: job.cacheKey,
        behavior: job.behavior.name,
        error: error.message
      });

      // Retry later
      const retryDelay = 300000; // 5 minutes
      job.nextRefresh = Date.now() + retryDelay;
    }
  }

  // Extract original path from cache key (simplified implementation)
  private extractPathFromCacheKey(cacheKey: string): string {
    // This is a simplified approach - in practice you'd want a more robust key->path mapping
    // For now, assume cache key format is somewhat reversible
    return cacheKey.replace(/[^a-zA-Z0-9\/\-_.]/g, '/');
  }

  // Get current refresh job statistics
  getStats(): { totalJobs: number; pendingJobs: number; nextRefreshIn: number | null } {
    const now = Date.now();
    let pendingJobs = 0;
    let nextRefresh = Infinity;

    for (const job of this.refreshJobs.values()) {
      if (job.nextRefresh <= now) {
        pendingJobs++;
      }
      nextRefresh = Math.min(nextRefresh, job.nextRefresh);
    }

    return {
      totalJobs: this.refreshJobs.size,
      pendingJobs,
      nextRefreshIn: nextRefresh === Infinity ? null : Math.max(0, nextRefresh - now)
    };
  }
}