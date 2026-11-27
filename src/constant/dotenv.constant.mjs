import config from '../config/config.mjs';
import { loadEnv } from '../config/dotenv.config.mjs';

// Ensure environment files are loaded before exposing validated constants.
loadEnv();

/**
 * Validated, immutable environment constants derived from `loadEnv()` + Joi schema.
 */
export const DOTENV = Object.freeze({
  NODE_ENV: config.app.nodeEnv,
  APP_ENV: config.app.env,
  APP_NAME: config.app.name,
  HOST: config.app.host,
  PORT: config.app.port,
  DEMO_MODE: config.app.demoMode,
  LOG_LEVEL: config.app.logLevel,
  IS_PRODUCTION: config.app.isProduction,
  IS_DEVELOPMENT: config.app.isDevelopment,
  IS_TEST: config.app.isTest,

  CORS_ALLOWED_ORIGINS: config.cors.allowedOrigins,

  DATABASE_URL: config.db.connectionString,
  DB_HOST: config.db.host,
  DB_PORT: config.db.port,
  DB_NAME: config.db.database,
  DB_USER: config.db.user,
  DB_PASSWORD: config.db.password,
  DB_SCHEMA: config.db.schema,
  DB_SSL: config.db.ssl,
  DB_SSL_REJECT_UNAUTHORIZED: config.db.sslRejectUnauthorized,
  DB_POOL_MIN: config.db.poolMin,
  DB_POOL_MAX: config.db.poolMax,
  DB_IDLE_TIMEOUT_MS: config.db.idleTimeoutMs,
  DB_CONNECTION_TIMEOUT_MS: config.db.connectionTimeoutMs,
  DB_STATEMENT_TIMEOUT_MS: config.db.statementTimeoutMs,
  PGVECTOR_ENABLED: config.db.pgvectorEnabled,
  PGVECTOR_DIM: config.db.pgvectorDim,

  JWT_SECRET: config.security.jwtSecret,
  JWT_REFRESH_SECRET: config.security.jwtRefreshSecret,
  JWT_ACCESS_TTL: config.security.jwtAccessTtl,
  JWT_REFRESH_TTL: config.security.jwtRefreshTtl,
  JWT_SIGNING_KEY_FILE: config.security.jwtSigningKeyFile,
  IDENTIFIER_HMAC_KEY_FILE: config.security.identifierHmacKeyFile,

  SUPABASE_URL: config.supabase.url,
  SUPABASE_ANON_KEY: config.supabase.anonKey,
  SUPABASE_SERVICE_ROLE_KEY: config.supabase.serviceRoleKey,

  MAIL_ENABLED: config.mail.enabled,
  SMTP_HOST: config.mail.host,
  SMTP_PORT: config.mail.port,
  SMTP_SECURE: config.mail.secure,
  SMTP_USER: config.mail.user,
  SMTP_PASS: config.mail.pass,
  MAIL_FROM: config.mail.from,

  SUPER_ADMIN_AUTO_BOOTSTRAP: config.superAdmin.autoBootstrap,
  SUPER_ADMIN_EMAIL: config.superAdmin.email,
  SUPER_ADMIN_PASSWORD: config.superAdmin.password,
  SUPER_ADMIN_DISPLAY_NAME: config.superAdmin.displayName,
  SUPER_ADMIN_PHONE_E164: config.superAdmin.phoneE164,
});

export default DOTENV;
