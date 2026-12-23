const { query } = require('../src/config/db');

async function list(locationId, horizon) {
  const { rows } = await query(`
    SELECT product_id, sku, product_name, unit_of_measure, location_id, location_name,
           on_hand, expired, usable, low_level, fill_level, avg_daily_usage::float8, days_left, to_char(runs_out_on, 'YYYY-MM-DD') AS runs_out_on,
           CASE WHEN avg_daily_usage IS NOT NULL THEN
             GREATEST(0, CEIL(avg_daily_usage * $2::integer) - usable)::float8
           END AS suggested_reorder,
           trend
      FROM invex.vw_stock_forecast
     WHERE ($1::integer IS NULL OR location_id = $1)
     ORDER BY days_left NULLS LAST, product_name, location_name, product_id
  `, [locationId, horizon]);
  return rows;
}

// The same Asia/Manila date the view counts from, for the Groq prompt.
async function today() {
  const { rows } = await query("SELECT to_char((now() AT TIME ZONE 'Asia/Manila')::date, 'YYYY-MM-DD') AS today");
  return rows[0].today;
}

async function getSummary(locationId, horizon) {
  const { rows } = await query(`
    SELECT id, location_id, horizon_days, summary_date, summary, model, generated_by, generated_at,
           generated_at > now() - interval '10 minutes' AS cooling_down
    FROM invex.forecast_summaries
    WHERE COALESCE(location_id, 0) = COALESCE($1::integer, 0)
      AND horizon_days = $2 AND summary_date = (now() AT TIME ZONE 'Asia/Manila')::date
  `, [locationId, horizon]);
  return rows[0] ?? null;
}

async function saveSummary(client, locationId, horizon, summary, model, userId) {
  const { rows } = await client.query(`
    INSERT INTO invex.forecast_summaries (location_id, horizon_days, summary, model, generated_by)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT ((COALESCE(location_id, 0)), horizon_days, summary_date)
    DO UPDATE SET summary = EXCLUDED.summary, model = EXCLUDED.model,
                  generated_by = EXCLUDED.generated_by, generated_at = now()
    WHERE forecast_summaries.generated_at <= now() - interval '10 minutes'
    RETURNING id, location_id, horizon_days, summary_date, summary, model, generated_by, generated_at
  `, [locationId, horizon, summary, model, userId]);
  return rows[0] ?? null;
}

module.exports = { list, today, getSummary, saveSummary };
