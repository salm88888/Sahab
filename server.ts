import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiRouter } from './src/routes/api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const PORT = Number(process.env.PORT) || 3000;

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.use(express.json({ limit: '5mb' }));
  app.use('/api', apiRouter);

  const distPath = path.resolve(__dirname, 'dist');
  const hasDistBuild = fs.existsSync(path.join(distPath, 'index.html'));
  const useViteDev =
    process.env.NODE_ENV === 'development' ||
    (process.env.NODE_ENV !== 'production' && !hasDistBuild);

  if (useViteDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // Prevent Vite's dev client from attempting a WebSocket connection on port 24678
    // when HMR is disabled, while keeping transport marked connected so plugins like
    // vite-plugin-pwa can safely call import.meta.hot.send without SendBeforeConnectError.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          return next();
        }
        const patchedCode = result.code
          .replace(/await wsTransport\.connect\(handlers\);?/g, 'return;')
          .replace(/await wsTransport\.disconnect\(\);?/g, 'return;')
          .replace(/wsTransport\.send\(data\);?/g, 'return;');
        res
          .status(200)
          .setHeader('Content-Type', 'application/javascript; charset=utf-8')
          .send(patchedCode);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distPath, {
        index: 'index.html',
        maxAge: '1h',
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error('Unhandled Express error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم' });
      }
    }
  );

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Miyah Al Sahab server running on http://0.0.0.0:${PORT} (mode=${useViteDev ? 'dev' : 'prod'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
