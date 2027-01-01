// policy-true, for reading. A table of products may be open to everyone; a table of customers may not. So this looks at
// what is in the table: secrets, or contact details in a table that is about people.
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { finding, type Rule } from './rule.js';
import { finalPolicies, heldBy, orderedEvents, serverOnly, tableColumns } from './sql.js';

/** Whole names only: `token_count` is no secret. */
const SECRET = /^(?:password(?:_hash)?|hashed_password|api_?key|api_?secret|secret(?:_key)?|client_secret|(?:access|refresh|session|auth|bot)_token|private_key|webhook_secret|service_key|otp(?:_code)?|ssn|social_security_number|passport_(?:no|number)|national_id(?:_number)?|aadhaar(?:_(?:no|number))?|card_number|iban|bank_account(?:_number)?|account_number)$/i;
const CONTACT = /^(?:\w+_)?(?:e?mail|email_address|phone(?:_?number)?|mobile(?:_?number)?|whatsapp(?:_number)?|date_of_birth|birth_?date|dob|home_address|street(?:_address)?|shipping_address|billing_address|salary|diagnosis|allergies|medical_\w+|health_\w+)$/i;
const ABOUT_PEOPLE = /^(?:\w+_)?(?:users?|customers?|clients?|patients?|members?|students?|pupils?|parents?|employees?|contacts?|leads?|subscribers?|applicants?|applications|candidates?|guests?|donors?|orders?|bookings?|appointments?|invoices?|reservations?|profiles?|waitlist(?:_\w+)?|registrations?|enquir(?:y|ies)|inquir(?:y|ies)|(?:contact|form)_submissions?|submissions?|accounts?)$/i;
const OWNER = /^(?:user|owner|customer|client|member|profile|org|organi[sz]ation|tenant|team|company|workspace|clinic|school|shop|store|business|created_by|author)(?:_?id)?$/i;

export function openReads(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const events = orderedEvents(graph);
  if (!events.length) return out;
  const columns = tableColumns(graph);
  const policies = finalPolicies(graph);
  const secured = new Set<string>();
  for (const { ev } of events) if (ev.type === 'rls') for (const t of ev.name === '*' ? columns.keys() : [`${ev.schema}.${ev.name}`.toLowerCase()]) secured[ev.action === 'disable' ? 'delete' : 'add'](t);
  // Only people who were let in have an account.
  const closed = [...graph.files.keys()].some((f) => /(^|\/)supabase\/config\.toml$/.test(f) && /^\s*enable_signup\s*=\s*false/m.test(graph.read(f)));

  for (const [table, t] of columns) {
    // Without row-level security no policy counts, and rls-off reports the table.
    if (!table.startsWith('public.') || !secured.has(table)) continue;
    const mine = policies.filter((p) => p.table.toLowerCase() === table && !serverOnly(p));
    // A policy `for all` is reported already, and a restrictive one narrows all the others.
    if (mine.some((p) => (p.cmd === 'all' && !p.restrictive && (p.usingTrue || p.loginOnly)) || (p.restrictive && /^(?:select|all)$/.test(p.cmd) && !p.usingTrue))) continue;
    const open = mine.filter((p) => p.cmd === 'select' && !p.restrictive && (p.usingTrue || p.loginOnly));
    if (!open.length) continue;
    const readers = heldBy(events, 'public', t.name, 'select');
    const toAll = open.find((p) => p.usingTrue && readers.has('anon') && (p.roles.includes('public') || p.roles.includes('anon')));
    const toAccounts = open.find((p) => readers.has('authenticated') && p.roles.some((r) => r === 'public' || r === 'authenticated'));
    const p = toAll ?? (closed ? undefined : toAccounts);
    if (!p) continue;
    const secret = t.columns.filter((c) => SECRET.test(c));
    const contact = ABOUT_PEOPLE.test(t.name) ? t.columns.filter((c) => CONTACT.test(c)) : [];
    if (!secret.length && !contact.length) continue;
    const owner = t.columns.find((c) => OWNER.test(c));
    // Colleagues may see a list of customers. It is clearer when the row says whose it is and the policy ignores that.
    if (!toAll && !secret.length && !owner && contact.length < 2) continue;
    const shown = [...secret, ...contact].slice(0, 3);
    out.push(
      finding(
        rule,
        p.file,
        p.line,
        `Policy "${p.name}" lets ${toAll ? 'everyone on the internet, without an account,' : 'everyone who signs up'} read all rows of ${p.table}, including ${shown.join(', ')}.`,
        `${owner ? `Show people their own rows only: \`using (auth.uid() = ${owner})\`, or a check of their team.` : 'Limit it to the people who need it, for example with a role check.'} If part of the table is meant to be public, put those columns in a view or a table of their own.`,
        toAll || secret.length ? 'high' : 'medium',
      ),
    );
  }
  return out;
}
