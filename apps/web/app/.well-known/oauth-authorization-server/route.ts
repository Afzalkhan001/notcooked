import { metadata, OPEN_CORS, preflight } from '@/lib/oauth';

export const dynamic = 'force-dynamic';
export const GET = () => Response.json(metadata(), { headers: OPEN_CORS });
export const OPTIONS = preflight;
