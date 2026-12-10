import { Router } from 'express';
import {
  renderItemsPage,
  createItem,
  editItem,
  approveItem,
  toggleBlockItem,
  deleteItem,
} from './items.controller.js';

const router = Router();

function requireAuth(req, res, next) {
  if (!req.session?.user) {
    return res.redirect('/login');
  }
  return next();
}

router.get('/global', requireAuth, renderItemsPage);
router.get('/:empresa', requireAuth, renderItemsPage);

router.post('/:scope/add', requireAuth, createItem);
router.post('/:scope/:id/approve', requireAuth, approveItem);
router.post('/:scope/:id/toggle-block', requireAuth, toggleBlockItem);
router.post('/:scope/:id/delete', requireAuth, deleteItem);
router.post('/:scope/:id/edit', requireAuth, editItem);
export default router;