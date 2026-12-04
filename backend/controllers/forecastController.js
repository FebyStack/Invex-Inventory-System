const model = require('../models/forecastModel');
const ai = require('../services/forecastAiService');
const { insertLog } = require('../models/activityLogModel');
const config = require('../src/config/env');
const locationModel = require('../models/locationModel');
const { scopeLocation } = require('../src/utils/locationScope');
const { HttpError, withTransaction } = require('../src/utils/transaction');

const horizons = new Set(['7', '14', '30', '60', '90']);

function forecastScope(req, res, params = req.query) {
  const { horizon: rawHorizon, location_id: rawLocation } = params;
  const horizon = rawHorizon == null || rawHorizon === '' ? '30'
    : typeof rawHorizon === 'number' ? String(rawHorizon) : rawHorizon;
  const requested = typeof rawLocation === 'number' ? String(rawLocation) : rawLocation ?? undefined;
  if (!horizons.has(horizon)) {
    throw new HttpError(400, 'Choose a horizon of 7, 14, 30, 60 or 90 days.', { code: 'INVALID_HORIZON' });
  }
  if (requested !== undefined && requested !== '' &&
      (typeof requested !== 'string' || !/^[1-9]\d*$/.test(requested) || Number(requested) > 2147483647)) {
    throw new HttpError(400, 'Choose a valid location.', { code: 'INVALID_LOCATION' });
  }
  const scope = scopeLocation(req, res, requested);
  return scope && { locationId: scope.locationId, horizon: Number(horizon) };
}

async function list(req, res) {
  const scope = forecastScope(req, res);
  if (!scope) return;
  const data = await model.list(scope.locationId, scope.horizon);
  res.json({ success: true, count: data.length, horizon: scope.horizon, ai_configured: Boolean(config.groq.apiKey), data });
}

async function getSummary(req, res) {
  const scope = forecastScope(req, res);
  if (!scope) return;
  const entry = await model.getSummary(scope.locationId, scope.horizon);
  res.json({ success: true, data: entry });
}

const coolingDown = data => new HttpError(429, 'A summary was written a few minutes ago. Try again later.', {
  code: 'SUMMARY_TOO_RECENT', data,
});

async function generateSummary(req, res) {
  const scope = forecastScope(req, res, req.body || {});
  if (!scope) return;
  if (!config.groq.apiKey) throw new HttpError(503, 'AI summaries are disabled.', { code: 'AI_NOT_CONFIGURED' });

  const { locationId, horizon } = scope;
  const previous = await model.getSummary(locationId, horizon);
  if (previous?.cooling_down) throw coolingDown(previous);

  const rows = await model.list(locationId, horizon);
  const locationName = locationId ? await locationModel.getNameById(locationId) : 'All locations';
  const today = await model.today();
  const { summary, model: modelName } = await ai.generate(rows, horizon, locationName, today);
  const entry = await withTransaction(async client => {
    const saved = await model.saveSummary(client, locationId, horizon, summary, modelName, req.user.id);
    if (!saved) return null;
    await insertLog(client, {
      user_id: req.user.id,
      action: 'FORECAST_SUMMARY',
      entity_type: 'forecast',
      location_id: locationId,
      details: { horizon_days: horizon, model: modelName },
    });
    return saved;
  });
  if (!entry) throw coolingDown(await model.getSummary(locationId, horizon));
  res.json({ success: true, data: entry });
}

function mapSetupError(error) {
  if (['42P01', '42883'].includes(error.code)) {
    return new HttpError(503, 'Forecast is not set up. Apply database/migrations/010_forecast.sql.', { code: 'FORECAST_NOT_SET_UP' });
  }
  return error;
}

module.exports = { forecastScope, list, getSummary, generateSummary, mapSetupError };
