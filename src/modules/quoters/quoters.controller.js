import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../../../db/pool.js';

function getRoleFlags(sessionUser = {}) {
  const rol = String(sessionUser.rol || '').toLowerCase().trim();
  const isRegente = rol === 'regente';
  const isAdmin =
    rol === 'admin' || rol === 'superusuario' || rol === 'administrador';
  return { rol, isRegente, isAdmin };
}

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export async function renderQuotersModule(req, res, next) {
  try {
    const currentUser = req.session.user;
    const { isRegente, isAdmin } = getRoleFlags(currentUser);

    let companies = [];
    let selectedCompanyId = null;

    if (isRegente) {
      selectedCompanyId = parsePositiveInt(currentUser.empresa_id);
      if (!selectedCompanyId) {
        return res
          .status(400)
          .send('El usuario regente no tiene una empresa asignada.');
      }
    } else if (isAdmin) {
      const companiesRes = await pool.query(
        `SELECT id, nombre
         FROM empresas
         ORDER BY nombre ASC`
      );
      companies = companiesRes.rows;

      const requestedCompanyId = parsePositiveInt(req.query.empresa_id);
      if (
        requestedCompanyId &&
        companies.some((c) => Number(c.id) === requestedCompanyId)
      ) {
        selectedCompanyId = requestedCompanyId;
      }
    }

    let quoters = [];
    if (selectedCompanyId) {
      const quotersRes = await pool.query(
        `SELECT u.id, u.nombre, u.email, u.empresa_id, u.rol, u.activo, e.nombre AS empresa_nombre
         FROM usuarios u
         LEFT JOIN empresas e ON e.id = u.empresa_id
         WHERE u.empresa_id = $1
           AND LOWER(TRIM(u.rol)) = 'cotizador'
         ORDER BY u.id DESC`,
        [selectedCompanyId]
      );
      quoters = quotersRes.rows;
    } else if (isAdmin) {
      const allQuotersRes = await pool.query(
        `SELECT u.id, u.nombre, u.email, u.empresa_id, u.rol, u.activo, e.nombre AS empresa_nombre
         FROM usuarios u
         LEFT JOIN empresas e ON e.id = u.empresa_id
         WHERE LOWER(TRIM(u.rol)) = 'cotizador'
         ORDER BY u.id DESC`
      );
      quoters = allQuotersRes.rows;
    }

    return res.render('quoters', {
      title: 'Gestión de cotizadores | Cotizaciones Ya!',
      user: currentUser,
      isRegente,
      isAdmin,
      companies,
      selectedCompanyId,
      quoters,
      errorMessage: req.query.error || null,
      successMessage: req.query.success || null,
    });
  } catch (err) {
    return next(err);
  }
}

export async function createQuoter(req, res, next) {
  try {
    const currentUser = req.session.user;
    const { isRegente, isAdmin } = getRoleFlags(currentUser);

    const empresaId = isRegente
      ? parsePositiveInt(currentUser.empresa_id)
      : parsePositiveInt(req.body.empresa_id);

    if (!empresaId) {
      const redirectUrl = isAdmin
        ? '/dashboard/cotizadores?error=Selecciona+una+empresa+valida'
        : '/dashboard/cotizadores?error=Empresa+no+valida';
      return res.status(400).redirect(redirectUrl);
    }

    const nombre = String(req.body.nombre || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const rawPassword = String(req.body.password || '').trim();

    if (!nombre || !email) {
      return res
        .status(400)
        .redirect(
          `/dashboard/cotizadoress?empresa_id=${empresaId}&error=Nombre+y+correo+son+obligatorios`
        );
    }

    const existingEmailRes = await pool.query(
      `SELECT id FROM usuarios WHERE LOWER(TRIM(email)) = $1 LIMIT 1`,
      [email]
    );
    if (existingEmailRes.rows.length > 0) {
      return res
        .status(409)
        .redirect(
          `/dashboard/cotizadoress?empresa_id=${empresaId}&error=Ya+existe+un+usuario+con+ese+correo`
        );
    }

    const plainPassword =
      rawPassword || crypto.randomBytes(9).toString('base64url');
    const passwordHash = await bcrypt.hash(plainPassword, 10);

    await pool.query(
      `INSERT INTO usuarios (nombre, email, password_hash, rol, empresa_id, activo)
       VALUES ($1, $2, $3, 'cotizador', $4, TRUE)`,
      [nombre, email, passwordHash, empresaId]
    );

    return res
      .status(201)
      .redirect(
        `/dashboard/cotizadoress?empresa_id=${empresaId}&success=Cotizador+registrado+correctamente`
      );
  } catch (err) {
    return next(err);
  }
}

export async function toggleQuoterStatus(req, res, next) {
  try {
    const currentUser = req.session.user;
    const { isRegente, isAdmin } = getRoleFlags(currentUser);
    const quoterId = parsePositiveInt(req.params.id);

    if (!quoterId) {
      return res.status(400).redirect('/dashboard/cotizadoress?error=ID+invalido');
    }

    const quoterRes = await pool.query(
      `SELECT id, empresa_id, activo
       FROM usuarios
       WHERE id = $1 AND LOWER(TRIM(rol)) = 'cotizador'
       LIMIT 1`,
      [quoterId]
    );
    const quoter = quoterRes.rows[0];

    if (!quoter) {
      return res
        .status(404)
        .redirect('/dashboard/cotizadoress?error=Cotizador+no+encontrado');
    }

    if (isRegente && Number(quoter.empresa_id) !== Number(currentUser.empresa_id)) {
      return res
        .status(403)
        .redirect('/dashboard/cotizadoress?error=No+autorizado+para+otra+empresa');
    }

    if (!isRegente && !isAdmin) {
      return res.status(403).redirect('/dashboard/resume');
    }

    const nextStatus = !Boolean(quoter.activo);
    await pool.query(
      `UPDATE usuarios SET activo = $1 WHERE id = $2`,
      [nextStatus, quoterId]
    );

    return res.redirect(
      `/dashboard/cotizadoress?empresa_id=${quoter.empresa_id}&success=Estado+actualizado`
    );
  } catch (err) {
    return next(err);
  }
}

export async function deleteQuoter(req, res, next) {
  try {
    const currentUser = req.session.user;
    const { isRegente, isAdmin } = getRoleFlags(currentUser);
    const quoterId = parsePositiveInt(req.params.id);

    if (!quoterId) {
      return res.status(400).redirect('/dashboard/cotizadoress?error=ID+invalido');
    }

    const quoterRes = await pool.query(
      `SELECT id, empresa_id
       FROM usuarios
       WHERE id = $1 AND LOWER(TRIM(rol)) = 'cotizador'
       LIMIT 1`,
      [quoterId]
    );
    const quoter = quoterRes.rows[0];

    if (!quoter) {
      return res
        .status(404)
        .redirect('/dashboard/cotizadoress?error=Cotizador+no+encontrado');
    }

    if (isRegente && Number(quoter.empresa_id) !== Number(currentUser.empresa_id)) {
      return res
        .status(403)
        .redirect('/dashboard/cotizadoress?error=No+autorizado+para+otra+empresa');
    }

    if (!isRegente && !isAdmin) {
      return res.status(403).redirect('/dashboard/resume');
    }

    await pool.query(`DELETE FROM usuarios WHERE id = $1`, [quoterId]);

    return res.redirect(
      `/dashboard/cotizadoress?empresa_id=${quoter.empresa_id}&success=Cotizador+eliminado`
    );
  } catch (err) {
      return res.status(500).send({
      message: err.message,
      code: err.code,
      detail: err.detail,
    });
  }
}
