import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import authRoutes from './auth.routes.js';
import companiesRoutes from './companies.routes.js';
import usersRoutes from './users.routes.js';
import categoriesRoutes from './categories.routes.js';
import catalogRoutes from './catalog.routes.js';
import quotesRoutes from './quotes.routes.js';

const router = Router();

// Public authentication and health check routes
router.use(authRoutes);

// Protected dashboard route
router.get('/dashboard', requireAuth, (req, res) => {
  console.log(`[Cotizaciones Ya!] Dashboard accessed by user ID ${req.session.user.id}`);
  res.render('dashboard', { user: req.session.user });
});

// Protected domain modules
router.use('/companies', requireAuth, companiesRoutes);
router.use('/users', requireAuth, usersRoutes);
router.use('/categories', requireAuth, categoriesRoutes);
router.use('/catalog', requireAuth, catalogRoutes);
router.use('/quotes', requireAuth, quotesRoutes);

export default router;