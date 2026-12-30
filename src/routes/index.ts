import { Router } from 'express';
import { healthRouter } from './health.routes';
import { authRouter } from './auth.routes';
import { orgRouter } from './organization.routes';
import { orderRouter } from './order.routes';
import { courierRouter } from './courier.routes';
import { shipmentRouter } from './shipment.routes';
import { trackingRouter, webhookRouter } from './tracking.routes';
import { ndrRouter, returnRouter, walletRouter } from './wallet.routes';
import { adminRouter, dashboardRouter } from './dashboard.routes';
import { barcodeRouter } from './barcode.routes';

export const apiRouter = Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/organizations', orgRouter);
apiRouter.use('/dashboard', dashboardRouter);
apiRouter.use('/orders', orderRouter);
apiRouter.use('/couriers', courierRouter);
apiRouter.use('/shipments', shipmentRouter);
apiRouter.use('/tracking', trackingRouter);
apiRouter.use('/webhooks', webhookRouter);
apiRouter.use('/wallet', walletRouter);
apiRouter.use('/ndr', ndrRouter);
apiRouter.use('/returns', returnRouter);
apiRouter.use('/admin/barcodes', barcodeRouter);
apiRouter.use('/admin', adminRouter);
