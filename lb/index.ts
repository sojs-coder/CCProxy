import { LoadBalancer } from './load-balancer';
import { ConfigManager } from '../config';
import { Logger, lbLogger } from '../logger';

async function main() {
  // Parse CLI arguments
  const { lbConfigPath, help } = ConfigManager.parseCliArgs();
  
  if (help) {
    ConfigManager.printHelp();
    process.exit(0);
  }

  try {
    // Load configuration
    const config = await ConfigManager.loadLBConfig(lbConfigPath);
    
    // Set up logging
    Logger.setGlobalLevel(process.env.LOG_LEVEL as any || 'info');
    
    lbLogger.info('Starting load balancer', { 
      port: config.port,
      heartbeatInterval: config.heartbeatInterval,
      maxProxies: config.maxProxies
    });

    // Create and start load balancer
    const lb = new LoadBalancer(config);
    await lb.start();

    lbLogger.info('Load balancer started successfully', { 
      wsPort: config.port,
      httpPort: config.port + 1
    });

    // Handle graceful shutdown
    const shutdown = async () => {
      lbLogger.info('Shutting down load balancer...');
      await lb.stop();
      lbLogger.info('Load balancer stopped');
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('uncaughtException', (error) => {
      lbLogger.error('Uncaught exception', { error: error.message, stack: error.stack });
      process.exit(1);
    });

  } catch (error: any) {
    lbLogger.error('Failed to start load balancer', { 
      error: error.message, 
      stack: error.stack 
    });
    process.exit(1);
  }
}

main();