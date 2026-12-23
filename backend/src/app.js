const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config/env');
const { query, hasDbConfig } = require('./config/db');
const swaggerUi = require('swagger-ui-express');
const openApi = require('./openapi');

// Import route modules
const authRoutes = require('../routes/authRoute');
const productRoutes = require('../routes/productRoute');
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
const { errorHandler, asyncHandler } = require('../middleware/errorMiddleware');
const { authenticate } = require('../middleware/authMiddleware');
const { requireAssignedLocation } = require('../middleware/roleMiddleware');
const { submitOnce } = require('../middleware/submitOnce');

const app = express();

// ---------------------
// Global Middleware
// ---------------------
app.use(cors({
  origin: config.corsOrigin ? config.corsOrigin.split(',').map(s => s.trim()).filter(Boolean) : true,
  credentials: true,
  exposedHeaders: ['Content-Disposition'],
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(require('../middleware/siteIds').siteIds);

app.get('/api-docs/openapi.json', (req, res) => res.json(openApi));
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(null, {
  customSiteTitle: 'Invex API',
  swaggerOptions: {
    url: './openapi.json',
    validatorUrl: null,
    docExpansion: 'none',
  },
}));

// ---------------------
// Static Files
// ---------------------
const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
const frontendPublic = path.join(__dirname, '..', '..', 'frontend', 'public');
const frontendDir = require('fs').existsSync(frontendDist) ? frontendDist : frontendPublic;
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));
app.use(express.static(frontendDir));
app.use('/assets', express.static(path.join(frontendDir, 'assets')));
app.use('/assets', express.static(path.join(__dirname, '..', '..', 'frontend', 'public', 'assets')));

const dashboardRoutes = require('../routes/dashboardRoute');
const askRoutes = require('../routes/askRoute');

// ---------------------
// API Routes
// ---------------------
app.use('/api/auth', authRoutes);

// Staff and sub-admins can sign in before a super admin assigns their location, but use nothing else until then
// (403 NO_LOCATION_ASSIGNMENT; the React app shows a blocking pop-up). /api/auth above stays open for them.
app.use(
  ['/api/products', '/api/categories', '/api/suppliers', '/api/orders', '/api/batches', '/api/adjustments',
    '/api/transfers', '/api/locations', '/api/reports', '/api/import', '/api/export', '/api/users',
    '/api/reason-codes', '/api/notifications', '/api/dashboard', '/api/activity-logs', '/api/audit-logs', '/api/ask', '/api/forecast'],
  authenticate,
  requireAssignedLocation
);

// Forms that move stock: a repeat of the same submission is saved once.
app.use(['/api/products', '/api/orders', '/api/adjustments', '/api/transfers', '/api/locations', '/api/import'], submitOnce);

app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/batches', batchRoutes);
app.use('/api/adjustments', adjustmentRoutes);
app.use('/api/transfers', transferRoutes);
app.use('/api/locations', locationRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api', importExportRoutes);
app.use('/api/users', userRoutes);
app.use('/api/reason-codes', reasonCodeRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/activity-logs', activityLogRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/ask', askRoutes);
app.use('/api/forecast', require('../routes/forecastRoute'));

// ---------------------
// Health Check
// ---------------------
app.get(
  '/api/health',
  asyncHandler(async (req, res) => {
    let database = 'not_configured';
    if (hasDbConfig()) {
      try { await query('SELECT 1'); database = 'ok'; }
      catch (e) { database = 'error'; }
    }
    res.json({ status: 'ok', database, timestamp: new Date().toISOString(), name: 'Invex API', version: '1.0.0' });
  })
);

// ---------------------
// SPA fallback (React Router)
// ---------------------
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/uploads') || req.path.startsWith('/ws')) return next();
  const fs = require('fs');
  const indexPath = path.join(frontendDir, 'index.html');
  if (fs.existsSync(indexPath)) return res.sendFile(indexPath);
  return next();
});

// ---------------------
// Error Handling
// ---------------------
app.use(errorHandler);

module.exports = app;
