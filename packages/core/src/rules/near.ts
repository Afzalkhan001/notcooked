// The files that belong together with one file: a server and its sign-in check are often written in two.
import type { ProjectGraph } from '../graph.js';

/** This file, what it imports (two steps), and the files that import it. */
export function around(graph: ProjectGraph, file: string): string[] {
  const near = new Set([file]);
  const targets = (rel: string) => (graph.files.get(rel)?.facts.imports ?? []).flatMap((i) => graph.resolve(rel, i).target ?? []).filter((t) => graph.files.has(t));
  for (let hop = 0; hop < 2; hop++) for (const rel of [...near]) for (const t of targets(rel)) near.add(t);
  for (const rel of graph.files.keys()) if (/\.(?:py|[cm]?[jt]sx?)$/.test(rel) && targets(rel).includes(file)) near.add(rel);
  return [...near];
}
