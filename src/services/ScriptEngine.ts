import * as path from 'path';
import { Worker } from 'worker_threads';
import { ScriptRunInput, ScriptRunOutput, ScriptTestResult, WorkerMessage } from './script/types';

export * from './script/types';

export interface ScriptRunResult extends ScriptRunOutput {
  logs: string[];
  tests: ScriptTestResult[];
}

export class ScriptExecutionError extends Error {
  /** Line of the script (1 based) where it failed, when known. */
  public readonly line: number | undefined;
  /** Everything the script produced before it failed. */
  public readonly partial: ScriptRunResult | undefined;

  constructor(message: string, line?: number, partial?: ScriptRunResult) {
    super(message);
    this.name = 'ScriptExecutionError';
    this.line = line;
    this.partial = partial;
  }

  /** " (line 3)" or an empty string, for building messages. */
  public get where(): string {
    return this.line ? ` (line ${this.line})` : '';
  }
}

export class ScriptCancelledError extends Error {
  constructor() {
    super('Script cancelled.');
    this.name = 'ScriptCancelledError';
  }
}

const DEFAULT_TIMEOUT_MS = 10000;

/**
 * Runs the pre and after scripts.
 *
 * Each script runs in its own worker thread with the full `fer` API (the same
 * shape as Postman's `pm`): variables, the request and response, tests,
 * `fer.expect`, `fer.sendRequest`, timers, async/await and a set of libraries.
 * The thread is ended when the script takes longer than the time limit, so even
 * an endless loop cannot freeze VS Code.
 *
 * The script context is NOT a security boundary, which is why Fer is disabled
 * in untrusted workspaces.
 */
export class ScriptEngine {
  private timeoutMs = DEFAULT_TIMEOUT_MS;

  public setTimeoutMs(timeoutMs: number | undefined) {
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      this.timeoutMs = timeoutMs;
    }
  }

  /**
   * Runs a script. Resolves with what the script did; rejects with a
   * ScriptExecutionError (which still carries the partial results) when the
   * script threw, or ran out of time.
   */
  public run(input: ScriptRunInput, signal?: AbortSignal): Promise<ScriptRunResult> {
    if (!input.script || !input.script.trim()) {
      return Promise.resolve({
        logs: [],
        tests: [],
        variables: input.variables,
        request: input.request,
        cookies: input.cookies,
        skipRequest: false
      });
    }

    const logs: string[] = [];
    const tests: ScriptTestResult[] = [];
    const timeoutMs = this.timeoutMs;

    return new Promise<ScriptRunResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ScriptCancelledError());
        return;
      }

      let settled = false;
      const worker = new Worker(path.join(__dirname, 'script', 'scriptWorker.js'), {
        workerData: input,
        // Scripts write through fer/console, never to the real stdout.
        stdout: true,
        stderr: true
      });

      const partial = (output?: ScriptRunOutput): ScriptRunResult => ({
        logs: [...logs],
        tests: tests.filter(Boolean),
        variables: output?.variables ?? input.variables,
        request: output?.request ?? input.request,
        cookies: output?.cookies ?? input.cookies,
        skipRequest: output?.skipRequest ?? false,
        nextRequest: output?.nextRequest
      });

      const settle = (action: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        void worker.terminate();
        action();
      };

      const onAbort = () => settle(() => reject(new ScriptCancelledError()));
      const timer = setTimeout(() => {
        const limit = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 100) / 10} seconds` : `${timeoutMs} ms`;
        settle(() => reject(new ScriptExecutionError(
          `The script was stopped because it ran longer than ${limit}. Check for a loop that never ends, a timer that is never cleared or a request that does not answer (setting: fer.scriptTimeoutMs).`,
          undefined,
          partial()
        )));
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });

      worker.on('message', (message: WorkerMessage) => {
        if (message.type === 'log') {
          logs.push(message.line);
        } else if (message.type === 'test') {
          tests[message.index] = message.result;
        } else if (message.type === 'done') {
          const output = message.output;
          settle(() => {
            if (output.error) {
              reject(new ScriptExecutionError(output.error.message, output.error.line, partial(output)));
            } else {
              resolve(partial(output));
            }
          });
        }
      });
      worker.on('error', error => {
        settle(() => reject(new ScriptExecutionError(error?.message ?? String(error), undefined, partial())));
      });
      worker.on('exit', code => {
        // Exit code 0 without a result: the script is awaiting something that can
        // never happen, and there is nothing left that could wake it up.
        const message = code === 0
          ? 'The script never finished: it is waiting (await) for a promise that is never resolved.'
          : `The script stopped unexpectedly (exit code ${code}).`;
        settle(() => reject(new ScriptExecutionError(message, undefined, partial())));
      });
    });
  }
}
