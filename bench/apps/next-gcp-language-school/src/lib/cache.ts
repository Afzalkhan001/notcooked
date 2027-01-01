type Entry = { value: unknown; expiresAt: number };

const MAX_ENTRIES = 2000;
const entries = new Map<string, Entry>();

export async function remember<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const known = entries.get(key);
  if (known && known.expiresAt > Date.now()) return known.value as T;

  const value = await load();
  if (entries.size >= MAX_ENTRIES) entries.clear();
  entries.set(key, { value, expiresAt: Date.now() + seconds * 1000 });
  return value;
}

export function forget(key: string) {
  entries.delete(key);
}
