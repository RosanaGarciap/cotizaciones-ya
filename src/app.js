import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import pgSession from 'connect-pg-simple';
import { pool } from './db/pool.js';
import authRoutes from './routes/auth.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PgStore = pgSession(session);
const app = express();

// Trust reverse proxy headers when deployed on Render
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Configure EJS view engine and static assets
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.use(express.static(path.join(__dirname, '..', 'public')));

// Parse URL-encoded form submissions and JSON bodies
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

if (!process.env.SESSION_SECRET) {
  console.warn('[Cotizaciones Ya!] SESSION_SECRET is not set; using temporary fallback secret');
}

// Persist sessions in PostgreSQL using the shared connection pool
app.use(
  session({
    store: new PgStore({
      pool,
      tableName: 'user_sessions',
      createTableIfMissing: true
    }),
    name: 'cotiza_ya.sid',
    secret: process.env.SESSION_SECRET || 'dev-only-secret-change-in-production',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 1000 * 60 * 60 * 8
    }
  })
);

// Mount authentication and health check routes
app.use(authRoutes);

// Temporary root redirect until routes.js is wired up
app.get('/', (req, res) => {
  if (req.session?.user) {
    return res.redirect('/dashboard');
  }
  return res.redirect('/login');
});

// 404 handler for unmatched routes
app.use((req, res) => {
  console.warn(`[Cotizaciones Ya!] Route not found: ${req.method} ${req.originalUrl}`);
  return res.status(404).send('Not Found');
});

// Centralized error handler
app.use((err, req, res, next) => {
  console.error('[Cotizaciones Ya!] Unhandled application error:', err);
  if (res.headersSent) {
    return next(err);
  }
  return res.status(500).send('Internal Server Error');
});

export default app;