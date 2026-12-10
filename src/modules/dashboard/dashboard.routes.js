import { Router } from 'express';
import { pool } from '../../../db/pool.js';
import { logoutUser } from './dashboard.controller.js';

const router = Router();

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect('/login');
  }
  return next();
}

router.get('/dashboard/resume', requireAuth, async (req, res, next) => {
  const sessionUser = req.session.user;
  const rol = String(sessionUser.rol || '').toLowerCase();
  const isSuperuser = rol === 'superusuario' || rol === 'admin';
  const empresaId = sessionUser.empresa_id;

  try {
    // 1. Productos y servicios en catálogo activo vía item_company
    // Si un producto o servicio sale del catálogo (activo = FALSE), no se incluye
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

    // 2. Actividad del Mes: cotizaciones realizadas en el último mes
    // Ajusta 'creado_en' si tu tabla cotizaciones usa otro nombre de columna de fecha
    let actividadMes = 0;
    try {
      if (isSuperuser) {
        const quotesRes = await pool.query(`
          SELECT COUNT(*) AS total
          FROM cotizaciones
          WHERE creado_en >= NOW() - INTERVAL '1 month'
        `);
        actividadMes = Number(quotesRes.rows[0]?.total || 0);
      } else {
        const quotesRes = await pool.query(
          `
          SELECT COUNT(*) AS total
          FROM cotizaciones
          WHERE empresa_id = $1
            AND creado_en >= NOW() - INTERVAL '1 month'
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
});

router.post('/logout', logoutUser);
router.get('/logout', logoutUser);
export default router;