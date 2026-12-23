const reportModel = require('../models/reportModel');
const countModel = require('../models/countModel');
const { scopeLocation } = require('../src/utils/locationScope');
const { empty, optional, wholeNumber } = require('../src/utils/input');
const { everySite } = require('../src/utils/capabilities');
const { manilaToday, addDays } = require('../services/askTime');

// GET /api/reports/dashboard?days=30&location_id=
// Aggregates everything the dashboard needs in a single round-trip:
// stat tiles + their week-over-week deltas, daily stock-movement series,
// stock-by-category, and the most recent activity.
const getDashboardData = async (req, res, next) => {
  try {
    const days = Math.min(parseInt(req.query.days, 10) || 30, 90);
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const { locationId } = scope;
    const hide = (await countModel.hidden(req.user)).size > 0;
    const blind = everySite(req.user);

    const [
      totalProductsRow,
      stockStatus,
      totalValue,
      activeLocations,
      orders,
      recentActivity,
      stockByCategory,
      seriesRows,
    ] = await Promise.all([
      reportModel.getTotalProducts(locationId),
      reportModel.getStockStatusCounts(locationId),
      reportModel.getTotalInventoryValue(locationId, hide),
      reportModel.getActiveLocationsCount(locationId),
      reportModel.getOrdersWeekComparison(locationId),
      reportModel.getRecentActivity(locationId, 8, hide, blind),
      reportModel.getStockByCategory(locationId, hide),
      reportModel.getStockMovementSeries(locationId, days, hide, blind),
    ]);

    const stockMovementSeries = seriesRows.map((r) => ({
      date: r.day,
      in: r.in_qty,
      out: r.out_qty,
    }));

    res.json({
      success: true,
      data: {
        summary: {
          totalProducts: totalProductsRow.total,
          productsAdded7d: totalProductsRow.added_7d,
          lowStock: stockStatus.low_stock,
          outOfStock: stockStatus.out_of_stock,
          totalValue,
          activeLocations,
          ordersThisWeek: orders.this_week,
          ordersLastWeek: orders.last_week,
        },
        recentActivity,
        charts: {
          stockByCategory,
          stockMovementSeries,
          rangeDays: days,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/reports/low-stock
const getLowStock = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const rows = await countModel.hide(req.user, await reportModel.getLowStock({ location_id: scope.locationId }), ['current_stock']);
    res.json({ success: true, count: rows.length, data: rows });
  } catch (error) {
    next(error);
  }
};

// GET /api/reports/expiring
const getExpiringBatches = async (req, res, next) => {
  try {
    const days = parseInt(req.query.days || '30', 10);
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const rows = await reportModel.getExpiringBatches({ days, location_id: scope.locationId });
    res.json({ success: true, count: rows.length, data: rows });
  } catch (error) {
    next(error);
  }
};

// GET /api/reports/stock-summary
const getStockSummary = async (req, res, next) => {
  try {
    const rows = await reportModel.getStockSummary();
    res.json({ success: true, count: rows.length, data: rows });
  } catch (error) {
    next(error);
  }
};

// GET /api/reports/movement-log
const getMovementLog = async (req, res, next) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 100;
    const offset = parseInt(req.query.offset, 10) || 0;
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const rows = await reportModel.getMovementLog({ limit, offset, location_id: scope.locationId });
    res.json({ success: true, count: rows.length, data: rows });
  } catch (error) {
    next(error);
  }
};

/** GET /api/reports/site-comparison?days=7|30|90 : today and the days before it, for every site. */
const getSiteComparison = async (req, res) => {
  const days = Number(optional(req.query.days, (value) => ['7', '30', '90'].includes(value), 'Choose 7, 30 or 90 days.') ?? 30);
  const to = manilaToday();
  const from = addDays(to, 1 - days);
  res.json({ success: true, data: { days, from, to, sites: await reportModel.getSiteComparison(from, to) } });
};

// GET /api/reports/write-offs?location_id=&months=
const getWriteOffs = async (req, res, next) => {
  try {
    const months = empty(req.query.months) ? 12 : wholeNumber(req.query.months, 'How many months', 1, 24);
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    res.json({ success: true, data: await reportModel.getWriteOffs({ months, location_id: scope.locationId }) });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getDashboardData,
  getLowStock,
  getExpiringBatches,
  getStockSummary,
  getMovementLog,
  getSiteComparison,
  getWriteOffs,
};
