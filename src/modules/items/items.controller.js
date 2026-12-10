import { pool } from './../../../db/pool.js';

function isAdminRole(rol) {
  const r = String(rol || '').toLowerCase();
  return r === 'superusuario' || r === 'admin';
}

function normalizeSlug(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

async function resolveDefaultCategoriaId(db) {
  let catRes = await db.query(
    `SELECT id FROM categorias
     WHERE es_sistema = TRUE OR LOWER(TRIM(titulo)) = 'fee free'
     ORDER BY id ASC LIMIT 1`
  );
  if (!catRes.rows[0]) {
    catRes = await db.query('SELECT id FROM categorias ORDER BY id ASC LIMIT 1');
  }
  return catRes.rows[0]?.id ?? null;
}

async function fetchItems({ isSuperuser, empresaId, search = '', tipo = '', empresaFiltro = '' }) {
  const baseQuery = `
    SELECT
      ic.item_id AS id,
      ic.empresa_id,
      e.nombre AS empresa,
      CASE
        WHEN LOWER(ic.tipo_item) = 'servicio' THEN 'Servicio'
        ELSE 'Producto'
      END AS tipo,
      COALESCE(p.nombre, s.nombre) AS nombre,
      COALESCE(p.marca, '-') AS marca,
      COALESCE(p.fabricante, '-') AS fabricante,
      COALESCE(p.descripcion, s.descripcion, '') AS descripcion,
      COALESCE(p.precio_unitario, s.precio_unitario, 0) AS precio,
      COALESCE(p.estado_aprobacion, s.estado_aprobacion, 'aprobado') AS estado_aprobacion,
      COALESCE(p.activo, s.activo, TRUE) AS activo
    FROM item_company ic
    JOIN empresas e ON e.id = ic.empresa_id
    LEFT JOIN producto p ON ic.tipo_item = 'producto' AND p.item_id = ic.item_id
    LEFT JOIN servicio s ON ic.tipo_item = 'servicio' AND s.item_id = ic.item_id
  `;

  const conditions = [];
  const params = [];

  if (!isSuperuser) {
    params.push(empresaId);
    conditions.push(`ic.empresa_id = $${params.length}`);
  } else if (empresaFiltro && empresaFiltro.toLowerCase() !== 'todas') {
    params.push(empresaFiltro);
    conditions.push(`LOWER(e.nombre) = LOWER($${params.length})`);
  }

  const tipoNorm = String(tipo || '').trim().toLowerCase();
  if (tipoNorm === 'producto' || tipoNorm === 'servicio') {
    params.push(tipoNorm);
    conditions.push(`LOWER(ic.tipo_item) = $${params.length}`);
  }

  const q = String(search || '').trim();
  if (q) {
    params.push(`%${q}%`);
    const idx = params.length;
    conditions.push(`(
      COALESCE(p.nombre, s.nombre, '') ILIKE $${idx}
      OR COALESCE(p.marca, '') ILIKE $${idx}
      OR COALESCE(p.fabricante, '') ILIKE $${idx}
      OR COALESCE(p.descripcion, s.descripcion, '') ILIKE $${idx}
    )`);
  }

  const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
  const res = await pool.query(`${baseQuery}${whereClause} ORDER BY ic.item_id DESC`, params);
  return res.rows;
}

export async function renderItemsPage(req, res, next) {
  try {
    const sessionUser = req.session.user;
    const isSuperuser = isAdminRole(sessionUser.rol);
    const paramEmpresa = req.params.empresa;
    const search = String(req.query.q || req.query.search || '').trim();
    const tipo = String(req.query.tipo || '').trim();
    const empresaFiltro = String(req.query.empresa || '').trim();

    if (isSuperuser && paramEmpresa && paramEmpresa.toLowerCase() !== 'global') {
      return res.redirect('/items/global');
    }

    if (!isSuperuser && (!paramEmpresa || paramEmpresa.toLowerCase() === 'global')) {
      const slug = normalizeSlug(sessionUser.empresa_nombre) || `empresa-${sessionUser.empresa_id}`;
      return res.redirect(`/items/${slug}`);
    }

    const items = await fetchItems({
      isSuperuser,
      empresaId: sessionUser.empresa_id,
      search,
      tipo,
      empresaFiltro,
    });

    let empresas = [];
    if (isSuperuser) {
      const empRes = await pool.query('SELECT nombre FROM empresas ORDER BY nombre ASC');
      empresas = empRes.rows.map((r) => r.nombre);
    }

    const catRes = await pool.query(`
      SELECT id, titulo, es_sistema
      FROM categorias
      ORDER BY
        CASE WHEN es_sistema = TRUE OR LOWER(TRIM(titulo)) = 'fee free' THEN 0 ELSE 1 END,
        titulo ASC
    `);
    const categorias = catRes.rows;

    const actionBase = isSuperuser
      ? '/items/global'
      : `/items/${encodeURIComponent(paramEmpresa)}`;

    return res.render('items', {
      title: isSuperuser
        ? 'Catálogo global | Cotizaciones Ya!'
        : 'Mis productos y servicios | Cotizaciones Ya!',
      user: sessionUser,
      empresaNombre: sessionUser.empresa_nombre || '',
      actionBase,
      items,
      empresas,
      categorias,
    });
  } catch (err) {
    return next(err);
  }
}

export async function createItem(req, res, next) {
  const client = await pool.connect();
  try {
    const sessionUser = req.session.user;
    const isSuperuser = isAdminRole(sessionUser.rol);
    const rol = String(sessionUser.rol || '').toLowerCase();

    if (rol !== 'cotizador') {
      return res.status(403).send('Solo el cotizador puede agregar productos o servicios.');
    }

    const tipo = String(req.body.tipo || '').toLowerCase() === 'servicio' ? 'servicio' : 'producto';
    const nombre = String(req.body.nombre || '').trim();
    const marca = String(req.body.marca || '').trim();
    const fabricante = String(req.body.fabricante || '').trim();
    const descripcion = String(req.body.descripcion || '').trim();
    const precio = Number(req.body.precio);

    if (!nombre || Number.isNaN(precio) || precio < 0) {
      return res.status(400).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    const empresaId = sessionUser.empresa_id;
    const estadoAprobacion = 'pendiente_creacion';

    await client.query('BEGIN');

    const defaultCatId = await resolveDefaultCategoriaId(client);
    const requestedCatId = req.body.categoria_id ? Number(req.body.categoria_id) : null;
    let categoriaId =
      requestedCatId && Number.isInteger(requestedCatId) && requestedCatId > 0
        ? requestedCatId
        : defaultCatId;

    if (categoriaId) {
      const existsCat = await client.query('SELECT id FROM categorias WHERE id = $1', [categoriaId]);
      if (!existsCat.rows[0]) {
        categoriaId = defaultCatId;
      }
    }

    if (!categoriaId) {
      throw new Error('No existe una categoría por defecto configurada en la base de datos.');
    }

    const icRes = await client.query(
      `INSERT INTO item_company (empresa_id, tipo_item)
       VALUES ($1, $2)
       RETURNING item_id`,
      [empresaId, tipo]
    );
    const itemId = icRes.rows[0].item_id;

    if (tipo === 'producto') {
      await client.query(
        `INSERT INTO producto (
           item_id, categoria_id, creado_por, revisado_por,
           nombre, marca, fabricante, descripcion, precio_unitario,
           estado_aprobacion, activo
         )
         VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, FALSE)`,
        [
          itemId,
          categoriaId,
          sessionUser.id,
          nombre,
          marca,
          fabricante,
          descripcion,
          Number(precio.toFixed(2)),
          estadoAprobacion,
        ]
      );
    } else {
      await client.query(
        `INSERT INTO servicio (
           item_id, categoria_id, creado_por, revisado_por,
           nombre, descripcion, precio_unitario,
           estado_aprobacion, activo
         )
         VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, FALSE)`,
        [
          itemId,
          categoriaId,
          sessionUser.id,
          nombre,
          descripcion,
          Number(precio.toFixed(2)),
          estadoAprobacion,
        ]
      );
    }

    await client.query('COMMIT');
    return res.redirect(
      req.get('Referrer') ||
        (isSuperuser ? '/items/global' : `/items/${normalizeSlug(sessionUser.empresa_nombre)}`)
    );
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
}

export async function editItem(req, res, next) {
  try {
    const sessionUser = req.session.user;
    const rol = String(sessionUser.rol || '').toLowerCase();
    if (rol !== 'regente' && rol !== 'cotizador' && !isAdminRole(rol)) {
      return res.status(403).send('No autorizado para editar ítems.');
    }

    const itemId = Number(req.params.id);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(400).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    const icRes = await pool.query(
      'SELECT empresa_id, tipo_item FROM item_company WHERE item_id = $1',
      [itemId]
    );
    const ic = icRes.rows[0];
    if (!ic) {
      return res.status(404).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    if (!isAdminRole(rol) && ic.empresa_id !== sessionUser.empresa_id) {
      return res.status(403).send('No puedes editar ítems de otra empresa.');
    }

    const nombre = String(req.body.nombre || '').trim();
    const marca = String(req.body.marca || '').trim();
    const fabricante = String(req.body.fabricante || '').trim();
    const precio = Number(req.body.precio);

    if (!nombre || Number.isNaN(precio) || precio < 0) {
      return res.status(400).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    const nextEstado = rol === 'cotizador' ? 'pendiente_creacion' : 'aprobado';
    const nextRevisor = rol === 'cotizador' ? null : sessionUser.id;

    if (ic.tipo_item === 'servicio') {
      await pool.query(
        `UPDATE servicio
         SET nombre = $1, precio_unitario = $2, estado_aprobacion = $3, revisado_por = $4
         WHERE item_id = $5`,
        [nombre, Number(precio.toFixed(2)), nextEstado, nextRevisor, itemId]
      );
    } else {
      await pool.query(
        `UPDATE producto
         SET nombre = $1, marca = $2, fabricante = $3, precio_unitario = $4, estado_aprobacion = $5, revisado_por = $6
         WHERE item_id = $7`,
        [nombre, marca, fabricante, Number(precio.toFixed(2)), nextEstado, nextRevisor, itemId]
      );
    }

    return res.redirect(req.get('Referrer') || '/dashboard/resume');
  } catch (err) {
    return next(err);
  }
}

export async function approveItem(req, res, next) {
  const client = await pool.connect();
  try {
    const sessionUser = req.session.user;
    const rol = String(sessionUser.rol || '').toLowerCase();
    if (rol !== 'regente' && !isAdminRole(rol)) {
      return res.status(403).send('No autorizado para resolver solicitudes de ítems.');
    }

    const itemId = Number(req.params.id);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(400).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    const icRes = await client.query(
      'SELECT empresa_id, tipo_item FROM item_company WHERE item_id = $1',
      [itemId]
    );
    const ic = icRes.rows[0];
    if (!ic) {
      return res.status(404).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    if (!isAdminRole(rol) && ic.empresa_id !== sessionUser.empresa_id) {
      return res.status(403).send('No puedes gestionar ítems de otra empresa.');
    }

    const tableName = ic.tipo_item === 'servicio' ? 'servicio' : 'producto';
    const itemRes = await client.query(
      `SELECT estado_aprobacion FROM ${tableName} WHERE item_id = $1`,
      [itemId]
    );
    const estadoActual = String(itemRes.rows[0]?.estado_aprobacion || '').toLowerCase().trim();

    await client.query('BEGIN');

    if (estadoActual === 'pendiente_eliminacion') {
      await client.query(
        `UPDATE ${tableName}
         SET estado_aprobacion = 'aprobado', activo = TRUE, revisado_por = $1
         WHERE item_id = $2`,
        [sessionUser.id, itemId]
      );
    } else {
      await client.query(
        `UPDATE ${tableName}
         SET estado_aprobacion = 'aprobado', revisado_por = $1
         WHERE item_id = $2`,
        [sessionUser.id, itemId]
      );
    }

    await client.query('COMMIT');
    return res.redirect(req.get('Referrer') || '/dashboard/resume');
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
}

export async function toggleBlockItem(req, res, next) {
  try {
    const sessionUser = req.session.user;
    const rol = String(sessionUser.rol || '').toLowerCase();
    const isSuperuser = isAdminRole(rol);
    const isRegente = rol === 'regente';

    if (!isSuperuser && !isRegente) {
      return res.status(403).send('No autorizado para cambiar disponibilidad de ítems.');
    }

    const itemId = Number(req.params.id);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(400).redirect(
        req.get('Referrer') ||
          (isSuperuser ? '/items/global' : `/items/${normalizeSlug(sessionUser.empresa_nombre)}`)
      );
    }

    const icRes = await pool.query(
      'SELECT empresa_id, tipo_item FROM item_company WHERE item_id = $1',
      [itemId]
    );
    const ic = icRes.rows[0];
    if (!ic) {
      return res.status(404).redirect(
        req.get('Referrer') ||
          (isSuperuser ? '/items/global' : `/items/${normalizeSlug(sessionUser.empresa_nombre)}`)
      );
    }

    if (!isSuperuser && ic.empresa_id !== sessionUser.empresa_id) {
      return res.status(403).send('No puedes modificar ítems de otra empresa.');
    }

    const nuevoActivo = String(req.body.activo) === 'true';

    if (ic.tipo_item === 'servicio') {
      await pool.query(
        `UPDATE servicio SET activo = $1, revisado_por = $2 WHERE item_id = $3`,
        [nuevoActivo, sessionUser.id, itemId]
      );
    } else {
      await pool.query(
        `UPDATE producto SET activo = $1, revisado_por = $2 WHERE item_id = $3`,
        [nuevoActivo, sessionUser.id, itemId]
      );
    }

    return res.redirect(
      req.get('Referrer') ||
        (isSuperuser ? '/items/global' : `/items/${normalizeSlug(sessionUser.empresa_nombre)}`)
    );
  } catch (err) {
    return next(err);
  }
}

export async function deleteItem(req, res, next) {
  const client = await pool.connect();
  try {
    const sessionUser = req.session.user;
    const rol = String(sessionUser.rol || '').toLowerCase();
    const isSuperuser = isAdminRole(rol);
    const isRegente = rol === 'regente';
    const itemId = Number(req.params.id);

    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(400).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    const icRes = await client.query(
      'SELECT empresa_id, tipo_item FROM item_company WHERE item_id = $1',
      [itemId]
    );
    const ic = icRes.rows[0];
    if (!ic) {
      return res.status(404).redirect(req.get('Referrer') || '/dashboard/resume');
    }

    if (!isSuperuser && ic.empresa_id !== sessionUser.empresa_id) {
      return res.status(403).send('No puedes gestionar ítems de otra empresa.');
    }

    const tableName = ic.tipo_item === 'servicio' ? 'servicio' : 'producto';

    await client.query('BEGIN');

    // Si es cotizador (no regente ni admin), solicita eliminación: pasa a pendiente_eliminacion y activo = false
    if (!isRegente && !isSuperuser) {
      await client.query(
        `UPDATE ${tableName}
         SET estado_aprobacion = 'pendiente_eliminacion', activo = FALSE
         WHERE item_id = $1`,
        [itemId]
      );
    } else {
      // Regente o admin: desincorpora / elimina definitivamente
      await client.query(`DELETE FROM ${tableName} WHERE item_id = $1`, [itemId]);
      await client.query('DELETE FROM item_company WHERE item_id = $1', [itemId]);
    }

    await client.query('COMMIT');

    return res.redirect(
      req.get('Referrer') ||
        (isSuperuser ? '/items/global' : `/items/${normalizeSlug(sessionUser.empresa_nombre)}`)
    );
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
}