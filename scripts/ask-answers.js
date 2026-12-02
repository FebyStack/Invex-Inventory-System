// LOCAL-ONLY developer check, not part of the test suite: it needs the local database copy invex_ask (unix socket
// /tmp), a user named askstaff at Laboratory 1, and a real GROQ_API_KEY. It INSERTS one product batch (SKU
// L1-01-012) and DELETES it again when it finishes, and it DELETES askstaff's remembered rows for its own five
// questions. It refuses any other database.
// Prints five real Ask Invex answers in Bisaya: askService.ask against the LOCAL copy invex_ask, as the staff user
// askstaff (Laboratory 1). Only GROQ_API_KEY comes from backend/.env: the database settings are set here before
// anything from backend/ loads, and dotenv never overrides a variable that is already set.
// Run: node scripts/ask-answers.js
Object.assign(process.env, {
  DB_HOST: '/tmp', DB_PORT: '5432', DB_NAME: 'invex_ask', DB_USER: 'postgres', DB_PASSWORD: '', DB_SSL: 'false', DB_SSL_CA: '',
  SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', DATABASE_URL: '', SUPABASE_DB_URL: '', NODE_ENV: 'test',
});
const { db } = require('../backend/src/config/env');

if (db.connectionString || db.host !== '/tmp' || db.database !== 'invex_ask') throw new Error('Refusing: not the local invex_ask copy.');

const { pool, query } = require('../backend/src/config/db');
const askModel = require('../backend/models/askModel');
const { ask } = require('../backend/services/askService');
const { line } = require('../backend/services/askText');

// Each question is two Groq calls, and a busy call 2 silently falls back to the fixed line: stay under 8000 tokens a minute.
const GAP_MS = 20000;
const QUESTIONS = [
  'unsa nga mga produkto ang hapit na mahurot?',
  'unsay mga ma-expire ani nga bulan?',
  'pila pay nabilin nga hotdog?',
  'unsa ang pinakakusog mahalin?',
  'naa bay transfer karong bulana?',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [user] = (await query(`SELECT id, role, location_id FROM invex.users WHERE username = 'askstaff'`)).rows;
  // No batch in the copy has stock left, so one short-dated batch is added for the expiry question and removed after.
  const [{ id: batchId }] = (await query(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
     SELECT ps.product_id, ps.location_id, 'ASK-CHECK-1', 3, CURRENT_DATE + 12
       FROM invex.product_stock ps WHERE ps.location_id = $1 AND ps.location_sku = 'L1-01-012'
     RETURNING id`, [user.location_id])).rows;
  try {
    // Forget earlier runs, so each question goes to Groq instead of reusing a saved answer.
    await query('DELETE FROM invex.ask_history WHERE user_id = $1 AND question_norm = ANY($2)',
      [user.id, QUESTIONS.map(askModel.normalizeQuestion)]);
    for (const [i, question] of QUESTIONS.entries()) {
      if (i > 0) await sleep(GAP_MS);
      const r = await ask({ user, question, history: [] });
      const fallback = r.answer === line('found', r.lang, { n: r.rows.length, label: r.source?.label }) ? ', fixed line: call 2 failed or named a number not in the rows' : '';
      console.log(`Q: ${question}\nA: ${r.answer}\n   (${r.outcome}, ${r.source?.tool ?? 'no tool'}, ${r.rows.length} rows${fallback})\n`);
    }
  } finally {
    await query('DELETE FROM invex.product_batches WHERE id = $1', [batchId]);
    await pool.end();
  }
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
