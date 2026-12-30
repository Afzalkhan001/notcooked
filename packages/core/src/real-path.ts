import { realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * The one true spelling of a path: no links, no Windows short names (`RUNNER~1`). git answers with this one, so
 * comparing it with any other spelling would put a file outside its own repository. The end may not exist yet.
 */
export function realPath(p: string): string {
  const abs = path.resolve(p);
  for (let at = abs; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync.native(at), path.relative(at, abs));
    } catch {
      if (path.dirname(at) === at) return abs;
    }
  }
}
