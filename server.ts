import express from 'express';
import http from 'node:http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { createApiApp } from './server/app.ts';
import type { ChamberServerController } from './server/networkManager.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const BIND_HOST = process.env.CHAMBER_BIND_HOST || '0.0.0.0';
  const app = createApiApp({ defaultPort: process.env.CHAMBER_LAN_PORT ? Number(process.env.CHAMBER_LAN_PORT) : PORT });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const runtime = app.locals.chamberRuntime as { serverController: ChamberServerController };
  runtime.serverController.attachExpressApp(app, httpServer, PORT);

  await new Promise<void>((resolve) => {
    httpServer.listen(PORT, BIND_HOST, () => {
      console.log(`CHAMBER DRAFT server running on http://${BIND_HOST}:${PORT}`);
      resolve();
    });
  });

  const cfg = runtime.serverController.getConfig();
  if (cfg.networkHostingEnabled && cfg.port !== PORT) {
    try {
      await runtime.serverController.startLanServer();
      console.log(`CHAMBER DRAFT LAN server active on http://0.0.0.0:${cfg.port}`);
    } catch (err) {
      console.error('Failed to auto-start configured LAN server port:', err);
    }
  }

  const gracefulShutdown = async (signal: string) => {
    console.log(`Received ${signal}; shutting down CHAMBER DRAFT cleanly...`);
    try {
      await runtime.serverController.shutdown();
    } catch (err) {
      console.error('Shutdown error:', err);
    }
    process.exit(0);
  };

  process.once('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}

startServer();

