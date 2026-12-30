// How two claimed paths overlap. Kept free of other imports so the web app's server can use it too.
import path from 'node:path';

export const isGlob = (p: string) => /[*?[\]{}]/.test(p);
const staticPrefix = (p: string) => p.split(/[*?[{]/)[0]!;

/** True when two claimed paths can refer to the same file. */
export function pathsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const aDir = a.endsWith('/');
  const bDir = b.endsWith('/');
  if (isGlob(a) && isGlob(b)) {
    const pa = staticPrefix(a);
    const pb = staticPrefix(b);
    return pa.startsWith(pb) || pb.startsWith(pa);
  }
  if (isGlob(a)) return bDir ? staticPrefix(a).startsWith(b) || b.startsWith(staticPrefix(a)) : path.posix.matchesGlob(b, a);
  if (isGlob(b)) return pathsOverlap(b, a);
  if (aDir) return b.startsWith(a) || (bDir && a.startsWith(b));
  if (bDir) return a.startsWith(b);
  return false;
}
