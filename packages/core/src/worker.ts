// Runs a scan or an audit in a worker with its own memory limit. A project that needs too much memory then ends with a
// message that says where it happened, instead of taking the whole server down with it.
import { totalmem } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { auditProject, type AuditOptions, type AuditResult } from './audit.js';
import { scanProject, type ScanOptions, type ScanResult } from './scan.js';

type Task = { task: 'audit'; root: string; opts: AuditOptions } | { task: 'scan'; root: string; opts: ScanOptions };
type Message = { stage: string } | { result: AuditResult | ScanResult };

function memoryLimit(): number {
  const set = Number(process.env.NOTCOOKED_MEMORY_MB);
  return set > 0 ? set : Math.round(Math.min(4096, Math.max(1024, totalmem() / 2 ** 21)));
}

function start(task: Task): Promise<AuditResult | ScanResult> {
  const limit = memoryLimit();
  // This same file, or the bundle that contains it: the last lines below do the work there.
  const worker = new Worker(new URL(import.meta.url), { workerData: { notcookedTask: task }, resourceLimits: { maxOldGenerationSizeMb: limit }, stdout: true });
  return new Promise((resolve, reject) => {
    let stage = 'starting';
    worker.on('message', (m: Message) => {
      if ('stage' in m) stage = m.stage;
      else resolve(m.result);
    });
    worker.on('error', (err: NodeJS.ErrnoException) =>
      reject(
        err.code === 'ERR_WORKER_OUT_OF_MEMORY'
          ? new Error(`NotCooked ran out of memory (its limit is ${limit} MB) while ${stage}. Leave out large generated or third-party files with "ignore" in notcooked.config.json, or switch that rule off there, and try again. This is a bug in NotCooked, so please report it.`)
          : err,
      ),
    );
    worker.on('exit', (code) => reject(new Error(`NotCooked stopped with code ${code} while ${stage}.`))); // ignored once there is a result
  });
}

/** Options must be plain data: functions cannot be sent to a worker. */
export const auditApart = (root: string, opts: Omit<AuditOptions, 'fetch' | 'onStage'> = {}) => start({ task: 'audit', root, opts }) as Promise<AuditResult>;
export const scanApart = (root: string, opts: Omit<ScanOptions, 'onStage'> = {}) => start({ task: 'scan', root, opts }) as Promise<ScanResult>;

const given = isMainThread ? undefined : (workerData as { notcookedTask?: Task } | null)?.notcookedTask;
if (given && parentPort) {
  const port = parentPort;
  const onStage = (stage: string) => port.postMessage({ stage } satisfies Message);
  const result = given.task === 'audit' ? auditProject(given.root, { ...given.opts, onStage }) : scanProject(given.root, { ...given.opts, onStage });
  // A failure becomes an unhandled rejection, which reaches the caller as the worker's 'error' event.
  void result.then((r) => port.postMessage({ result: r } satisfies Message));
}
