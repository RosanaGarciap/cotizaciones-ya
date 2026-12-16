// Imports path and URL utilities for resolving directory paths in ES modules.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Imports Express, session middleware, PostgreSQL session store, and the shared database pool.
import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pool } from '../db/pool.js';
import authRoutes from './modules/auth/auth.routes.js';
import itemsRoutes from './modules/items/items.routes.js';
import dashboardRoutes from './modules/dashboard/dashboard.routes.js';
import quotermgRoutes from './modules/quoter_management/quotermg.routes.js';
import { sessionGuard } from './middlewares/sessionGuard.middleware.js'; // Al mismo nivel que modules
import quotersRoutes from './modules/quoters/quoters.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initializes connect-pg-simple with express-session and persists sessions in PostgreSQL.
const PgSession = connectPgSimple(session);

// Initializes connect-pg-simple with express-session and persists sessions in PostgreSQL.
const store = new PgSession({
  pool,
  createTableIfMissing: true,
});

const app = express();
const isProduction = process.env.NODE_ENV === 'production';

// Trusts Render's reverse proxy so req.protocol and secure cookies work properly in production.
if (isProduction) {
  app.set('trust proxy', 1);
}

// Configures EJS as the template engine and points to the views folder.
app.set('view engine', 'ejs');
app.set('views',[
    path.join(__dirname, 'modules', 'home'),
    path.join(__dirname, 'modules', 'auth'),
    path.join(__dirname, 'modules', 'dashboard'),
    path.join(__dirname, 'modules', 'items'),
    path.join(__dirname, 'modules', 'quoter_management'),
    path.join(__dirname, 'modules', 'quoters'),
] );

// Parses URL-encoded form data, JSON payloads, and serves static assets.
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    store,
    secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      // Enforces HTTPS cookies only in production so local HTTP login testing still keeps the cookie.
      secure: isProduction,
    },
  })
);

// Mounts authentication routes.
app.get('/', (req, res) => {
  return res.redirect('/login');
});
app.use(authRoutes);

// Bloqueo global para todo lo que sigue si no hay sesión o si supera 1 min de inactividad
app.use(sessionGuard());

// Mounts dashboard, items, and quoter management routes.
app.use(dashboardRoutes);
app.use('/items', itemsRoutes);
app.use('/dashboard/cotizaciones', quotermgRoutes);
app.use('/dashboard/cotizadores', quotersRoutes);
// Central error handler so unhandled route or middleware errors return a clean 500 response.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Error interno del servidor');
});

export default app;