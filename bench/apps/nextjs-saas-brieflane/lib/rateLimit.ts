import 'server-only';
import { serviceClient } from './supabase';

export async function allow(key: string, max: number, seconds: number) {
  const { data, error } = await serviceClient().rpc('take_hit', { p_key: key, p_max: max, p_seconds: seconds });
  if (error) throw error;
  return data === true;
}

export const visitorIp = (request: Request) => request.headers.get('x-real-ip') ?? 'unknown';
