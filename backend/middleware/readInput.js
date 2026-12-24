const express = require('express');
const { cleanText, isRealDay } = require('../src/utils/input');
const { HttpError } = require('../src/utils/transaction');

// The one place that looks at the shape of everything that is sent, before any route does: one value where one belongs,
// days that exist, no characters that are not text. What a value means is for each route.
// The records of a device (POST /api/sync) do not pass here: they are never refused for this, syncService cleans them.

// The fields that are a list or an object. A new one is refused until it is named here.
const COMPOUND = new Set(['photos', 'front', 'back', 'barcodes', 'levels', 'low', 'fill', 'rows', 'errors', 'checked', 'in_stock', 'product', 'stock', 'items', 'who', 'keys', 'history', 'choice', 'rejected', 'params', 'again']);
const DAYS = { from: 'start date', date_from: 'start date', to: 'end date', date_to: 'end date', expiry: 'expiry date' };
const named = (key) => (key.slice(0, 200).split('[', 1)[0] || 'value').replace(/_/g, ' ').replace('location id', 'site').slice(0, 40);
const refuse = (message) => { throw new HttpError(400, message, { code: 'INVALID_REQUEST' }); };

function checkDay(key, value) {
  const label = DAYS[key] ?? (/_date$/.test(key) && named(key));
  if (label && typeof value === 'string' && value && !isRealDay(value.slice(0, 10))) refuse(`Choose a real ${label}.`);
}

function tidy(value, key, depth) {
  if (typeof value === 'string') return /password/.test(key) ? value : cleanText(value, key);
  if (value === null || typeof value !== 'object') return value;
  if (!COMPOUND.has(key) || depth > 6) refuse(`The ${named(key)} must be one value, not a list.`);
  const list = Array.isArray(value);
  for (const [name, item] of Object.entries(value)) {
    if (list && Array.isArray(item)) refuse(`The ${named(key)} could not be read.`);
    value[name] = tidy(item, list ? key : name, depth + 1);
  }
  return value;
}

/** After a parser: the body that was sent. */
const tidyBody = (req, res, next) => {
  if (Array.isArray(req.body)) refuse('The request could not be read.');
  for (const [key, value] of Object.entries(req.body ?? {})) {
    req.body[key] = tidy(value, key, 1);
    checkDay(key, req.body[key]);
  }
  next();
};

/** What follows the ? in an address. Needs app.set('query parser', 'simple'), so a name is only a name. */
const tidyQuery = (req, res, next) => {
  for (const [key, value] of Object.entries(req.query)) {
    if (typeof value !== 'string' || key.endsWith(']')) refuse(`Give the ${named(key)} only once.`);
    req.query[key] = cleanText(value, key);
    checkDay(key, req.query[key]);
  }
  next();
};

/** Reads a JSON body of at most `limit`, unpacked. */
const readJson = (limit = '100kb') => [express.json({ limit }), tidyBody];

module.exports = { readJson, tidyBody, tidyQuery };
