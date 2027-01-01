import { config } from '../config';
import { query, queryOne } from '../db';
import { hmac, randomToken, sha256 } from '../lib/crypto';
import { HttpError } from '../lib/errors';
import { putObject } from '../lib/s3';

export interface Company {
  id: number;
  name: string;
  ownerId: number;
}

interface CompanyEvent {
  type: 'parcel.updated' | 'callback.test';
  trackingCode?: string;
  status?: string;
}

const COMPANY_COLUMNS = 'id, name, owner_id AS "ownerId"';

export async function getOwnedCompany(userId: number): Promise<Company> {
  const company = await queryOne<Company>(`SELECT ${COMPANY_COLUMNS} FROM companies WHERE owner_id = $1`, [userId]);
  if (!company) throw new HttpError(403, 'Only the owner of a company account can do this');
  return company;
}

export function findCompanyByKey(apiKey: string): Promise<Company | null> {
  return queryOne<Company>(`SELECT ${COMPANY_COLUMNS} FROM companies WHERE api_key_hash = $1`, [sha256(apiKey)]);
}

export async function createApiKey(companyId: number): Promise<string> {
  const apiKey = `pwk_${randomToken(24)}`;
  await query('UPDATE companies SET api_key_hash = $1 WHERE id = $2', [sha256(apiKey), companyId]);
  return apiKey;
}

export async function saveCallback(companyId: number, url: string): Promise<string> {
  const secret = randomToken();
  await query('UPDATE companies SET callback_url = $1, callback_secret = $2 WHERE id = $3', [url, secret, companyId]);
  return secret;
}

export async function saveLogo(companyId: number, image: Buffer): Promise<string> {
  const key = `logos/${companyId}.png`;
  await putObject({ bucket: config.webBucket, key, body: image, contentType: 'image/png' });
  await query('UPDATE companies SET logo_key = $1 WHERE id = $2', [key, companyId]);
  return key;
}

export async function notifyCompany(companyId: number, event: CompanyEvent): Promise<boolean> {
  const company = await queryOne<{ callback_url: string | null; callback_secret: string }>(
    'SELECT callback_url, callback_secret FROM companies WHERE id = $1',
    [companyId],
  );
  if (!company?.callback_url) return false;

  const body = JSON.stringify({ ...event, sentAt: new Date().toISOString() });
  try {
    const response = await fetch(company.callback_url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-parcelway-signature': hmac(company.callback_secret, body),
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch (error) {
    console.warn(`Callback for company ${companyId} failed`, error);
    return false;
  }
}
