// Imports Express router and bcrypt for password hashing and verification in ES modules.
import { Router } from 'express';
import bcrypt from 'bcrypt';
import { pool } from '../../../db/pool.js';

const router = Router();
const ALLOWED_ROLES = new Set(['admin', 'regente', 'cotizador']);
const SALT_ROUNDS = 10;

// Helper to re-render the company registration wizard preserving user inputs on validation errors.
function renderRegisterWithError(res, statusCode, errorMessage, formData = {}) {
  return res.status(statusCode).render('register', {
    title: 'Registro de empresa — Cotizaciones Ya!',
    error: errorMessage,
    catalog_items: formData.catalog_items || '[]',
    empresa_nombre: formData.empresa_nombre || '',
    rif: formData.rif || '',
    categoria_empresa: formData.categoria_empresa || '',
    regente_nombre: formData.regente_nombre || '',
    regente_cargo: formData.regente_cargo || '',
    email: formData.email || '',
    instagram: formData.instagram || '',
    facebook: formData.facebook || '',
  });
}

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

// Registers a new company, its regente user, and its initial tax-free catalog in a single transaction.
router.post('/register', async (req, res, next) => {
  const {
    empresa_nombre,
    rif,
    categoria_empresa,
    regente_nombre,
    regente_cargo,
    email,
    password,
    instagram,
    facebook,
    catalog_items,
  } = req.body;

  const cleanEmpresaNombre = String(empresa_nombre || '').trim();
  const cleanRif = String(rif || '').trim().toUpperCase();
  const cleanRegenteNombre = String(regente_nombre || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');

  // Validates required Step 1 company and regente fields.
  if (!cleanEmpresaNombre || !cleanRif || !cleanRegenteNombre || !cleanEmail || !rawPassword) {
    return renderRegisterWithError(
      res,
      400,
      'Completa todos los campos obligatorios de la empresa y del regente.',
      req.body
    );
  }

  // Parses and validates Step 2 catalog items (at least 1 item is mandatory).
  let parsedItems = [];
  try {
    const candidate = typeof catalog_items === 'string' ? JSON.parse(catalog_items) : catalog_items;
    if (Array.isArray(candidate)) {
      parsedItems = candidate;
    }
  } catch (_) {
    return renderRegisterWithError(
      res,
      400,
      'El formato de la lista de productos y servicios no es válido.',
      req.body
    );
  }

  if (parsedItems.length < 1) {
    return renderRegisterWithError(
      res,
      400,
      'Debes agregar al menos un producto o servicio antes de registrar la empresa.',
      req.body
    );
  }

  const sanitizedItems = [];
  for (const item of parsedItems) {
    const itemNombre = String(item?.nombre || '').trim();
    const itemTipo = item?.tipo === 'servicio' ? 'servicio' : 'producto';
    const itemPrecio = Number(item?.precio_unitario);
    const itemMarca = String(item?.marca || '').trim();
    const itemFabricante = String(item?.fabricante || '').trim();
    const itemDesc = String(item?.descripcion || '').trim();

    if (!itemNombre || Number.isNaN(itemPrecio) || itemPrecio < 0) {
      return renderRegisterWithError(
        res,
        400,
        'Cada producto o servicio debe tener un nombre válido y un precio mayor o igual a 0.',
        req.body
      );
    }

    const metadataParts = [];
    if (itemMarca) metadataParts.push(`Marca: ${itemMarca}`);
    if (itemFabricante) metadataParts.push(`Fabricante: ${itemFabricante}`);
    if (itemDesc) metadataParts.push(itemDesc);

    sanitizedItems.push({
      tipo: itemTipo,
      nombre: itemNombre.slice(0, 140),
      descripcion: metadataParts.join(' | '),
      precio_unitario: Number(itemPrecio.toFixed(2)),
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Resolves the system default "Fee Free" (0% IVA) category so all initial items start tax-exempt.
    const feeFreeResult = await client.query(
      `SELECT id FROM categorias
       WHERE es_sistema = TRUE OR LOWER(TRIM(titulo)) = 'fee free'
       ORDER BY id ASC
       LIMIT 1`
    );
    const feeFreeCategoryId = feeFreeResult.rows[0]?.id || null;

    // 1. Creates the company record.
    const companyResult = await client.query(
      `INSERT INTO empresas (nombre, rif, activa)
       VALUES ($1, $2, TRUE)
       RETURNING id, nombre, rif`,
      [cleanEmpresaNombre.slice(0, 120), cleanRif.slice(0, 30)]
    );
    const createdCompany = companyResult.rows[0];

    // 2. Creates the regente user linked to the new company.
    const passwordHash = await bcrypt.hash(rawPassword, SALT_ROUNDS);
    const userResult = await client.query(
      `INSERT INTO usuarios (empresa_id, nombre, email, password_hash, rol, activo)
       VALUES ($1, $2, $3, $4, 'regente', TRUE)
       RETURNING id, empresa_id, nombre, email, rol`,
      [createdCompany.id, cleanRegenteNombre.slice(0, 120), cleanEmail.slice(0, 160), passwordHash]
    );
    const createdUser = userResult.rows[0];

    // 3. Inserts every initial product/service under "Fee Free" (0% IVA) already approved by the regente.
    for (const item of sanitizedItems) {
      await client.query(
        `INSERT INTO productos (
           empresa_id,
           categoria_id,
           creado_por,
           revisado_por,
           nombre,
           descripcion,
           tipo,
           precio_unitario,
           estado_aprobacion,
           activo
         )
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, 'aprobado', TRUE)`,
        [
          createdCompany.id,
          feeFreeCategoryId,
          createdUser.id,
          item.nombre,
          item.descripcion,
          item.tipo,
          item.precio_unitario,
        ]
      );
    }

    await client.query('COMMIT');

    // Starts an authenticated session for the newly registered regente.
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

      return res.redirect('/login');
    });
  } catch (err) {
    await client.query('ROLLBACK');

    // Handles PostgreSQL unique constraint violations (23505) on empresas.rif or usuarios.email.
    if (err.code === '23505') {
      const detail = String(err.detail || '').toLowerCase();
      const duplicateMsg = detail.includes('rif')
        ? 'Ya existe una empresa registrada con ese RIF.'
        : 'Ese correo electrónico ya está registrado.';

      return renderRegisterWithError(res, 409, duplicateMsg, req.body);
    }

    return next(err);
  } finally {
    client.release();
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