// Functions that a framework calls with an error nobody caught. There is no `except` or `catch` in them: the error is a parameter.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isTestFile } from '../util.js';
import { flowOf, type Flow, type Unit } from './taint.js';

export interface Caught {
  name: string;
  /** What is caught: `SQLAlchemyError`. Empty when the code does not say. */
  type: string;
  at: number;
}

/** Errors whose text holds the command, table names, and often the values people typed in. */
export const DATABASE_ERROR = /\b(?:SQLAlchemyError|DBAPIError|OperationalError|IntegrityError|ProgrammingError|StatementError|\w*(?:DB|Database|Postgres|MySQL|PyMongo|Sqlite)\w*Error)\b|\b(?:psycopg2?|asyncpg|sqlite3|pymysql|MySQLdb|pymongo|oracledb)\s*\./;

const DECORATED = /@(?:\w+\.)*(exception_handler|(?:app_)?error_?handler|exception)\s*\(([^()\n]*)\)[^\n]*\n(?:[ \t]*@[^\n]*\n)*\s*(?:async\s+)?def\s+\w+\s*\(/g;
const IN_JS = /\.\s*(?:onError|setErrorHandler)\s*\(\s*(?:async\s+)?(?:function\b\s*[\w$]*\s*)?(?:\(\s*)?(?:\{[^{}]*\b(error)\b|([A-Za-z_$][\w$]*))/g;

/** The errors that are handed to functions in this unit. */
export function handedErrors(graph: ProjectGraph, u: Unit): Caught[] {
  if (u.lang === 'js') return [...u.text.matchAll(IN_JS)].map((m) => ({ name: (m[1] ?? m[2])!, type: '', at: m.index }));
  const out: Caught[] = [];
  for (const m of u.text.matchAll(DECORATED)) {
    const name = errorAmong(splitArgs(insideParens(u.text, m.index + m[0].length - 1)));
    const type = typeOf(m[2]!, m[1] === 'exception_handler');
    if (name && type) out.push({ name, type, at: m.index });
  }
  const type = u.owner && u.name === 'process_exception' ? 'Exception' : u.name && registered(graph).get(u.name);
  const name = type && errorAmong(u.params.map((p) => `${p.names[0]?.name ?? ''}: ${p.type}`));
  if (type && name) out.push({ name, type, at: 0 });
  return out;
}

/** Flask gives handlers of a number an error with a harmless text. FastAPI hands over the one that really happened. */
const typeOf = (given: string, starlette: boolean): string => (/^\s*(?:\d+|(?:status\.)?HTTP_\d+\w*|HTTPStatus\.\w+)\s*$/.test(given) ? (starlette && /5\d\d|INTERNAL/.test(given) ? 'Exception' : '') : given.trim());

/** `(request, exc)`, `(error)`, `(exc, context)`, `(self, request, exception)`. */
function errorAmong(params: string[]): string | undefined {
  const all = params.map((p) => /^\s*(\w+)\s*(?::\s*([\s\S]*))?$/.exec(p)).filter((m) => m && !/^(?:self|cls)$/.test(m[1]!)) as RegExpExecArray[];
  const clear = all.find((m) => /(?:Error|Exception)\b/.test(m[2] ?? '')) ?? all.find((m) => /^_?(?:e|ex|exc|err|error|exception|\w+_(?:err|error|exc|exception))$/.test(m[1]!));
  return (clear ?? all[all.length > 1 ? 1 : 0])?.[1];
}

const cache = new WeakMap<ProjectGraph, Map<string, string>>();

/** Handlers that are passed by name: `app.add_exception_handler(IntegrityError, broken_row)`. Their name, and the error they get. */
function registered(graph: ProjectGraph): Map<string, string> {
  const before = cache.get(graph);
  if (before) return before;
  const out = new Map<string, string>();
  cache.set(graph, out);
  const flow: Flow = flowOf(graph);
  const add = (type: string, handler: string) => {
    const name = /(\w+)\s*$/.exec(handler)?.[1];
    if (name && typeOf(type, true)) out.set(name, typeOf(type, true));
  };
  for (const [file, f] of graph.files) {
    if (f.lang !== 'py' || isTestFile(file) || !/exception_handler|error_handler|EXCEPTION_HANDLER/.test(graph.read(file))) continue;
    const text = flow.text(file);
    for (const m of text.matchAll(/\.\s*(?:add_exception_handler|register_error_handler|add_error_handler)\s*\(/g)) {
      const [type, handler] = splitArgs(insideParens(text, m.index + m[0].length - 1));
      if (type && handler) add(type, handler);
    }
    for (const m of text.matchAll(/\bexception_handlers\s*=\s*\{/g))
      for (const pair of splitArgs(insideParens(text, m.index + m[0].length - 1))) {
        const [type, handler] = pair.split(':');
        if (type && handler) add(type, handler);
      }
    // Django REST framework names its handler in the settings.
    for (const m of text.matchAll(/["']EXCEPTION_HANDLER["']\s*:\s*["']([\w.]+)["']/g)) add('Exception', m[1]!);
  }
  return out;
}
