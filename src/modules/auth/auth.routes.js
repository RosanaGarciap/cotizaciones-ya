import express, { Router } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import { pool } from '../../../db/pool.js';

const router = Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
router.use('/auth/image', express.static(path.join(__dirname, 'image')));

const SALT_ROUNDS = 10;

function parseCatalogItems(rawValue) {
  if (!rawValue) return [];
  if (Array.isArray(rawValue)) return rawValue;
  if (typeof rawValue === 'string') {
    const parsed = JSON.parse(rawValue);
    return Array.isArray(parsed) ? parsed : [];
  }
  return [];
}

// GET /register
router.get('/register', (req, res) => {
  if (req.session?.user) {
    return res.redirect(req.session.user.rol === 'admin' ? '/admin' : '/dashboard');
  }
  return res.render('register', {
    title: 'Registro de empresa — Cotizaciones Ya!',
  });
});

// POST /register - Crea empresa, regente (bcrypt) e ítems iniciales en item_company -> producto/servicio
router.post('/register', async (req, res, next) => {
  const empresaNombre = String(req.body.empresa_nombre || '').trim();
  const rif = String(req.body.rif || '').trim().toUpperCase();
  const categoriaEmpresa = String(req.body.categoria_empresa || '').trim();
  const regenteNombre = String(req.body.regente_nombre || '').trim();
  const regenteCargo = String(req.body.regente_cargo || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const instagram = String(req.body.instagram || '').trim();
  const facebook = String(req.body.facebook || '').trim();
  const rawCatalogItems = req.body.catalog_items || '[]';

  const renderFormError = (message, statusCode = 400) =>
    res.status(statusCode).render('register', {
      title: 'Registro de empresa — Cotizaciones Ya!',
      error: message,
      empresa_nombre: empresaNombre,
      rif,
      categoria_empresa: categoriaEmpresa,
      regente_nombre: regenteNombre,
      regente_cargo: regenteCargo,
      email,
      instagram,
      facebook,
      catalog_items: typeof rawCatalogItems === 'string' ? rawCatalogItems : JSON.stringify(rawCatalogItems),
    });

  if (!empresaNombre || !rif || !regenteNombre || !email || !password) {
    return renderFormError('Completa todos los campos obligatorios de la empresa y del regente.');
  }

  if (!empresaNombre || !rif || !regenteNombre || !email || !password) {
    return renderFormError('Completa todos los campos obligatorios de la empresa y del regente.');
  }

  const normalizedRifForCheck = rif.replace(/-/g, '');
  if (!RIF_REGEX.test(normalizedRifForCheck)) {
    return renderFormError('Ingresa un RIF válido (ejemplo: J-12345678-9).');
  }

  let parsedItems = [];
  try {
    parsedItems = parseCatalogItems(rawCatalogItems);
  } catch (_) {
    return renderFormError('El formato de los ítems del catálogo inicial no es válido.');
  }

  if (!Array.isArray(parsedItems) || parsedItems.length < 1) {
    return renderFormError('Debes agregar al menos un producto o servicio para completar el registro.');
  }

  const normalizedItems = [];
  for (const item of parsedItems) {
    const tipo = item?.tipo === 'servicio' ? 'servicio' : item?.tipo === 'producto' ? 'producto' : null;
    const nombre = String(item?.nombre || '').trim();
    const precio = Number(item?.precio_unitario);

    if (!tipo || !nombre || Number.isNaN(precio) || precio < 0) {
      return renderFormError('Revisa el tipo, nombre y precio de cada ítem agregado en el catálogo.');
    }

    normalizedItems.push({
      tipo,
      nombre,
      marca: tipo === 'producto' ? String(item?.marca || '').trim() : '',
      fabricante: tipo === 'producto' ? String(item?.fabricante || '').trim() : '',
      descripcion: String(item?.descripcion || '').trim(),
      precio_unitario: Number(precio.toFixed(2)),
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existingRif = await client.query('SELECT id FROM empresas WHERE UPPER(rif) = $1 LIMIT 1', [rif]);
    if (existingRif.rows[0]) {
      await client.query('ROLLBACK');
      return renderFormError('Ya existe una empresa registrada con ese RIF.', 409);
    }

    const existingEmail = await client.query('SELECT id FROM usuarios WHERE LOWER(email) = $1 LIMIT 1', [email]);
    if (existingEmail.rows[0]) {
      await client.query('ROLLBACK');
      return renderFormError('Ya existe un usuario registrado con ese correo electrónico.', 409);
    }

    const empRes = await client.query(
      `INSERT INTO empresas (nombre, rif, activa)
       VALUES ($1, $2, TRUE)
       RETURNING id, nombre`,
      [empresaNombre, rif]
    );
    const empresaId = empRes.rows[0].id;

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const userRes = await client.query(
      `INSERT INTO usuarios (empresa_id, nombre, email, password_hash, rol, activo)
       VALUES ($1, $2, $3, $4, 'regente', TRUE)
       RETURNING id, empresa_id, nombre, email, rol`,
      [empresaId, regenteNombre, email, passwordHash]
    );
    const regenteUser = userRes.rows[0];

    const feeFreeRes = await client.query(
      `SELECT id FROM categorias
       WHERE es_sistema = TRUE OR LOWER(TRIM(titulo)) = 'fee free'
       ORDER BY id ASC
       LIMIT 1`
    );
    let categoriaBaseId = feeFreeRes.rows[0]?.id;

    if (!categoriaBaseId) {
      const catInsert = await client.query(
        `INSERT INTO categorias (empresa_id, titulo, descripcion, iva_porcentaje, es_sistema)
         VALUES ($1, 'Fee Free', 'Categoría base sin IVA (0%)', 0.00, TRUE)
         RETURNING id`,
        [empresaId]
      );
      categoriaBaseId = catInsert.rows[0].id;
    }

    for (const item of normalizedItems) {
      const parentRes = await client.query(
        `INSERT INTO item_company (empresa_id, tipo_item)
         VALUES ($1, $2)
         RETURNING item_id`,
        [empresaId, item.tipo]
      );
      const itemId = parentRes.rows[0].item_id;

      if (item.tipo === 'producto') {
        await client.query(
          `INSERT INTO producto (
             item_id, categoria_id, creado_por, revisado_por,
             nombre, marca, fabricante, descripcion, precio_unitario,
             estado_aprobacion, activo
           )
           VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, 'aprobado', TRUE)`,
          [
            itemId,
            categoriaBaseId,
            regenteUser.id,
            item.nombre,
            item.marca,
            item.fabricante,
            item.descripcion,
            item.precio_unitario,
          ]
        );
      } else {
        await client.query(
          `INSERT INTO servicio (
             item_id, categoria_id, creado_por, revisado_por,
             nombre, descripcion, precio_unitario,
             estado_aprobacion, activo
           )
           VALUES ($1, $2, $3, $3, $4, $5, $6, 'aprobado', TRUE)`,
          [
            itemId,
            categoriaBaseId,
            regenteUser.id,
            item.nombre,
            item.descripcion,
            item.precio_unitario,
          ]
        );
      }
    }

    await client.query('COMMIT');

    return req.session.regenerate((regenErr) => {
      if (regenErr) return next(regenErr);

      req.session.user = {
        id: regenteUser.id,
        nombre: regenteUser.nombre,
        email: regenteUser.email,
        rol: regenteUser.rol,
        empresa_id: empresaId,
        empresa_nombre: empresaNombre,
      };

      return req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        return res.redirect('/dashboard');
      });
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return renderFormError('El RIF o correo electrónico ya está registrado.', 409);
    }
    return next(err);
  } finally {
    client.release();
  }
});

// GET /login
router.get('/login', (req, res) => {
  if (req.session?.user) {
    return res.redirect(req.session.user.rol === 'admin' ? '/admin' : '/dashboard');
  }
  return res.render('login', {
    title: 'Iniciar sesión — Cotizaciones Ya!',
  });
});

// POST /login - Autenticación con bcrypt y creación de sesión
router.post('/login', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!email || !password) {
      return res.status(400).render('login', {
        title: 'Iniciar sesión — Cotizaciones Ya!',
        error: 'Ingresa tu correo electrónico y contraseña.',
        email,
      });
    }

    const result = await pool.query(
      `SELECT
         u.id,
         u.empresa_id,
         u.nombre,
         u.email,
         u.password_hash,
         u.rol,
         u.activo AS usuario_activo,
         e.nombre AS empresa_nombre,
         e.activa AS empresa_activa
       FROM usuarios u
       LEFT JOIN empresas e ON e.id = u.empresa_id
       WHERE LOWER(u.email) = $1
       LIMIT 1`,
      [email]
    );

    const user = result.rows[0];

    if (!user || !user.usuario_activo) {
      return res.status(401).render('login', {
        title: 'Iniciar sesión — Cotizaciones Ya!',
        error: 'Correo o contraseña incorrectos.',
        email,
      });
    }

    if (user.rol !== 'admin' && !user.empresa_activa) {
      return res.status(403).render('login', {
        title: 'Iniciar sesión — Cotizaciones Ya!',
        error: 'La empresa asociada a esta cuenta se encuentra inactiva.',
        email,
      });
    }

    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) {
      return res.status(401).render('login', {
        title: 'Iniciar sesión — Cotizaciones Ya!',
        error: 'Correo o contraseña incorrectos.',
        email,
      });
    }

    return req.session.regenerate((regenErr) => {
      if (regenErr) return next(regenErr);

      req.session.user = {
        id: user.id,
        nombre: user.nombre,
        email: user.email,
        rol: user.rol,
        empresa_id: user.empresa_id,
        empresa_nombre: user.empresa_nombre || null,
      };

      return req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        return res.redirect(user.rol === 'admin' ? '/admin' : '/dashboard');
      });
    });
  } catch (err) {
    return next(err);
  }
});

// POST /logout
router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('connect.sid');
    return res.redirect('/login');
  });
});

export default router;