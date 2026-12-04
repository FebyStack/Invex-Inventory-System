#!/usr/bin/env node
// Weekly review of Ask Invex questions, from the ASK and ASK_WRONG rows of invex.activity_logs.
//
//   node scripts/ask-review.js [--days 7] [--out report.md]
//
// It reads whatever database backend/.env points at (the shared one in production) and only runs SELECTs, inside
// a READ ONLY transaction. The Markdown report groups questions by their normalised text and never prints user
// names or ids: what was flagged wrong, what was refused, what reached the AI paths (phrase-rule candidates),
// clarify outcomes, and totals per path and outcome.
const fs = require('node:fs');
const { normalizeQuestion } = require('../backend/models/askModel');

const AI_PATHS = new Set(['checked', 'unchecked', 'sql', 'help']);

const parseDetails = (text) => {
  try {
    const d = JSON.parse(text);
    return d !== null && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
};

/**
 * groupQuestions(entries, extra?) -> [{ question, count, ...extra }], most frequent first. entries: { question, ... }.
 * Questions with the same normalised text (and the same extra key, when given) are one group; the first wording seen
 * stands for the group.
 */
const groupQuestions = (entries, extra = () => '') => {
  const groups = new Map();
  for (const e of entries) {
    const norm = normalizeQuestion(e.question ?? '');
    if (!norm) continue;
    const key = `${norm}\u0000${extra(e)}`;
    const g = groups.get(key) ?? { question: String(e.question).trim(), count: 0, extra: extra(e) };
    g.count += 1;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.question.localeCompare(b.question));
};

const cell = (v) => String(v).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const table = (head, rows) => (rows.length === 0 ? '_None._\n'
  : [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') + '\n');
const tally = (values) => {
  const counts = new Map();
  values.forEach((v) => counts.set(v, (counts.get(v) ?? 0) + 1));
  return [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
};

/** buildReport(rows, days) -> Markdown. rows: { action: 'ASK' | 'ASK_WRONG', details: JSON text }. */
const buildReport = (rows, days) => {
  const asks = rows.filter((r) => r.action === 'ASK').map((r) => parseDetails(r.details));
  const wrong = rows.filter((r) => r.action === 'ASK_WRONG').map((r) => parseDetails(r.details));
  const pick = (d) => `${d.tool ?? '(none)'} ${JSON.stringify(d.params ?? {})}`;
  const out = [`# Ask Invex review: last ${days} days`, '', `${asks.length} questions, ${wrong.length} flagged wrong.`, ''];

  out.push('## Flagged wrong (Dili mao / Not this)', '',
    table(['Count', 'Question', 'Rejected pick'], groupQuestions(wrong, pick).map((g) => [g.count, g.question, g.extra])));
  out.push('## Refused (cant_answer)', '',
    table(['Count', 'Question'], groupQuestions(asks.filter((d) => d.outcome === 'cant_answer')).map((g) => [g.count, g.question])));
  out.push('## Reached the AI (phrase rule candidates)', '',
    table(['Count', 'Question', 'Path'], groupQuestions(asks.filter((d) => AI_PATHS.has(d.via)), (d) => d.via).map((g) => [g.count, g.question, g.extra])));
  out.push('## Clarify', '',
    table(['Count', 'Question'], groupQuestions(asks.filter((d) => d.outcome === 'clarify')).map((g) => [g.count, g.question])));
  out.push('## Totals', '', '### Per path', '', table(['Path', 'Count'], tally(asks.map((d) => d.via ?? '(none)'))),
    '### Per outcome', '', table(['Outcome', 'Count'], tally(asks.map((d) => d.outcome ?? '(none)'))));
  return out.join('\n');
};

const readArgs = (argv) => {
  const days = argv.includes('--days') ? Number(argv[argv.indexOf('--days') + 1]) : 7;
  const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;
  if (!Number.isInteger(days) || days < 1 || (argv.includes('--out') && !out)) {
    throw new Error('Usage: node scripts/ask-review.js [--days <whole number of days>] [--out <file>]');
  }
  return { days, out };
};

async function main() {
  const { days, out } = readArgs(process.argv.slice(2));
  const { pool } = require('../backend/src/config/db');
  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN READ ONLY');
    ({ rows } = await client.query(
      `SELECT action, details FROM invex.activity_logs
        WHERE action IN ('ASK', 'ASK_WRONG') AND created_at > now() - make_interval(days => $1::int)
        ORDER BY id`, [days]));
    await client.query('ROLLBACK');
  } finally {
    client.release();
    await pool.end();
  }
  const report = buildReport(rows, days);
  if (out) fs.writeFileSync(out, report);
  else process.stdout.write(report);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { groupQuestions, buildReport };
