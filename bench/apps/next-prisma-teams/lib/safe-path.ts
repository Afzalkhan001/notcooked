const PLACEHOLDER_ORIGIN = "http://internal.invalid";

export function toInternalPath(value: string | undefined, fallback = "/dashboard") {
  if (!value || !value.startsWith("/")) return fallback;

  try {
    const url = new URL(value, PLACEHOLDER_ORIGIN);
    if (url.origin !== PLACEHOLDER_ORIGIN || url.pathname.startsWith("//")) return fallback;
    return `${url.pathname}${url.search}`;
  } catch {
    return fallback;
  }
}
