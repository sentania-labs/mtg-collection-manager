import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * The worker's health endpoints. The worker does its work from the database,
 * not from requests, so this is the only thing it listens for.
 *
 * Same two questions as the server (see health.ts), on the same port, so the
 * image's health check and a Kubernetes probe work for either command:
 *
 * - `/healthz`: the process is alive and its event loop is turning. Touches
 *   nothing else, so a slow database never gets the worker restarted.
 * - `/readyz`: the worker has looked for work recently, which it can only do
 *   while it can reach the database.
 */

export interface WorkerHealth {
  /** When the worker last looked for work and the database answered. */
  lastCheckedAt(): Date | undefined;
}

export interface WorkerHealthOptions {
  readonly host: string;
  readonly port: number;
  /** How long ago the last check may be before the worker is reported not ready. */
  readonly staleAfterMs?: number;
}

export interface WorkerHealthServer {
  readonly port: number;
  close(): Promise<void>;
}

const DEFAULT_STALE_AFTER_MS = 60_000;

export async function startWorkerHealthServer(
  worker: WorkerHealth,
  options: WorkerHealthOptions,
): Promise<WorkerHealthServer> {
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const server: Server = createServer((request, response) => {
    const send = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(404, { error: { code: 'not_found', message: 'No such route.' } });
    } else if (request.url === '/healthz') {
      send(200, { status: 'ok' });
    } else if (request.url === '/readyz') {
      const checked = worker.lastCheckedAt();
      if (checked !== undefined && Date.now() - checked.getTime() <= staleAfterMs) {
        send(200, { status: 'ready' });
      } else {
        send(503, { status: 'unavailable', reason: 'database' });
      }
    } else {
      send(404, { error: { code: 'not_found', message: 'No such route.' } });
    }
  });
  // Nothing that connects here has anything to say that takes long.
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
