interface Entry {
  value: unknown;
  until: number;
}

const MAX_ENTRIES = 500;
const entries = new Map<string, Entry>();

/** Keeps the answer of a slow query in the memory of the function for a few seconds. */
export async function remember<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const hit = entries.get(key);
  if (hit && hit.until > Date.now()) return hit.value as T;

  const value = await load();
  if (entries.size >= MAX_ENTRIES) entries.clear();
  entries.set(key, { value, until: Date.now() + seconds * 1000 });
  return value;
}
