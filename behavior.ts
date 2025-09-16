export interface BehaviorConfig {
  name?: string;
  category: 'GAMES' | 'ROMS' | 'HOST';
  pathPattern: string;
  origin: string;
  strategy: 'cache-first' | 'network-first';
  ttlMs?: number;
  cacheKeyMode?: 'ignore-query' | 'include-query' | 'hash-query';
  includeQueryParams?: string[];
  setHeaders?: Record<string, string>;
}

export class BehaviorMatcher {
  /**
   * Match the first behavior that applies to the given URL path
   * Returns null if no match found
   */
  static matchBehavior(urlPath: string, behaviors: BehaviorConfig[]): BehaviorConfig | null {
    for (const behavior of behaviors) {
      if (this.pathMatches(urlPath, behavior.pathPattern)) {
        return behavior;
      }
    }
    return null;
  }

  private static pathMatches(urlPath: string, pattern: string): boolean {
    // Exact match
    if (pattern === urlPath) {
      return true;
    }

    // Wildcard suffix match
    if (pattern.endsWith('*')) {
      const base = pattern.slice(0, -1); // remove '*'
      return urlPath.startsWith(base);
    }

    // Root catch-all (should be last in behavior list)
    if (pattern === '/*') {
      return true;
    }

    return false;
  }

  /**
   * Extract the base path from a URL (remove query params and hash)
   */
  static extractBasePath(url: string): string {
    const queryIndex = url.indexOf('?');
    const hashIndex = url.indexOf('#');
    
    let endIndex = url.length;
    if (queryIndex !== -1) endIndex = Math.min(endIndex, queryIndex);
    if (hashIndex !== -1) endIndex = Math.min(endIndex, hashIndex);
    
    return url.substring(0, endIndex);
  }

  /**
   * Generate cache key based on behavior configuration
   */
  static generateCacheKey(url: string, behavior: BehaviorConfig): string {
    const basePath = this.extractBasePath(url);
    
    if (behavior.cacheKeyMode === 'ignore-query') {
      return basePath;
    }
    
    if (behavior.cacheKeyMode === 'include-query' && behavior.includeQueryParams) {
      const urlObj = new URL(url, 'http://example.com');
      const params = new URLSearchParams();
      
      // Only include whitelisted query parameters
      behavior.includeQueryParams.forEach(param => {
        const value = urlObj.searchParams.get(param);
        if (value !== null) {
          params.set(param, value);
        }
      });
      
      // Sort parameters for consistent cache keys
      params.sort();
      const queryString = params.toString();
      return queryString ? `${basePath}?${queryString}` : basePath;
    }
    
    // Default to hash-query mode
    return url;
  }
}