import 'dotenv/config';

export const env = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/tomato_live',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET || 'change_me_in_production_secret_key',
  paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
  enableEvalHooks: process.env.ENABLE_EVAL_HOOKS === 'true',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
};
