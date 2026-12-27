import { Router } from 'express';
import { requireAuth, requirePermission, requireSuperAdmin } from '../middleware/auth';
import { sendSuccess } from '../common/response';
import { getSellerDashboard, getSuperAdminOverview } from '../services/dashboard.service';
import { Organization } from '../models/Organization';
import { Errors } from '../common/errors';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get('/', requirePermission('dashboard:read'), async (req, res, next) => {
  try {
    const data = await getSellerDashboard(req.auth!.organizationId);
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

export const adminRouter = Router();
adminRouter.use(requireAuth, requireSuperAdmin);

adminRouter.get('/overview', async (_req, res, next) => {
  try {
    const data = await getSuperAdminOverview();
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/organizations/:id/status', async (req, res, next) => {
  try {
    const status = String(req.body.status || '');
    if (!['active', 'suspended', 'pending_kyc'].includes(status)) {
      throw Errors.badRequest('Invalid organization status');
    }
    const org = await Organization.findByIdAndUpdate(
      req.params.id,
      { $set: { status } },
      { new: true },
    ).lean();
    if (!org) throw Errors.notFound('Organization');
    sendSuccess(res, org);
  } catch (err) {
    next(err);
  }
});
