import { pool } from '../../../db/pool.js';

export async function renderDashboardResume(req, res, next) {
  const sessionUser = req.session.user;
  const rol = String(sessionUser.rol || '').toLowerCase().trim();
  const isSuperuser = rol === 'superusuario' || rol === 'admin';
  const empresaId = sessionUser.empresa_id;

  try {
    // 1. Productos y servicios en catálogo activo vía item_company
    let productosServicios = 0;

    if (isSuperuser) {
      const itemsRes = await pool.query(`
        SELECT COUNT(*) AS total
        FROM item_company ic
        LEFT JOIN producto p
          ON ic.tipo_item = 'producto' AND p.item_id = ic.item_id
        LEFT JOIN servicio s
          ON ic.tipo_item = 'servicio' AND s.item_id = ic.item_id
        WHERE (ic.tipo_item = 'producto' AND COALESCE(p.activo, FALSE) = TRUE)
           OR (ic.tipo_item = 'servicio' AND COALESCE(s.activo, FALSE) = TRUE)
      `);
      productosServicios = Number(itemsRes.rows[0]?.total || 0);
    } else {
      const itemsRes = await pool.query(
        `
        SELECT COUNT(*) AS total
        FROM item_company ic
        LEFT JOIN producto p
          ON ic.tipo_item = 'producto' AND p.item_id = ic.item_id
        LEFT JOIN servicio s
          ON ic.tipo_item = 'servicio' AND s.item_id = ic.item_id
        WHERE ic.empresa_id = $1
          AND (
            (ic.tipo_item = 'producto' AND COALESCE(p.activo, FALSE) = TRUE)
            OR (ic.tipo_item = 'servicio' AND COALESCE(s.activo, FALSE) = TRUE)
          )
        `,
        [empresaId]
      );
      productosServicios = Number(itemsRes.rows[0]?.total || 0);
    }

    // 2. Actividad del Mes: cotizaciones realizadas en el mes en curso
    let actividadMes = 0;
    try {
      if (isSuperuser) {
        const quotesRes = await pool.query(`
          SELECT COUNT(*)::int AS total
          FROM cotizaciones
          WHERE fecha_emision >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
            AND fecha_emision <  DATE_TRUNC('month', CURRENT_TIMESTAMP) + INTERVAL '1 month'
        `);
        actividadMes = Number(quotesRes.rows[0]?.total || 0);
      } else if (rol === 'cotizador') {
        const userId = Number(sessionUser.userId);
        return res.send({
          rol,
          empresaId,
          userId,
          keys: Object.keys(sessionUser || {}),
          sessionUser,
        });
        const quotesRes = await pool.query(
          `
          SELECT COUNT(*)::int AS total
          FROM cotizaciones
          WHERE empresa_id = $1
            AND creado_por = $2
            AND fecha_emision >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
            AND fecha_emision <  DATE_TRUNC('month', CURRENT_TIMESTAMP) + INTERVAL '1 month'
          `,
          [empresaId, userId]
        );

        actividadMes = Number(quotesRes.rows[0]?.total || 0);
      } else {
        const quotesRes = await pool.query(
          `
          SELECT COUNT(*)::int AS total
          FROM cotizaciones
          WHERE empresa_id = $1
            AND fecha_emision >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
            AND fecha_emision <  DATE_TRUNC('month', CURRENT_TIMESTAMP) + INTERVAL '1 month'
          `,
          [empresaId]
        );
        actividadMes = Number(quotesRes.rows[0]?.total || 0);
      }
    } catch (quoteErr) {
      console.warn('No se pudo consultar cotizaciones para Actividad del Mes:', quoteErr.message);
      actividadMes = 0;
    }

    // 3. Promociones activas: módulo aún no creado ("Próximamente")
    const promocionesActivas = 0;

    // 4. Empresas Registradas: visible/calculado solo para superusuario
    let empresasRegistradas = 0;
    if (isSuperuser) {
      const companiesRes = await pool.query(`
        SELECT COUNT(*) AS total
        FROM empresas
      `);
      empresasRegistradas = Number(companiesRes.rows[0]?.total || 0);
    }

    return res.render('dashboard', {
      title: isSuperuser
        ? 'Panel general del sistema | Cotizaciones Ya!'
        : 'Panel empresarial | Cotizaciones Ya!',
      user: sessionUser,
      estado: 'Activo',
      stats: {
        productosServicios,
        actividadMes,
        promocionesActivas,
        empresasRegistradas,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export function logoutUser(req, res, next) {
  if (!req.session) {
    res.clearCookie('connect.sid');
    return res.redirect('/login');
  }

  req.session.destroy((err) => {
    if (err) {
      return next(err);
    }
    res.clearCookie('connect.sid');
    return res.redirect('/login');
  });
}