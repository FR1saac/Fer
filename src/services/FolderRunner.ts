import { FolderRunEntry, FolderRunSummary, RequestFile } from '../types';
import { RequestRunner, RunOptions, RunResult } from './RequestRunner';

/** A safety net against scripts that send the run in circles with setNextRequest(). */
const MAX_REQUESTS_PER_RUN = 1000;

export interface FolderRunOptions {
  folderPath: string;
  /** The requests to run, in order. */
  requestPaths: string[];
  /** How many times to go through the list (at least 1). */
  iterations?: number;
  /** Stop the whole run at the first request that fails. */
  stopOnFailure?: boolean;
  signal?: AbortSignal;
  /** Loads a request file. */
  readRequest: (requestPath: string) => Promise<RequestFile>;
  /** Everything a single request needs to run: its folder scripts, cookies, saving variables... */
  requestOptions: (requestPath: string) => Promise<RunOptions> | RunOptions;
  /** Called right before a request is run. */
  onRequestStart?: (info: { index: number; iteration: number; requestPath: string }) => void;
  /** Called with the result of every request, as soon as it is known. */
  onEntry?: (entry: FolderRunEntry, result: RunResult | undefined) => void;
}

/**
 * Runs the requests of a folder one after another, like a collection run.
 *
 * - fer.variables values are carried from one request to the next.
 * - fer.execution.setNextRequest('name') jumps to that request;
 *   fer.execution.setNextRequest(null) ends the run.
 */
export class FolderRunner {
  constructor(private readonly requestRunner: RequestRunner) {}

  public async run(options: FolderRunOptions): Promise<FolderRunSummary> {
    const started = Date.now();
    const iterations = Math.max(1, Math.min(1000, Math.floor(Number(options.iterations) || 1)));
    const summary: FolderRunSummary = {
      folderPath: options.folderPath,
      requests: 0,
      failedRequests: 0,
      passedTests: 0,
      failedTests: 0,
      skippedTests: 0,
      durationMs: 0,
      cancelled: false
    };
    const finish = (reason?: string): FolderRunSummary => {
      summary.durationMs = Date.now() - started;
      if (reason) {
        summary.stoppedBecause = reason;
      }
      return summary;
    };

    // Names are how scripts refer to requests in setNextRequest().
    const names = new Map<string, string>();
    const nameOf = (requestPath: string) => names.get(requestPath) ?? (requestPath.split('/').pop() ?? requestPath).replace(/\.json$/i, '');

    let locals: Record<string, unknown> = {};
    let entryIndex = 0;

    for (let iteration = 0; iteration < iterations; iteration++) {
      let position = 0;
      while (position < options.requestPaths.length) {
        if (options.signal?.aborted) {
          summary.cancelled = true;
          return finish('The run was cancelled.');
        }
        if (entryIndex >= MAX_REQUESTS_PER_RUN) {
          return finish(`The run was stopped after ${MAX_REQUESTS_PER_RUN} requests. Check for a setNextRequest() loop that never ends.`);
        }

        const requestPath = options.requestPaths[position];
        const index = entryIndex++;
        options.onRequestStart?.({ index, iteration, requestPath });

        let requestFile: RequestFile | undefined;
        let result: RunResult | undefined;
        let entry: FolderRunEntry;
        try {
          requestFile = await options.readRequest(requestPath);
          names.set(requestPath, requestFile.name);
          const requestOptions = await options.requestOptions(requestPath);
          result = await this.requestRunner.run(requestFile, {
            ...requestOptions,
            signal: options.signal,
            locals,
            folderRun: { iteration, iterationCount: iterations }
          });
          locals = result.locals;
          entry = {
            index,
            iteration,
            requestPath,
            name: requestFile.name,
            method: requestFile.request.method,
            status: result.payload.status,
            statusText: result.payload.statusText,
            timeMs: result.payload.timeMs,
            outcome: result.cancelled ? 'cancelled' : result.skipped ? 'skipped' : result.status ?? 'error',
            message: result.payload.failed ? result.payload.body : undefined,
            tests: result.payload.tests,
            logs: result.payload.scriptOutput.logs
          };
        } catch (error: any) {
          // The request file could not be read, or something unexpected broke.
          entry = {
            index,
            iteration,
            requestPath,
            name: requestFile?.name ?? nameOf(requestPath),
            method: requestFile?.request.method ?? '',
            status: 0,
            statusText: '',
            timeMs: 0,
            outcome: 'error',
            message: error?.message ?? String(error),
            tests: [],
            logs: []
          };
        }

        summary.requests++;
        for (const test of entry.tests) {
          if (test.skipped) summary.skippedTests++;
          else if (test.passed) summary.passedTests++;
          else summary.failedTests++;
        }
        if (entry.outcome === 'error') {
          summary.failedRequests++;
        }
        options.onEntry?.(entry, result);

        if (entry.outcome === 'cancelled') {
          summary.cancelled = true;
          return finish('The run was cancelled.');
        }
        if (options.stopOnFailure && entry.outcome === 'error') {
          return finish(`Stopped at the first failure: "${entry.name}".`);
        }

        // fer.execution.setNextRequest(...)
        const next = result?.nextRequest;
        if (next === null) {
          return finish(`"${entry.name}" ended the run with setNextRequest(null).`);
        }
        if (typeof next === 'string') {
          const target = options.requestPaths.findIndex(candidate => nameOf(candidate) === next || candidate === next);
          if (target === -1) {
            return finish(`"${entry.name}" asked for the request "${next}", which is not in this folder.`);
          }
          position = target;
        } else {
          position++;
        }
      }
    }

    return finish();
  }
}
