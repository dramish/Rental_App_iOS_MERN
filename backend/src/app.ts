import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import pinoHttp from 'pino-http';
import mongoose from 'mongoose';
import { logger } from './config/logger';
import { requestId } from './middleware/requestId';
import { metricsHandler, metricsMiddleware } from './middleware/metrics';
import { errorHandler, notFound } from './middleware/errorHandler';
import { authRouter } from './modules/auth/auth.routes';
import { skuRouter } from './modules/skus/sku.routes';
import { shopRouter } from './modules/shops/shop.routes';
import { orderRouter } from './modules/orders/order.routes';
import { driverRouter, taskRouter } from './modules/drivers/driver.routes';
import { trackingRouter } from './modules/tracking/tracking.routes';
import { deviceRouter } from './modules/notifications/notification.routes';
import { devPaymentsRouter, webhookHandler } from './modules/payments/payments.routes';
import { listingRouter } from './modules/listings/listing.routes';
import { DRAFT_BODY_LIMIT } from './modules/listings/listing.schemas';
import { requireAuth, requireRole } from './middleware/auth';

export interface AppDeps {
  /** Extra readiness checks (e.g. redis ping). Mongo is always checked. */
  extraReadiness?: () => Promise<boolean>;
}

export function createApp(deps: AppDeps = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.use(pinoHttp({ logger, genReqId: (req) => (req as express.Request).requestId }));
  app.use(helmet());
  app.use(cors());
  // Webhooks need the raw bytes for signature verification, so they are mounted before express.json().
  app.post('/v1/payments/webhook', express.raw({ type: '*/*', limit: '1mb' }), webhookHandler);
  // The AI draft route carries photos (base64), so it gets a bigger JSON limit. Auth runs BEFORE the
  // big parser, so an anonymous client cannot make us buffer 8 MB. express.json() skips a body that is
  // already parsed, so the global 100kb parser below does not apply to this path.
  app.use('/v1/listings/draft', requireAuth, requireRole('shop'), express.json({ limit: DRAFT_BODY_LIMIT }));
  app.use(express.json({ limit: '100kb' }));
  app.use(metricsMiddleware);

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/ready', async (_req, res) => {
    const mongoOk = mongoose.connection.readyState === 1;
    const extraOk = deps.extraReadiness ? await deps.extraReadiness().catch(() => false) : true;
    res.status(mongoOk && extraOk ? 200 : 503).json({ mongo: mongoOk, extra: extraOk });
  });
  app.get('/metrics', metricsHandler);

  const v1 = express.Router();
  v1.use('/auth', authRouter);
  v1.use('/skus', skuRouter);
  v1.use('/listings', listingRouter);
  v1.use('/shops', shopRouter);
  v1.use('/orders', orderRouter);
  v1.use('/drivers', driverRouter);
  v1.use('/drivers', trackingRouter);
  v1.use('/tasks', taskRouter);
  v1.use('/devices', deviceRouter);
  v1.use('/dev/payments', devPaymentsRouter);
  app.use('/v1', v1);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
