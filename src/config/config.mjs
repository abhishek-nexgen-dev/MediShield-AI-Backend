import Joi from 'joi';
import './dotenv.config.mjs';

const VALID_ENVS = ['development', 'test', 'staging', 'production'];
const VALID_LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'];

const envBoolean = (defaultValue) =>
  Joi.boolean()
    .truthy('1', 'yes', 'TRUE', 'YES')
    .falsy('0', 'no', 'FALSE', 'NO')
    .default(defaultValue);

const envSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid(...VALID_ENVS)
    .default('development'),
  APP_ENV: Joi.string()
    .valid(...VALID_ENVS)
    .optional(),
  APP_NAME: Joi.string().trim().min(1).default('medishield-api'),
  HOST: Joi.string().trim().min(1).default('127.0.0.1'),
  PORT: Joi.number().integer().min(1).max(65535).default(4000),
  DEMO_MODE: envBoolean(true),
  LOG_LEVEL: Joi.string()
    .valid(...VALID_LOG_LEVELS)
    .default('info'),

  CORS_ALLOWED_ORIGINS: Joi.string().allow('').default('http://localhost:3000'),

  DATABASE_URL: Joi.string().trim().allow('').optional(),
  DB_HOST: Joi.string().trim().allow('').default('localhost'),
  DB_PORT: Joi.number().integer().min(1).max(65535).default(5432),
  DB_NAME: Joi.string().trim().allow('').default('medishield'),
  DB_USER: Joi.string().trim().allow('').default('postgres'),
  DB_PASSWORD: Joi.string().allow('').default('postgres'),
  DB_SCHEMA: Joi.string()
    .trim()
    .allow('')
    .pattern(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .default('medishield')
    .messages({
      'string.pattern.base': 'DB_SCHEMA must be a valid PostgreSQL schema identifier',
    }),

  DB_SSL: envBoolean(false),
  DB_SSL_REJECT_UNAUTHORIZED: envBoolean(true),
  DB_POOL_MIN: Joi.number().integer().min(0).max(100).default(2),
  DB_POOL_MAX: Joi.number().integer().min(1).max(200).default(10),
  DB_IDLE_TIMEOUT_MS: Joi.number().integer().min(0).default(30000),
  DB_CONNECTION_TIMEOUT_MS: Joi.number().integer().min(0).default(5000),
  DB_STATEMENT_TIMEOUT_MS: Joi.number().integer().min(0).default(10000),
  PGVECTOR_ENABLED: envBoolean(true),
  PGVECTOR_DIM: Joi.number().integer().min(1).max(16000).default(768),

  JWT_SECRET: Joi.string().trim().min(16).allow('').optional(),
  JWT_REFRESH_SECRET: Joi.string().trim().min(16).allow('').optional(),
  JWT_ACCESS_TTL: Joi.string().trim().min(1).default('15m'),
  JWT_REFRESH_TTL: Joi.string().trim().min(1).default('7d'),
  JWT_SIGNING_KEY_FILE: Joi.string().trim().allow('').optional(),
  IDENTIFIER_HMAC_KEY_FILE: Joi.string().trim().allow('').optional(),
  WRISTBAND_TOKEN_KEY: Joi.string().trim().min(32).allow('').optional(),
  WRISTBAND_TTL_HOURS: Joi.number().integer().positive().default(168),

  SUPABASE_URL: Joi.string()
    .trim()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  SUPABASE_ANON_KEY: Joi.string().trim().allow('').optional(),
  SUPABASE_SERVICE_ROLE_KEY: Joi.string().trim().allow('').optional(),

  MAIL_ENABLED: envBoolean(false),
  SMTP_HOST: Joi.string().trim().default('smtp.gmail.com'),
  SMTP_PORT: Joi.number().integer().min(1).max(65535).default(465),
  SMTP_SECURE: envBoolean(true),
  SMTP_USER: Joi.string().trim().allow('').optional(),
  SMTP_PASS: Joi.string().allow('').optional(),
  MAIL_FROM: Joi.string().trim().default('MediShield AI <no-reply@medishield.local>'),

  FAST2SMS_WHATSAPP_ENABLED: envBoolean(false),
  FAST2SMS_API_KEY: Joi.string().trim().allow('').optional(),
  FAST2SMS_WHATSAPP_PHONE_NUMBER_ID: Joi.string().trim().pattern(/^\d+$/).allow('').optional(),
  FAST2SMS_WHATSAPP_NOTIFICATION_TEMPLATE_ID: Joi.string()
    .trim()
    .pattern(/^\d+$/)
    .allow('')
    .optional(),
  FAST2SMS_WHATSAPP_REMINDER_TEMPLATE_ID: Joi.string().trim().pattern(/^\d+$/).allow('').optional(),
  WHATSAPP_CONTACT_HMAC_KEY: Joi.string().min(32).allow('').optional(),

  SUPER_ADMIN_AUTO_BOOTSTRAP: envBoolean(true),
  SUPER_ADMIN_EMAIL: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .allow('')
    .optional(),
  SUPER_ADMIN_PASSWORD: Joi.string().min(12).allow('').optional(),
  SUPER_ADMIN_DISPLAY_NAME: Joi.string().trim().min(1).default('Platform Super Admin'),
  SUPER_ADMIN_PHONE_E164: Joi.string()
    .trim()
    .pattern(/^\+[1-9]\d{6,14}$/)
    .allow('')
    .optional(),
})
  .unknown(true)
  .custom((value, helpers) => {
    if (value.DB_POOL_MIN > value.DB_POOL_MAX) {
      return helpers.message(
        `DB_POOL_MIN (${value.DB_POOL_MIN}) cannot exceed DB_POOL_MAX (${value.DB_POOL_MAX})`
      );
    }

    if (value.FAST2SMS_WHATSAPP_ENABLED) {
      const missing = [
        'FAST2SMS_API_KEY',
        'FAST2SMS_WHATSAPP_NOTIFICATION_TEMPLATE_ID',
        'FAST2SMS_WHATSAPP_REMINDER_TEMPLATE_ID',
        'WHATSAPP_CONTACT_HMAC_KEY',
      ].filter((name) => !value[name]);
      if (missing.length)
        return helpers.message(`Missing WhatsApp configuration: ${missing.join(', ')}`);
    }

    const hasUrl = Boolean(value.DATABASE_URL);
    const hasFields = Boolean(value.DB_HOST && value.DB_NAME && value.DB_USER);
    if (!hasUrl && !hasFields) {
      return helpers.message(
        'Database configuration requires DATABASE_URL or DB_HOST, DB_NAME, and DB_USER'
      );
    }

    return value;
  });

const { error, value: env } = envSchema.validate(process.env, {
  abortEarly: false,
  convert: true,
});

if (error) {
  const details = error.details.map((detail) => `  - ${detail.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${details}`);
}

const appEnv = env.APP_ENV ?? env.NODE_ENV;
const allowedOrigins = env.CORS_ALLOWED_ORIGINS
  ? env.CORS_ALLOWED_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  : ['http://localhost:3000'];

/**
 * Recursively freeze an object so runtime code cannot mutate configuration.
 * @template T
 * @param {T} obj
 * @returns {T}
 */
function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const val of Object.values(obj)) {
      deepFreeze(val);
    }
  }
  return obj;
}

export const config = deepFreeze({
  app: {
    name: env.APP_NAME,
    env: appEnv,
    nodeEnv: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    demoMode: process.env.DEMO_MODE === undefined ? appEnv !== 'production' : env.DEMO_MODE,
    logLevel: env.LOG_LEVEL,
    isProduction: appEnv === 'production',
    isDevelopment: appEnv === 'development',
    isTest: appEnv === 'test',
  },
  cors: {
    allowedOrigins,
  },
  db: {
    connectionString: env.DATABASE_URL || undefined,
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    schema: env.DB_SCHEMA,
    ssl: env.DB_SSL,
    sslRejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED,
    poolMin: env.DB_POOL_MIN,
    poolMax: env.DB_POOL_MAX,
    idleTimeoutMs: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMs: env.DB_CONNECTION_TIMEOUT_MS,
    statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
    pgvectorEnabled: env.PGVECTOR_ENABLED,
    pgvectorDim: env.PGVECTOR_DIM,
  },
  security: {
    jwtSecret:
      env.JWT_SECRET ||
      (appEnv !== 'production' ? 'medishield-dev-access-secret-change-me' : undefined),
    jwtRefreshSecret:
      env.JWT_REFRESH_SECRET ||
      (appEnv !== 'production' ? 'medishield-dev-refresh-secret-change-me' : undefined),
    jwtAccessTtl: env.JWT_ACCESS_TTL,
    jwtRefreshTtl: env.JWT_REFRESH_TTL,
    jwtSigningKeyFile: env.JWT_SIGNING_KEY_FILE || undefined,
    identifierHmacKeyFile: env.IDENTIFIER_HMAC_KEY_FILE || undefined,
    wristbandTokenKey: env.WRISTBAND_TOKEN_KEY || undefined,
    wristbandTtlHours: env.WRISTBAND_TTL_HOURS,
  },
  supabase: {
    url: env.SUPABASE_URL || undefined,
    anonKey: env.SUPABASE_ANON_KEY || undefined,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || undefined,
  },
  mail: {
    enabled: env.MAIL_ENABLED,
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    user: env.SMTP_USER || undefined,
    pass: env.SMTP_PASS || undefined,
    from: env.MAIL_FROM,
  },
  whatsapp: {
    enabled: env.FAST2SMS_WHATSAPP_ENABLED,
    apiKey: env.FAST2SMS_API_KEY || undefined,
    phoneNumberId: env.FAST2SMS_WHATSAPP_PHONE_NUMBER_ID || undefined,
    templates: {
      NOTIFICATION: env.FAST2SMS_WHATSAPP_NOTIFICATION_TEMPLATE_ID || undefined,
      REMINDER: env.FAST2SMS_WHATSAPP_REMINDER_TEMPLATE_ID || undefined,
    },
    contactHmacKey: env.WHATSAPP_CONTACT_HMAC_KEY || undefined,
  },
  superAdmin: {
    autoBootstrap: env.SUPER_ADMIN_AUTO_BOOTSTRAP,
    email: env.SUPER_ADMIN_EMAIL || undefined,
    password: env.SUPER_ADMIN_PASSWORD || undefined,
    displayName: env.SUPER_ADMIN_DISPLAY_NAME,
    phoneE164: env.SUPER_ADMIN_PHONE_E164 || undefined,
  },
});

export default config;
