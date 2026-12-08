// Imports Express router and bcrypt for password hashing and verification in ES modules.
import { Router } from 'express';
import bcrypt from 'bcrypt';
import { pool } from '../../../db/pool.js';

const router = Router();
const ALLOWED_ROLES = new Set(['admin', 'regente', 'cotizador']);
const SALT_ROUNDS = 10;

// Renders the login view (login.ejs) when navigating to GET /login.
router.get('/login', (req, res) => {
  return res.render('login', {
    title: 'Iniciar sesión — Cotizaciones Ya!',
    error: null,
    email: '',
  });
});

// Renders the company registration wizard view (register.ejs) when navigating to GET /register.
router.get('/register', (req, res) => {
  return res.render('register', {
    title: 'Registro de empresa — Cotizaciones Ya!',
    error: null,
    catalog_items: '[]',
    empresa_nombre: '',
    rif: '',
    categoria_empresa: '',
    regente_nombre: '',
    regente_cargo: '',
    email: '',
    instagram: '',
    facebook: '',
  });
});

// Creates a new user with a bcrypt-hashed password and opens a session.
router.post('/register', async (req, res, next) => {
  try {
    const { nombre, email, password, rol, empresa_id } = req.body;

    if (!nombre || !email || !password || !rol) {
      return res.status(400).json({
        error: 'nombre, email, password, and rol are required.',
      });
    }

    if (!ALLOWED_ROLES.has(rol)) {
      return res.status(400).json({
        error: 'Invalid rol. Allowed values: admin, regente, cotizador.',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const normalizedName = String(nombre).trim();

    let resolvedEmpresaId = null;
    if (rol !== 'admin') {
      const parsedEmpresaId = Number(empresa_id);
      if (!Number.isInteger(parsedEmpresaId) || parsedEmpresaId <= 0) {
        return res.status(400).json({
          error: 'empresa_id is required for regente and cotizador users.',
        });
      }

      const companyResult = await pool.query(
        'SELECT id, activa FROM empresas WHERE id = $1 LIMIT 1',
        [parsedEmpresaId]
      );

      const company = companyResult.rows[0];
      if (!company) {
        return res.status(404).json({ error: 'Company not found.' });
      }

      if (!company.activa) {
        return res.status(400).json({ error: 'Company is inactive.' });
      }

      resolvedEmpresaId = company.id;
    }

    const passwordHash = await bcrypt.hash(String(password), SALT_ROUNDS);

    const { rows } = await pool.query(
      `INSERT INTO usuarios (empresa_id, nombre, email, password_hash, rol, activo)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING id, empresa_id, nombre, email, rol, activo, creado_en`,
      [resolvedEmpresaId, normalizedName, normalizedEmail, passwordHash, rol]
    );

    const createdUser = rows[0];

    // Regenerates session ID before storing user data to prevent session fixation.
    req.session.regenerate((err) => {
      if (err) {
        return next(err);
      }

      req.session.user = {
        id: createdUser.id,
        empresa_id: createdUser.empresa_id,
        nombre: createdUser.nombre,
        email: createdUser.email,
        rol: createdUser.rol,
      };

      return res.status(201).json({
        message: 'User created and authenticated.',
        user: req.session.user,
      });
    });
  } catch (err) {
    // Handles PostgreSQL unique violation on usuarios.email (code 23505).
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Email is already registered.' });
    }
    return next(err);
  }
});

// Verifies user credentials against usuarios and starts an authenticated session.
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required.' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const { rows } = await pool.query(
      `SELECT
         u.id,
         u.empresa_id,
         u.nombre,
         u.email,
         u.password_hash,
         u.rol,
         u.activo,
         e.activa AS empresa_activa
       FROM usuarios u
       LEFT JOIN empresas e ON e.id = u.empresa_id
       WHERE LOWER(u.email) = $1
       LIMIT 1`,
      [normalizedEmail]
    );

    const user = rows[0];
    if (!user || !user.activo) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    if (user.empresa_id !== null && user.empresa_activa === false) {
      return res.status(403).json({ error: 'Company account is inactive.' });
    }

    const passwordMatches = await bcrypt.compare(String(password), user.password_hash);
    if (!passwordMatches) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    if (!ALLOWED_ROLES.has(user.rol)) {
      return res.status(403).json({ error: 'Invalid user role.' });
    }

    req.session.regenerate((err) => {
      if (err) {
        return next(err);
      }

      req.session.user = {
        id: user.id,
        empresa_id: user.empresa_id,
        nombre: user.nombre,
        email: user.email,
        rol: user.rol,
      };

      return res.status(200).json({
        message: 'Authenticated successfully.',
        user: req.session.user,
      });
    });
  } catch (err) {
    return next(err);
  }
});

// Destroys the active session and clears the session cookie.
router.post('/logout', (req, res, next) => {
  if (!req.session) {
    return res.status(200).json({ message: 'Logged out.' });
  }

  req.session.destroy((err) => {
    if (err) {
      return next(err);
    }

    res.clearCookie('connect.sid');
    return res.status(200).json({ message: 'Logged out.' });
  });
});

// Returns the currently authenticated user stored in the session.
router.get('/me', (req, res) => {
  if (!req.session?.user) {
    return res.status(401).json({ error: 'Not authenticated.' });
  }

  return res.status(200).json({ user: req.session.user });
});

export default router;