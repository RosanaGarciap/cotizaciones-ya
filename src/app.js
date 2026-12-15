import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pool } from '../db/pool.js';
import authRoutes from './modules/auth/auth.routes.js';
import itemsRoutes from './modules/items/items.routes.js';
import dashboardRoutes from './modules/dashboard/dashboard.routes.js';
import quoterManagementRoutes from './modules/quoter_management/quotermg.routes.js';
import { sessionGuard } from './middlewares/sessionGuard.middleware.js'; // Al mismo nivel que modules

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PgSession = connectPgSimple(session);
const store = new PgSession({
  pool,
  createTableIfMissing: true,
});

const app = express();
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction) {
  app.set('trust proxy', 1);
}

app.set('view engine', 'ejs');
app.set('views', [
  path.join(__dirname, 'modules', 'home'),
  path.join(__dirname, 'modules', 'auth'),
  path.join(__dirname, 'modules', 'dashboard'),
  path.join(__dirname, 'modules', 'items'),
  path.join(__dirname, 'modules', 'quoter_management'),
]);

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
      secure: isProduction,
    },
  })
);

// Rutas públicas / autenticación (sin bloqueo previo)
app.get('/', (req, res) => {
  return res.redirect('/login');
});
app.use(authRoutes);

// Bloqueo global para todo lo que sigue si no hay sesión o si supera 1 min de inactividad
app.use(sessionGuard());

// Rutas protegidas
app.use(dashboardRoutes);
app.use('/items', itemsRoutes);
app.use('/cotizaciones', quoterManagementRoutes);

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Error interno del servidor');
});

export default app;