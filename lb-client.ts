import WebSocket from 'ws';
import { BehaviorConfig } from './behavior';

interface WSMessage {
    type: 'REGISTER' | 'UNREGISTER' | 'PING' | 'PONG' | 'REGISTERED' | 'ERROR' | 'ACK';
    id?: string;
    host?: string;
    behaviors?: BehaviorConfig[];
    message?: string;
    at?: number;
}

export class LBClient {
    private ws: WebSocket | null = null;
    private reconnectTimeout: NodeJS.Timeout | null = null;
    private isShuttingDown = false;

    constructor(
        private lbUrl: string,
        private proxyId: string,
        private proxyHost: string,
        private behaviors: BehaviorConfig[]
    ) { }

    public async connect(): Promise<void> {
        if (this.isShuttingDown) return;

        try {
            console.log(`Connecting to load balancer at ${this.lbUrl}...`);
            this.ws = new WebSocket(this.lbUrl);

            this.ws.on('open', () => {
                console.log('Connected to load balancer');
                this.register();
            });

            this.ws.on('message', (data: Buffer) => {
                try {
                    const message: WSMessage = JSON.parse(data.toString());
                    this.handleMessage(message);
                } catch (error) {
                    console.error('Error parsing LB message:', error);
                }
            });

            this.ws.on('close', () => {
                console.log('Disconnected from load balancer');
                this.ws = null;
                this.scheduleReconnect();
            });

            this.ws.on('error', (error) => {
                console.error('Load balancer WebSocket error:', error);
            });

        } catch (error) {
            console.error('Failed to connect to load balancer:', error);
            this.scheduleReconnect();
        }
    }

    private register(): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

        const message: WSMessage = {
            type: 'REGISTER',
            id: this.proxyId,
            host: this.proxyHost,
            behaviors: this.behaviors
        };

        console.log(`Registering with LB as ${this.proxyId}...`);
        this.ws.send(JSON.stringify(message));
    }

    private handleMessage(message: WSMessage): void {
        switch (message.type) {
            case 'REGISTERED':
                console.log(`Successfully registered with LB as ${message.id}`);
                break;
            case 'PING':
                this.sendPong();
                break;
            case 'ERROR':
                console.error('LB Error:', message.message);
                break;
            default:
                console.log('Received unknown message type from LB:', message.type);
        }
    }

    private sendPong(): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

        const message: WSMessage = { type: 'PONG' };
        this.ws.send(JSON.stringify(message));
        console.log('Sent PONG to LB');
    }

    private scheduleReconnect(): void {
        if (this.isShuttingDown) return;

        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
        }

        console.log('Scheduling reconnect to LB in 5 seconds...');
        this.reconnectTimeout = setTimeout(() => {
            this.connect();
        }, 5000);
    }

    public async disconnect(): Promise<void> {
        this.isShuttingDown = true;

        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }

        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            // Send unregister message
            const message: WSMessage = {
                type: 'UNREGISTER',
                id: this.proxyId
            };

            this.ws.send(JSON.stringify(message));
            console.log('Sent UNREGISTER to LB');

            // Close connection
            this.ws.close();
        }
    }
}