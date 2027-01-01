// Small helpers to read files once.
import path from 'node:path';
import type { ProjectGraph } from '../../graph.js';
import type { FileRecord } from '../../types.js';
import { literals } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';

export const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
export const dirOf = (rel: string) => path.posix.dirname(rel);
export const baseOf = (rel: string) => path.posix.basename(rel);
export const within = (dir: string, rel: string) => dir === '.' || rel.startsWith(`${dir}/`);
export const isCode = (f: FileRecord | undefined) => !!f && ['ts', 'tsx', 'js', 'py'].includes(f.lang);

export function memo<T>(make: (graph: ProjectGraph) => T): (graph: ProjectGraph) => T {
  const known = new WeakMap<ProjectGraph, { value: T }>();
  return (graph) => {
    let k = known.get(graph);
    if (!k) known.set(graph, (k = { value: make(graph) }));
    return k.value;
  };
}

/** The same for one file, or one folder, of the project. */
export function perFile<T>(make: (graph: ProjectGraph, rel: string) => T): (graph: ProjectGraph, rel: string) => T {
  const known = memo(() => new Map<string, { value: T }>());
  return (graph, rel) => {
    let k = known(graph).get(rel);
    if (!k) known(graph).set(rel, (k = { value: make(graph, rel) }));
    return k.value;
  };
}

/** A quote inside a regular expression opens no text. */
const REGEX = /\/(?<=(?:[(,=:[!&|?{};+\-*%<>~^]\s{0,20}|\breturn\s{1,3})\/)(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//g;

/** Where a file holds text in backticks or triple quotes: a prompt, a template for another file. Code in there does not run here. */
const textsIn = perFile((graph, rel): Array<[from: number, to: number]> => {
  const all = flowOf(graph).text(rel);
  if (graph.files.get(rel)?.lang === 'py') return /"""|'''/.test(all) ? literals(all, 'py').filter((l) => all.slice(l.start, l.end).includes('\n')).map((l) => [l.start, l.end]) : [];
  if (!all.includes('`')) return [];
  return literals(all.replace(REGEX, (m) => m.replace(/["'`]/g, '_')), 'js').flatMap((l) => {
    let at = l.start + 1;
    return all[l.start] !== '`' ? [] : l.parts.map((p, i): [number, number] => {
      const from = at;
      at += p.length + (l.values[i]?.length ?? 0) + 3;
      return [from, from + p.length];
    });
  });
});

const lineStarts = perFile((graph, rel) => {
  let at = 0;
  return flowOf(graph).linesOf(rel).map((l) => (at += l.length + 1) - l.length - 1);
});

/** Is this place in a piece of code only text? */
export function isText(graph: ProjectGraph, u: Unit, at: number): boolean {
  const texts = textsIn(graph, u.file);
  if (!texts.length) return false;
  const place = lineStarts(graph, u.file)[flowOf(graph).line(u, at) - 1]! + at - (u.text.lastIndexOf('\n', at - 1) + 1);
  return texts.some(([from, to]) => place >= from && place < to);
}

/** The code of a file without texts of several lines. Everything else stays where it was. */
export const codeIn = perFile((graph, rel) => {
  let text = flowOf(graph).text(rel);
  for (const [from, to] of textsIn(graph, rel)) {
    const part = text.slice(from, to);
    if (part.includes('\n')) text = text.slice(0, from) + part.replace(/[^\n]/g, ' ') + text.slice(to);
  }
  return text;
});

export const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!);
