export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`The setting ${name} is missing`);
  }
  return value;
}
