const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const parseBoolean = (value, defaultValue = false) => {
  if (value === undefined) return defaultValue;
  return String(value).toLowerCase() === 'true';
};

const databaseUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '';

const sslCaPath = process.env.DB_SSL_CA && path.resolve(__dirname, '../..', process.env.DB_SSL_CA);
const sslCa = sslCaPath ? fs.readFileSync(sslCaPath, 'utf8') : undefined;

// Supabase/hosted Postgres requires SSL. DATABASE_URL users can still override with DB_SSL=false for local URLs.
const useSsl = parseBoolean(process.env.DB_SSL, Boolean(databaseUrl));

const jwtSecret = process.env.JWT_SECRET || '';
if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be a securely generated secret of at least 32 characters.');
}

// A wrong number would let anyone fake the address that sign-in tries are counted by.
const trustProxy = Number(process.env.TRUST_PROXY || 1);
if (!Number.isInteger(trustProxy) || trustProxy < 0) throw new Error('TRUST_PROXY must be a whole number, 0 or more.');

// A typing mistake must not quietly turn the backups off, or delete them too soon.
const backupHour = process.env.BACKUP_HOUR === 'off' ? null : Number(process.env.BACKUP_HOUR || 2);
if (backupHour !== null && !(Number.isInteger(backupHour) && backupHour >= 0 && backupHour <= 23)) throw new Error('BACKUP_HOUR must be a whole hour from 0 to 23, or off.');
const backupKeepDays = Number(process.env.BACKUP_KEEP_DAYS || 30);
if (!Number.isInteger(backupKeepDays) || backupKeepDays < 1) throw new Error('BACKUP_KEEP_DAYS must be a whole number, 1 or more.');

module.exports = {
  trustProxy,
  port: process.env.PORT || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '',

  db: {
    connectionString: databaseUrl || undefined,
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT, 10) || 5432,
    database: process.env.DB_NAME || 'invex',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    // Supabase and other hosted databases need SSL: set DB_SSL=true. For Supabase, keep DB_SSL_CA=certs/supabase-ca.crt.
    ssl: useSsl
      ? {
        rejectUnauthorized: true,
        ...(sslCa && { ca: sslCa }),
      }
      : false,
    sslCaPath, // for pg_dump, which reads the file itself
    // Hosted poolers allow few connections per project; keep this small when four people share one database.
    poolMax: parseInt(process.env.DB_POOL_MAX, 10) || 10,
  },

  // Ask Invex's AI-written SQL logs in as its own read-only role (migration 013); host, port, database and SSL as db.
  // Empty user: custom questions are off.
  askDb: {
    user: process.env.ASK_DB_USER || '',
    password: process.env.ASK_DB_PASSWORD || '',
  },

  jwt: {
    secret: jwtSecret,
  },

  supabase: {
    url: process.env.SUPABASE_URL || '',
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '',
    secretKey: process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  },

  groq: {
    apiKey: process.env.GROQ_API_KEY || '',
    model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    // The forecast summary may use its own model (GROQ_FORECAST_MODEL); default is the same current model as Ask.
    forecastModel: process.env.GROQ_FORECAST_MODEL || process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    visionModel: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b', // reads the photos of a box
    // Photo readings per day (Manila), so one busy day does not use up what Groq allows. 0 turns them off.
    photoReadsPerDay: Number.isNaN(parseInt(process.env.PHOTO_READS_PER_DAY, 10)) ? 100 : parseInt(process.env.PHOTO_READS_PER_DAY, 10),
    // Only tests point this somewhere else.
    url: process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions',
  },

  upload: {
    dir: process.env.UPLOAD_DIR || 'uploads',
    maxFileSize: parseInt(process.env.MAX_FILE_SIZE, 10) || 5 * 1024 * 1024, // 5MB
  },

  // SMTP for admin alert emails. If host/user/pass are missing, the
  // notification scanner still runs and creates in-app notifications —
  // it just skips the email step.
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || '',
  },

  // Web push (pushService). `node -e "console.log(require('web-push').generateVAPIDKeys())"` makes a pair; empty: push is off.
  push: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || '',
  },
  // The hourly restock messages (restockService). Two servers may both have it on: each hour is sent once.
  restockSender: process.env.RESTOCK_SENDER !== 'off',

  // The nightly backup (backupService). `hour` in Manila; null: this server makes none by itself.
  backup: {
    hour: backupHour,
    dir: process.env.BACKUP_DIR || '',
    key: process.env.BACKUP_KEY || '',
    keepDays: backupKeepDays,
  },

  notifications: {
    // 0 disables the scanner entirely. Default: 15 minutes.
    intervalMs: Number.isNaN(parseInt(process.env.NOTIF_SCAN_INTERVAL_MS, 10))
      ? 15 * 60 * 1000
      : parseInt(process.env.NOTIF_SCAN_INTERVAL_MS, 10),
  },
};
