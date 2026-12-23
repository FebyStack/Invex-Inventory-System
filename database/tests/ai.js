// A stand-in for the AI that reads photos, and the search for what it must not leave behind.
const assert = require('node:assert/strict');
const http = require('node:http');
const config = require('../../backend/src/config/env');

const says = (content, status = 200) => (res) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(status === 200 ? { choices: [{ message: { content } }] } : { error: { message: content } }));
};
const saysBox = (box) => says(JSON.stringify(box));

/** Starts it and points Invex at it: { answer(res) to set, seen: [body], stop() }. */
async function fakeAi() {
  const ai = { seen: [], answer: saysBox({}) };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    ai.seen.push(JSON.parse(Buffer.concat(chunks)));
    ai.answer(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  Object.assign(config.groq, { apiKey: 'fake', url: `http://127.0.0.1:${server.address().port}/v1` });
  ai.stop = () => { server.closeAllConnections(); server.close(); };
  return ai;
}

/** Each text as it is, and as it looks inside base64: different at each of three positions. */
const everyShape = (texts) => texts.flatMap((text) => [text, ...[0, 1, 2].map((skip) => {
  const inner = Buffer.from(text).subarray((3 - skip) % 3);
  return inner.subarray(0, inner.length - (inner.length % 3)).toString('base64');
})]);

/** Every table.column of the whole database that holds one of the texts, as text or as bytes. */
async function findInDatabase(db, texts) {
  const { rows: columns } = await db.query(
    `SELECT format('%I.%I', c.table_schema, c.table_name) AS name, c.column_name, c.udt_name
       FROM information_schema.columns c JOIN information_schema.tables USING (table_schema, table_name)
      WHERE table_type = 'BASE TABLE' AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND c.udt_name ~ '(text|char|json|bytea)'`);
  assert.ok(columns.some((c) => c.udt_name === 'bytea') && columns.length > 40);
  const found = [];
  for (const { name, column_name, udt_name } of columns) {
    const has = udt_name === 'bytea' ? `position(convert_to(m, 'UTF8') IN "${column_name}") > 0` : `position(m IN "${column_name}"::text) > 0`;
    const { rows } = await db.query(`SELECT DISTINCT m FROM ${name}, unnest($1::text[]) m WHERE ${has}`, [texts]);
    found.push(...rows.map((r) => `${name}.${column_name}: ${r.m}`));
  }
  return found;
}

module.exports = { fakeAi, says, saysBox, everyShape, findInDatabase };
