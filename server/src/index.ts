import http from 'node:http';
import { env } from './config.js';
import { createSocketHub } from './sockets/index.js';
import { createApp } from './app.js';
import { startSessionTimerSweep } from './services/session.js';
import { closeDb } from './db/index.js';

async function main() {
  const dummyServer = http.createServer();
  const hub = createSocketHub(dummyServer);
  const app = createApp(hub);
  dummyServer.on('request', app);

  const stopSweep = startSessionTimerSweep(hub);

  dummyServer.listen(env.PORT, () => {
    console.log(`Code Battle server listening on http://localhost:${env.PORT}`);
  });

  const shutdown = () => {
    console.log('Shutting down Code Battle server...');
    stopSweep();
    hub.io.close();
    dummyServer.close(() => {
      void closeDb().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
