import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { openApiSpec } from './docs/openapi.js';
import { errorHandler } from './utils/errors.js';
import authRoutes from './routes/auth.js';
import orderRoutes from './routes/orders.js';
import riderRoutes from './routes/riders.js';
import paymentRoutes from './routes/payments.js';
import trackingRoutes from './routes/tracking.js';
import supportRoutes from './routes/support.js';
import evalRoutes from './routes/eval.js';

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(
    rateLimit({
      windowMs: 60 * 1000,
      max: 10000,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  app.use(
    express.json({
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use('/api/auth', authRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/orders', trackingRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/eval', evalRoutes);

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
      },
    });
  });

  app.use(errorHandler);

  return app;
}
