#!/usr/bin/env node
/**
 * One-off move to Supabase Auth: gives every active invex.users row a Supabase sign-in with the SAME password (the
 * bcrypt hash is copied, so nobody resets anything), linked by app_metadata.invex_user_id.
 * Safe to re-run: users already linked are skipped. Reads backend/.env (needs SUPABASE_URL + SUPABASE_SECRET_KEY and
 * the database settings).
 *
 *   node scripts/import-users-to-supabase.js --dry-run   # print the plan, change nothing
 *   node scripts/import-users-to-supabase.js             # do it
 */
const { query, pool } = require('../backend/src/config/db');
const supabaseAuth = require('../backend/services/supabaseAuthService');

const dryRun = process.argv.includes('--dry-run');

async function main() {
  if (!supabaseAuth.isSupabaseAuthConfigured()) {
    throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in backend/.env first.');
  }

  const { rows: users } = await query(
    'SELECT id, username, email, password FROM invex.users WHERE is_deleted = FALSE ORDER BY id'
  );
  const accounts = await supabaseAuth.listAllUsers();
  const linkedIds = new Set(accounts.map(supabaseAuth.invexUserId).filter(Boolean));
  const byEmail = new Map(accounts.map((a) => [(a.email || '').toLowerCase(), a]));
  const tally = { created: 0, replaced: 0, alreadyLinked: 0, skipped: 0 };

  for (const u of users) {
    const who = `#${u.id} ${u.username}`;
    if (linkedIds.has(u.id)) { tally.alreadyLinked += 1; continue; }
    if (!u.email) { tally.skipped += 1; console.log(`skip    ${who}: no email (set one, then re-run)`); continue; }
    if (!/^\$2[aby]\$\d\d\$/.test(u.password || '')) { tally.skipped += 1; console.log(`skip    ${who}: password is not a bcrypt hash`); continue; }

    const email = u.email.toLowerCase();
    const existing = byEmail.get(email);
    if (existing) {
      const owner = supabaseAuth.invexUserId(existing);
      if (owner && owner !== u.id) {
        tally.skipped += 1;
        console.log(`skip    ${who}: email already signs in as user #${owner} (emails must differ)`);
        continue;
      }
      // An unlinked account with this email (for example from the old public sign-up) has a password someone else may
      // have chosen. Never link it: delete it, which also ends its sessions, and create the user's own account below.
      if (!dryRun) await supabaseAuth.deleteUser(existing.id);
      tally.replaced += 1;
      console.log(`replace ${who}: unlinked sign-in with this email removed`);
    }

    const account = dryRun
      ? { email, app_metadata: { invex_user_id: u.id } }
      : await supabaseAuth.createLinkedUser({ email: u.email, password_hash: u.password, invexId: u.id });
    byEmail.set(email, account);
    tally.created += 1;
    console.log(`create  ${who}`);
  }

  console.log(`${dryRun ? '[dry run] ' : ''}${users.length} users: ${tally.created} created `
    + `(${tally.replaced} replacing an unlinked sign-in), ${tally.alreadyLinked} already linked, ${tally.skipped} skipped.`);
}

main()
  .catch((err) => { console.error('Import failed:', err.message); process.exitCode = 1; })
  .finally(() => pool.end());
