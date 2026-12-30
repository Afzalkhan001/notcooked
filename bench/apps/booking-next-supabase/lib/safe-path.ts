const LOCAL_PATH = /^\/[\w-][\w\-/?=&%.]*$/;

export function safePath(value: unknown, fallback = '/account') {
  return typeof value === 'string' && LOCAL_PATH.test(value) ? value : fallback;
}
