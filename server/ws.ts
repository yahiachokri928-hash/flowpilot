import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import type { WsServerEvent } from '../shared/types.ts';
import { verifyJwt } from './crypto.ts';
import { logger } from './logger.ts';

interface ClientMeta {
  ws: WebSocket;
  userId?: string;
  orgId?: string;
  authenticated: boolean;
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<ClientMeta>();

  public attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws) => {
      const meta: ClientMeta = { ws, authenticated: false };
      this.clients.add(meta);

      const authTimer = setTimeout(() => {
        if (!meta.authenticated) {
          this.send(ws, { type: 'auth:error', message: 'Authentication timeout' });
          ws.close(4001, 'Unauthorized');
        }
      }, 10_000);

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
          if (msg.type === 'auth' && typeof msg.token === 'string') {
            const claims = verifyJwt(msg.token);
            if (!claims) {
              this.send(ws, { type: 'auth:error', message: 'Invalid or expired token' });
              ws.close(4001, 'Unauthorized');
              return;
            }
            meta.authenticated = true;
            meta.userId = claims.sub;
            meta.orgId = claims.orgId;
            clearTimeout(authTimer);
            this.send(ws, { type: 'auth:ok', userId: claims.sub, orgId: claims.orgId });
          } else if (msg.type === 'ping') {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'pong' }));
            }
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.on('close', () => {
        clearTimeout(authTimer);
        this.clients.delete(meta);
      });

      ws.on('error', () => {
        clearTimeout(authTimer);
        this.clients.delete(meta);
      });
    });

    logger.info('WebSocket hub attached at /ws');
  }

  public broadcastToOrg(orgId: string, event: WsServerEvent): void {
    const serialized = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.authenticated && client.orgId === orgId && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(serialized);
      }
    }
  }

  private send(ws: WebSocket, event: WsServerEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }
}

export const wsHub = new RealtimeHub();
