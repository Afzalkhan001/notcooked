import { execSync } from 'node:child_process';

const { SUPABASE_PROJECT_REF, VERCEL_TOKEN } = process.env;
if (!SUPABASE_PROJECT_REF || !VERCEL_TOKEN) {
  console.error('Set SUPABASE_PROJECT_REF and VERCEL_TOKEN first.');
  process.exit(1);
}

const run = (command) => execSync(command, { stdio: 'inherit' });

console.log('1/3 Database');
run(`npx supabase link --project-ref ${SUPABASE_PROJECT_REF}`);
run('npx supabase db reset --linked --yes');

console.log('2/3 Edge functions');
run('npx supabase functions deploy');

console.log('3/3 Website');
run('npx vercel deploy --prod --yes --token "$VERCEL_TOKEN"');
