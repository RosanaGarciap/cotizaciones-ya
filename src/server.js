import 'dotenv/config';
import app from './app.js';

const PORT = Number(process.env.PORT) || 3000;
const server = app.listen(PORT, () => console.log(`Escuchando en :${PORT}`));

let shuttingDown = false;
function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Señal ${signal}. Cerrando...`);

  setTimeout(() => {
    console.error('Cierre forzado por timeout');
    process.exit(1);
  }, 10_000).unref();

  server.close(async (err) => {
    // await db.close(); await redis.quit(); ...
    process.exit(err ? 1 : exitCode);
  });
  server.closeIdleConnections?.();
}

server.on('error', (err) => { console.error(err); process.exit(1); });
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => { console.error(e); shutdown('unhandledRejection', 1); });
process.on('uncaughtException', (e) => { console.error(e); shutdown('uncaughtException', 1); });