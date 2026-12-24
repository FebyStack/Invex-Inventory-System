const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config/env');
const { missingMigrations } = require('../services/systemService');
const swaggerUi = require('swagger-ui-express');
const openApi = require('./openapi');

// Import route modules
const authRoutes = require('../routes/authRoute');
const categoryRoutes = require('../routes/categoryRoute');
const supplierRoutes = require('../routes/supplierRoute');
const orderRoutes = require('../routes/orderRoute');
const batchRoutes = require('../routes/batchRoute');
const adjustmentRoutes = require('../routes/adjustmentRoute');
const transferRoutes = require('../routes/transferRoute');
const locationRoutes = require('../routes/locationRoute');
const reportRoutes = require('../routes/reportRoute');
const importExportRoutes = require('../routes/importExportRoute');
const userRoutes = require('../routes/userRoute');
const reasonCodeRoutes = require('../routes/reasonCodeRoute');
const notificationRoutes = require('../routes/notificationRoute');
const activityLogRoutes = require('../routes/activityLogRoute');
const auditRoutes = require('../routes/auditRoute');

// Import middleware
const { errorHandler } = require('../middleware/errorMiddleware');
const { authenticate } = require('../middleware/authMiddleware');
const { readJson, tidyQuery } = require('../middleware/readInput');
const { requireAssignedLocation } = require('../middleware/roleMiddleware');
const { submitOnce } = require('../middleware/submitOnce');
const { requireCan } = require('./utils/capabilities');

const app = express();

// ---------------------
// Global Middleware
// ---------------------
app.set('query parser', 'simple');
app.set('trust proxy', config.trustProxy); // how many proxies in front to believe about req.ip and req.secure
app.disable('x-powered-by');
app.use(require('../middleware/securityHeaders'));
app.use(cors({
  // Sign-in uses a cookie, so only this site itself may call the API unless CORS_ORIGIN lists others.
  origin: config.corsOrigin ? config.corsOrigin.split(',').map(s => s.trim()).filter(Boolean) : false,
  credentials: true,
  exposedHeaders: ['Content-Disposition'],
}));
// Stock and people's names stay out of the browser's own cache; the device keeps what it needs itself.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api', tidyQuery);
// Before the parser below: these sign people in first and then read more than it allows (500 KB; 6 MB with photos, 3 MB with one).
app.use('/api/sync', require('../routes/syncRoute'));
app.use('/api/products', require('../routes/productRoute'));
app.use('/api/scan', require('../routes/scanRoute'));
// The rows of the largest import (MAX_ROWS in importLimits.js) fit in 3 MB.
app.use('/api/import/products/commit', authenticate, requireCan('products.edit'), readJson('3mb'));
app.use(express.urlencoded({ extended: false }), readJson());
app.use(require('../middleware/siteIds').siteIds);

// Developers' reference. Set on purpose only: a deployment without NODE_ENV must not answer strangers.
if (process.env.NODE_ENV === 'development') {
  app.get('/api-docs/openapi.json', (req, res) => res.json(openApi));
  app.use('/api-docs', (req, res, next) => { // Swagger's own page writes styles into itself
    res.set('Content-Security-Policy', res.get('Content-Security-Policy').replace("style-src 'self'", "style-src 'self' 'unsafe-inline'"));
    next();
  }, swaggerUi.serve, swaggerUi.setup(null, {
    customSiteTitle: 'Invex API',
    swaggerOptions: {
      url: './openapi.json',
      validatorUrl: null,
      docExpansion: 'none',
    },
  }));
}

// ---------------------
// Static Files
// ---------------------
const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
const frontendPublic = path.join(__dirname, '..', '..', 'frontend', 'public');
const frontendDir = require('fs').existsSync(frontendDist) ? frontendDist : frontendPublic;
// Built files carry a hash of their contents in their name and never change; everything else (the page, the service
// worker, the manifest) is checked for a new version every time.
const HASHED = /[\\/]assets[\\/][^\\/]+-[\w-]{8}\.\w+$/;
// '//other.example' is no page here, and as an address of its own it is another site.
app.use((req, res, next) => (req.method === 'GET' && /^[/\\]{2}/.test(req.path) ? res.redirect('/') : next()));
app.use(express.static(frontendDir, {
  setHeaders: (res, file) => res.set('Cache-Control', HASHED.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
}));

const dashboardRoutes = require('../routes/dashboardRoute');
const askRoutes = require('../routes/askRoute');

// ---------------------
// API Routes
// ---------------------
app.use('/api/auth', authRoutes);

// For the hosting platform and the sign-in page: is it up, can it reach its database, and is that the one this version needs? Which files
// are missing is for the log and the System page, because anyone may ask here.
app.get('/api/health', (req, res) => {
  missingMigrations().then((files) => (files.length
    ? res.status(503).json({ ok: false, code: 'UPDATING', message: 'Invex is being updated. An admin has to finish it.' })
    : res.json({ ok: true })), () => res.status(503).json({ ok: false }));
});

// Everything below needs a signed-in account, addresses that do not exist included. Someone who works at one site can
// sign in before an admin assigns it, but uses nothing else until then (403 NO_LOCATION_ASSIGNMENT).
app.use('/api', authenticate, requireAssignedLocation);

// Forms that move stock: a repeat of the same submission is saved once.
app.use(['/api/transfers', '/api/import', '/api/reviews', '/api/records', '/api/restock', '/api/labels'], submitOnce);

app.use('/api/categories', categoryRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/records', require('../routes/recordRoute'));
app.use('/api/counts', require('../routes/countRoute'));
app.use('/api/orders', orderRoutes);
app.use('/api/reviews', require('../routes/reviewRoute'));
app.use('/api/batches', batchRoutes);
app.use('/api/adjustments', adjustmentRoutes);
app.use('/api/transfers', transferRoutes);
app.use('/api/locations', locationRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api', importExportRoutes);
app.use('/api', require('../routes/restockRoute'));
app.use('/api', require('../routes/labelRoute'));
app.use('/api/users', userRoutes);
app.use('/api/devices', require('../routes/deviceRoute'));
app.use('/api/system', require('../routes/systemRoute'));
app.use('/api/reason-codes', reasonCodeRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/push', require('../routes/pushRoute'));
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/activity-logs', activityLogRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/ask', askRoutes);
app.use('/api/forecast', require('../routes/forecastRoute'));

// ---------------------
// SPA fallback (React Router)
// ---------------------
app.get('*', (req, res, next) => {
  // A file that is not there is a 404: a service worker must never store the page in its place.
  if (req.path.startsWith('/api') || req.path.startsWith('/ws') || path.extname(req.path)) return next();
  const fs = require('fs');
  const indexPath = path.join(frontendDir, 'index.html');
  if (fs.existsSync(indexPath)) return res.sendFile(indexPath, { headers: { 'Cache-Control': 'no-cache' } });
  return next();
});

// ---------------------
// Error Handling
// ---------------------
app.use(errorHandler);

module.exports = app;
