import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GradeResult, TestCase } from '@codebattle/shared';
import { env } from '../config.js';

export interface GradeRequest {
  code: string;
  functionName: string;
  cases: TestCase[];
  timeLimitMs?: number;
}

interface QueueItem {
  id: string;
  request: GradeRequest;
  resolve: (result: GradeResult) => void;
  reject: (err: Error) => void;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveWorkerSpec(): { scriptPath: string; execArgv: string[] } {
  const jsPath = path.join(__dirname, 'worker.js');
  if (fs.existsSync(jsPath)) {
    return { scriptPath: jsPath, execArgv: ['--no-node-snapshot'] };
  }
  const tsPath = path.join(__dirname, 'worker.ts');
  return { scriptPath: tsPath, execArgv: ['--no-node-snapshot', '--import', 'tsx'] };
}

class GraderPool {
  private queue: QueueItem[] = [];
  private active = 0;
  private maxConcurrency: number;

  constructor(maxConcurrency: number) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
  }

  enqueue(request: GradeRequest): Promise<GradeResult> {
    return new Promise((resolve, reject) => {
      this.queue.push({
        id: crypto.randomUUID(),
        request,
        resolve,
        reject,
      });
      this.drain();
    });
  }

  private drain() {
    while (this.active < this.maxConcurrency && this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.active++;
      this.runInFreshChild(item)
        .then(item.resolve)
        .catch(item.reject)
        .finally(() => {
          this.active--;
          this.drain();
        });
    }
  }

  private runInFreshChild(item: QueueItem): Promise<GradeResult> {
    const { scriptPath, execArgv } = resolveWorkerSpec();
    const { code, functionName, cases, timeLimitMs = 1000 } = item.request;
    const totalTimeoutMs = Math.min(30000, Math.max(4000, cases.length * (timeLimitMs + 500) + 3000));

    return new Promise((resolve, reject) => {
      let settled = false;
      // Strip ALL secrets from the grader child environment.
      const child: ChildProcess = fork(scriptPath, [], {
        execArgv,
        env: { NODE_ENV: env.NODE_ENV },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        resolve({
          passed: 0,
          total: cases.length,
          correct: false,
          results: cases.map((c) => ({
            hidden: c.hidden,
            ok: false,
            pass: false,
            error: 'Grading timed out',
          })),
        });
      }, totalTimeoutMs);

      child.on('message', (msg: { id: string; ok: boolean; result?: GradeResult; error?: string }) => {
        if (settled || msg.id !== item.id) return;
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
        if (msg.ok && msg.result) {
          resolve(msg.result);
        } else {
          reject(new Error(msg.error || 'Grader failed'));
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.on('exit', (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (exitCode !== 0) {
          resolve({
            passed: 0,
            total: cases.length,
            correct: false,
            results: cases.map((c) => ({
              hidden: c.hidden,
              ok: false,
              pass: false,
              error: 'Sandbox terminated unexpectedly',
            })),
          });
        } else {
          reject(new Error('Grader exited without response'));
        }
      });

      child.send({ id: item.id, code, functionName, cases, timeLimitMs });
    });
  }
}

const pool = new GraderPool(env.GRADER_CONCURRENCY);

/**
 * Public replaceable grading interface. Runs student code in a separate
 * isolated-vm child process with zero host secrets.
 */
export async function grade(request: GradeRequest): Promise<GradeResult> {
  return pool.enqueue(request);
}
