import { Router } from 'express';
import {
  renderQuotersModule,
  createQuoter,
  toggleQuoterStatus,
  deleteQuoter,
} from './quoters.controller.js';

const router = Router();

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect('/login');
  }
  return next();
}

function requireQuoterManagerRole(req, res, next) {
  const rol = String(req.session?.user?.rol || '').toLowerCase().trim();
  const allowedRoles = ['regente', 'admin', 'superusuario', 'administrador'];

  if (!allowedRoles.includes(rol)) {
    return res.status(403).redirect('/dashboard/resume');
  }

  return next();
}

// Vista principal de gestión de cotizadores (Regente / Administrador)
router.get('/dashboard', requireAuth, requireQuoterManagerRole, renderQuotersModule);

// Crear nuevo cotizador (empresa fija en sesión para Regente; empresa seleccionada para Admin)
router.post('/', requireAuth, requireQuoterManagerRole, createQuoter);

// Activar / desactivar o eliminar cotizador (opcional, según tus acciones en la vista)
router.post('/:id/toggle', requireAuth, requireQuoterManagerRole, toggleQuoterStatus);
router.post('/:id/delete', requireAuth, requireQuoterManagerRole, deleteQuoter);

export default router;