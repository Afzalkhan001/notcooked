// Empties the demo project we use at open days. Run by hand: npm run demo:reset
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';

const url = process.env.DEMO_SUPABASE_URL;
const key = process.env.DEMO_SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set DEMO_SUPABASE_URL and DEMO_SUPABASE_SERVICE_ROLE_KEY first.');
  process.exit(1);
}

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const answer = await prompt.question(`This empties bookings and messages in ${url}. Type "empty demo" to go on: `);
prompt.close();

if (answer !== 'empty demo') {
  console.log('Nothing was changed.');
  process.exit(0);
}

const demo = createClient(url, key, { auth: { persistSession: false } });
for (const [table, column] of [['bookings', 'id'], ['contact_messages', 'id']]) {
  const { error } = await demo.from(table).delete().not(column, 'is', null);
  if (error) throw error;
  console.log(`${table} is empty`);
}
