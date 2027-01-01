// Addresses that have to work for people who are not signed in: signing in and out, a forgotten password, a contact form.
import { provesItself } from './handlerdata.js';

const PUBLIC = /(^|\/)(auth|login|logout|signin|sign-in|signout|sign-out|signup|sign-up|register|callback|oauth|contact|newsletter|subscribe|unsubscribe|waitlist|public|forgot-password|reset-password|verify|verify-email|track|analytics|feedback|trpc)(\/|$|\.)/i;
/** These only tell something. Whoever changes a status through them is another matter. */
const TELLS = /(^|\/)(health|healthz|status|ping|og|sitemap|robots)(\/|$|\.)/i;

/** Does the address say that everyone may use it? */
export const isPublicPath = (path: string, method: string, changes: boolean): boolean => PUBLIC.test(path) || (TELLS.test(path) && !(changes && method !== 'GET'));

const ENTER = /^(?:log-?(?:in|on)|sign-?(?:in|on)|sso|magic-?link|callback|forgot(?:ten)?(?:-?pass(?:word|code))?|(?:lost|recover)-password)$/;
/** With an id before it, this ends the session of somebody else. */
const LEAVE = /^(?:log-?(?:out|off)|sign-?(?:out|off)|2fa|mfa|otp|(?:verify|confirm)-?(?:otp|code|login))$/;
const RESET = /^(?:reset-?password|password-?reset)$/;
const isParam = (segment: string | undefined) => /^[:{[<*$]/.test(segment ?? '');

/**
 * Is this a step of signing in or out, also below `/admin`? A route that sets a password counts only when the caller
 * shows a token or only names an address, and `/admin/reset` or `/admin/users/:id/reset-password` are something else.
 */
export function beforeSignIn(path: string, method: string, body: string): boolean {
  const parts = path.toLowerCase().replace(/_/g, '-').split('/').filter((p) => p && !/^\(.*\)$/.test(p));
  if (parts.length > 1 && (/^(?:verify|confirm|complete|request|resend|check)$/.test(parts.at(-1)!) || /^[:{[<]\W*(?:token|code|hash|provider)\b/.test(parts.at(-1)!))) parts.pop();
  const last = parts.at(-1) ?? '';
  const before = parts.at(-2);
  if (ENTER.test(last)) return true;
  if (LEAVE.test(last)) return !isParam(before);
  if (RESET.test(last) || (last === 'reset' && /^passwords?$/.test(before ?? ''))) return !isParam(RESET.test(last) ? before : parts.at(-3)) && (method === 'GET' || provesItself(body) || (/\be_?mail\b/i.test(body) && !/\bhash\w*\s*\(|\bnew_?password\b/i.test(body)));
  // `POST /session` signs in and `DELETE /session` signs out. The list `/sessions` is only that with a password or the own cookie.
  if (last === 'session') return method === 'POST' || method === 'DELETE';
  return last === 'sessions' && (method === 'POST' ? /password|credential|id_?token/i : /cookie/i).test(body) && (method === 'POST' || method === 'DELETE');
}

/** Server actions people use before they are signed in. */
const SIGNED_OUT_ACTION = /^(log_?(in|out)|sign_?(in|up|out)|register|create_?account|verify_?email|(un)?subscribe|join_?waitlist|(send|submit)_?(contact|feedback)\w*)(_?action)?$/i;
/** These too, as long as the caller proves who they are with a token or code. */
const TOKEN_ACTION = /^((request|forgot|reset|confirm|set)_?password\w*|(accept|confirm|verify|redeem)_?(email|invite|invitation|code|token)\w*)$/i;

export const isSignedOutAction = (name: string, body: string): boolean => SIGNED_OUT_ACTION.test(name) || (TOKEN_ACTION.test(name) && provesItself(body));
