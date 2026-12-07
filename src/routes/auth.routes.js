import { Router } from 'express';
import bcrypt from 'bcrypt';
import { pool } from '../db/pool.js';

const router = Router();

// Health check route to verify server and database connectivity
router.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    console.log('[Cotizaciones Ya!] Health check passed');
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[Cotizaciones Ya!] Health check failed:', err);
    return res.status(500).json({ ok: false, error: 'Database unavailable' });
  }
});

// Render login page
router.get('/login', (req, res) => {
  if (req.session?.user) {
    return res.redirect('/dashboard');
  }
  return res.render('login', { error: null, email: '' });
});

// Authenticate credentials and persist session in PostgreSQL
router.post('/login', async (req, res, next) => {
  const cleanEmail = (req.body.email || '').trim().toLowerCase();
  const password = req.body.password || '';

  try {
    if (!cleanEmail || !password) {
      return res.status(400).render('login', {
        error: 'Email and password are required.',
        email: cleanEmail
      });
    }

    const { rows } = await pool.query(
      `SELECT id, empresa_id, nombre, email, password_hash, rol, activo
       FROM usuarios
       WHERE LOWER(email) = $1`,
      [cleanEmail]
    );

    const user = rows[0];
    if (!user) {
      console.warn(`[Cotizaciones Ya!] Login failed: unknown email ${cleanEmail}`);
      return res.status(401).render('login', {
        error: 'Invalid email or password.',
        email: cleanEmail
      });
    }

    if (!user.activo) {
      console.warn(`[Cotizaciones Ya!] Login blocked: inactive user ID ${user.id}`);
      return res.status(403).render('login', {
        error: 'This user account is inactive.',
        email: cleanEmail
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      console.warn(`[Cotizaciones Ya!] Login failed: invalid password for user ID ${user.id}`);
      return res.status(401).render('login', {
        error: 'Invalid email or password.',
        email: cleanEmail
      });
    }

    // Regenerate session ID to prevent session fixation
    req.session.regenerate((regenErr) => {
      if (regenErr) {
        console.error('[Cotizaciones Ya!] Session regeneration failed:', regenErr);
        return next(regenErr);
      }

      req.session.user = {
        id: user.id,
        empresa_id: user.empresa_id,
        nombre: user.nombre,
        email: user.email,
        rol: user.rol
      };

      req.session.save((saveErr) => {
        if (saveErr) {
          console.error('[Cotizaciones Ya!] Failed to save session in PostgreSQL:', saveErr);
          return next(saveErr);
        }
        console.log(`[Cotizaciones Ya!] User ID ${user.id} (${user.rol}) logged in`);
        return res.redirect('/dashboard');
      });
    });
  } catch (err) {
    console.error('[Cotizaciones Ya!] Unexpected error during login:', err);
    return next(err);
  }
});

// Destroy session in PostgreSQL and clear session cookie
router.post('/logout', (req, res, next) => {
  const userId = req.session?.user?.id;

  if (!req.session) {
    res.clearCookie('cotiza_ya.sid');
    return res.redirect('/login');
  }

  req.session.destroy((err) => {
    if (err) {
      console.error(`[Cotizaciones Ya!] Failed to destroy session for user ID ${userId}:`, err);
      return next(err);
    }
    res.clearCookie('cotiza_ya.sid');
    console.log(`[Cotizaciones Ya!] User ID ${userId} logged out`);
    return res.redirect('/login');
  });
});

export default router;