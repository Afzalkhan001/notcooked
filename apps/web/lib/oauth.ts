// OAuth 2.1 for the remote MCP server, so Claude.ai, ChatGPT and other clients can connect with a sign-in:
// dynamic client registration (RFC 7591), authorization code with PKCE (S256 only), refresh token rotation,
// tokens bound to this server (RFC 8707). Public clients only: there are no client secrets to leak.
import { createHash } from 'node:crypto';
import { OAuthError, OAuthErrorCode, type AuthInfo } from '@modelcontextprotocol/server';
import { appUrl, hash, secret } from './auth';
import { asSystem, type Query } from './db';

export const SCOPE = 'notcooked:read';
const CODE_MINUTES = 5;
const ACCESS_MINUTES = 60;
const REFRESH_DAYS = 30;

export const mcpUrl = () => `${appUrl()}/api/mcp`;

export const metadata = () => ({
  issuer: appUrl(),
  authorization_endpoint: `${appUrl()}/oauth/authorize`,
  token_endpoint: `${appUrl()}/oauth/token`,
  registration_endpoint: `${appUrl()}/oauth/register`,
  revocation_endpoint: `${appUrl()}/oauth/revoke`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [SCOPE],
  authorization_response_iss_parameter_supported: true,
});

export class OAuthFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** https anywhere, or http to the user's own machine (desktop apps and CLIs). */
export function validRedirectUri(uri: string): boolean {
  if (uri.length > 500) return false;
  const u = URL.parse(uri);
  if (!u || u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.includes(u.hostname));
}

/** Exact match, except that the port of a loopback address may differ (RFC 8252). */
function sameRedirect(registered: string, given: string): boolean {
  if (registered === given) return true;
  const a = URL.parse(registered);
  const b = URL.parse(given);
  if (!a || !b || a.protocol !== 'http:' || !LOOPBACK.includes(a.hostname)) return false;
  return a.protocol === b.protocol && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && !b.username && !b.hash;
}

export async function registerClient(input: { client_name?: unknown; redirect_uris?: unknown }): Promise<{ client_id: string; client_name: string; redirect_uris: string[] }> {
  const uris = input.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u): u is string => typeof u === 'string' && validRedirectUri(u))) {
    throw new OAuthFailure('invalid_redirect_uri', 'redirect_uris must be 1 to 10 https addresses, or http addresses on localhost.');
  }
  const name = typeof input.client_name === 'string' ? input.client_name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 80) : '';
  const client = { client_id: secret('client'), client_name: name || 'Unnamed app', redirect_uris: uris };
  await asSystem((q) => q('insert into notcooked.oauth_clients (id, name, redirect_uris) values ($1, $2, $3)', [client.client_id, client.client_name, uris]));
  return client;
}

export interface AuthorizeRequest {
  client_id: string;
  client_name: string;
  redirect_uri: string;
  state?: string;
  code_challenge: string;
}

/**
 * Checks an authorization request. Throws while the redirect address is not known to be the client's own;
 * after that, returns `error` so the caller can send it back to the client.
 */
export async function checkAuthorize(p: Record<string, string | undefined>): Promise<{ request: AuthorizeRequest; error?: OAuthFailure }> {
  const [client] = p.client_id ? await asSystem((q) => q<{ id: string; name: string; redirect_uris: string[] }>('select id, name, redirect_uris from notcooked.oauth_clients where id = $1', [p.client_id])) : [];
  if (!client) throw new OAuthFailure('invalid_client', 'This app is not registered here. Remove the connection in the app and add it again.');
  const uri = p.redirect_uri;
  if (!uri || !validRedirectUri(uri) || !client.redirect_uris.some((r) => sameRedirect(r, uri))) throw new OAuthFailure('invalid_request', 'The return address does not match the one this app registered.');
  const request = { client_id: client.id, client_name: client.name, redirect_uri: uri, state: p.state, code_challenge: p.code_challenge ?? '' };
  let error: OAuthFailure | undefined;
  if (p.response_type !== 'code') error = new OAuthFailure('unsupported_response_type', 'Only response_type=code is supported.');
  else if (p.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(request.code_challenge)) error = new OAuthFailure('invalid_request', 'PKCE with S256 is required.');
  else if (p.resource && !isThisServer(p.resource)) error = new OAuthFailure('invalid_target', 'The token was requested for a different server.');
  return { request, error };
}

const isThisServer = (resource: string) => [mcpUrl(), appUrl()].includes(resource.replace(/\/$/, ''));

export function backTo(request: { redirect_uri: string; state?: string }, params: Record<string, string>): string {
  const url = new URL(request.redirect_uri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (request.state) url.searchParams.set('state', request.state);
  url.searchParams.set('iss', appUrl());
  return url.href;
}

export async function issueCode(userId: string, r: AuthorizeRequest): Promise<string> {
  const code = secret('code');
  await asSystem((q) =>
    q(
      `insert into notcooked.oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(mins => $8))`,
      [hash(code), r.client_id, userId, r.redirect_uri, r.code_challenge, mcpUrl(), SCOPE, CODE_MINUTES],
    ),
  );
  return code;
}

async function issueTokens(q: Query, t: { family: string; client_id: string; user_id: string; resource: string; scope: string }) {
  const access = secret('at');
  const refresh = secret('rt');
  for (const [kind, token, minutes] of [
    ['access', access, ACCESS_MINUTES],
    ['refresh', refresh, REFRESH_DAYS * 24 * 60],
  ] as const) {
    await q(
      `insert into notcooked.oauth_tokens (token_hash, kind, family, client_id, user_id, resource, scope, expires_at) values ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(mins => $8))`,
      [hash(token), kind, t.family, t.client_id, t.user_id, t.resource, t.scope, minutes],
    );
  }
  await q('update notcooked.oauth_clients set last_used_at = now() where id = $1', [t.client_id]);
  await q(`delete from notcooked.oauth_tokens where expires_at < now() - interval '1 day'`);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MINUTES * 60, refresh_token: refresh, scope: t.scope };
}

const badGrant = (m: string) => new OAuthFailure('invalid_grant', m);

export async function exchange(p: Record<string, string | undefined>) {
  if (p.resource && !isThisServer(p.resource)) throw new OAuthFailure('invalid_target', 'The token was requested for a different server.');
  // Revoking a stolen family has to be saved even though the request fails, so failures are returned, then thrown.
  const result = await asSystem(async (q): Promise<OAuthFailure | Awaited<ReturnType<typeof issueTokens>>> => {
    if (p.grant_type === 'authorization_code') {
      if (!p.code || !p.code_verifier) return new OAuthFailure('invalid_request', 'code and code_verifier are required.');
      const [code] = await q('select *, expires_at > now() as fresh from notcooked.oauth_codes where code_hash = $1 for update', [hash(p.code)]);
      if (!code || code.client_id !== p.client_id) return badGrant('Unknown code.');
      if (code.used_at) {
        await q('delete from notcooked.oauth_tokens where family = $1', [code.family]);
        return badGrant('This code was already used.');
      }
      if (!code.fresh) return badGrant('This code has expired.');
      if (code.redirect_uri !== p.redirect_uri) return badGrant('redirect_uri does not match.');
      if (createHash('sha256').update(p.code_verifier).digest('base64url') !== code.code_challenge) return badGrant('code_verifier does not match.');
      await q('update notcooked.oauth_codes set used_at = now() where code_hash = $1', [hash(p.code)]);
      return issueTokens(q, code as any);
    }
    if (p.grant_type === 'refresh_token') {
      if (!p.refresh_token) return new OAuthFailure('invalid_request', 'refresh_token is required.');
      const [t] = await q(`select *, expires_at > now() as fresh from notcooked.oauth_tokens where token_hash = $1 and kind = 'refresh' for update`, [hash(p.refresh_token)]);
      if (!t || t.client_id !== p.client_id) return badGrant('Unknown refresh token.');
      if (t.used_at) {
        await q('delete from notcooked.oauth_tokens where family = $1', [t.family]);
        return badGrant('This refresh token was already used, so the connection was ended. Connect again.');
      }
      if (!t.fresh) return badGrant('This refresh token has expired.');
      await q('update notcooked.oauth_tokens set used_at = now() where token_hash = $1', [t.token_hash]);
      await q(`delete from notcooked.oauth_tokens where family = $1 and kind = 'access'`, [t.family]);
      return issueTokens(q, t as any);
    }
    return new OAuthFailure('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  });
  if (result instanceof OAuthFailure) throw result;
  return result;
}

/** Ends the whole connection a token belongs to. Unknown tokens are not an error (RFC 7009). */
export async function revoke(token: string): Promise<void> {
  await asSystem((q) => q('delete from notcooked.oauth_tokens where family = (select family from notcooked.oauth_tokens where token_hash = $1)', [hash(token)]));
}

/** For the MCP endpoint. */
export async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const [t] = await asSystem((q) =>
    q<{ client_id: string; user_id: string; resource: string; scope: string; exp: number }>(
      `select client_id, user_id, resource, scope, extract(epoch from expires_at)::int as exp from notcooked.oauth_tokens where token_hash = $1 and kind = 'access' and expires_at > now()`,
      [hash(token)],
    ),
  );
  if (!t) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown or expired token');
  return { token, clientId: t.client_id, scopes: t.scope.split(' '), expiresAt: t.exp, resource: new URL(t.resource), extra: { userId: t.user_id } };
}

/** CORS for endpoints that browser-based clients call. No cookies are involved, so any origin is fine. */
// notcooked-ignore cors-wildcard: OAuth and discovery endpoints are public, use bearer tokens and never read cookies
export const OPEN_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Session-Id', 'Access-Control-Expose-Headers': 'WWW-Authenticate' };
export const preflight = () => new Response(null, { status: 204, headers: OPEN_CORS });
export const oauthJson = (body: object, status = 200) => Response.json(body, { status, headers: { ...OPEN_CORS, 'Cache-Control': 'no-store' } });
export const oauthError = (err: unknown) => {
  if (err instanceof OAuthFailure) return oauthJson({ error: err.code, error_description: err.message }, err.code === 'invalid_client' ? 401 : 400);
  console.error(err);
  return oauthJson({ error: 'server_error' }, 500);
};
