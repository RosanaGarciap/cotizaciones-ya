import { Router } from 'express';
import { renderDashboardResume, logoutUser } from './dashboard.controller.js';

const router = Router();

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect('/login');
  }
  return next();
}

router.get('/dashboard/resume', requireAuth, renderDashboardResume);
router.post('/logout', logoutUser);
router.get('/logout', logoutUser);

export default router;