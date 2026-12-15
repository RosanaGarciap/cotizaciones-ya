import { Router } from 'express';
import {
  renderQuoterManagement,
  createAndGeneratePdf
} from './quotermg.controller.js';

const router = Router();

function requireSession(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect('/login');
  }
  return next();
}

function requireCotizador(req, res, next) {
  const rol = String(req.session?.user?.rol || '').toLowerCase().trim();
  if (rol !== 'cotizador') {
    return res.status(403).redirect('/dashboard/resume');
  }
  return next();
}

router.use(requireSession, requireCotizador);

// Soporta tanto montaje en /dashboard/cotizaciones como en /cotizaciones
router.get('/', renderQuoterManagement);
router.post('/', createAndGeneratePdf);

router.get('/cotizaciones', renderQuoterManagement);
router.post('/cotizaciones', createAndGeneratePdf);

export default router;