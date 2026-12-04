import * as vm from 'vm';
import { parentPort, workerData } from 'worker_threads';
import { real, ScriptSandbox, SkipRequestSignal } from './sandbox';
import { SCRIPT_FILE_NAME, ScriptRunInput, WorkerMessage } from './types';

/**
 * Runs one script in its own thread.
 *
 * Being in a separate thread is what makes scripts safe to write freely: a loop
 * that never ends, a timer that is never cleared or a request that hangs can
 * always be stopped by the extension, which simply ends this thread.
 *
 * The script runs directly in this thread's JavaScript world (not in a nested
 * vm context), so objects behave exactly as scripts expect: `x instanceof
 * Array`, `error instanceof Error` and the bundled libraries all agree.
 */

const post = (message: WorkerMessage) => parentPort?.postMessage(message);
const pause = (milliseconds: number) => new Promise<void>(resolve => real.setTimeout(resolve, milliseconds));

function findScriptLine(error: any): number | undefined {
  const match = new RegExp(`${SCRIPT_FILE_NAME.replace('.', '[.]')}:([0-9]+)`).exec(String(error?.stack ?? ''));
  return match ? Number(match[1]) : undefined;
}

function describe(error: any): string {
  if (error === undefined || error === null) {
    return 'Unknown error';
  }
  const message = typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
  const name = typeof error === 'object' ? error.name : undefined;
  if (name === 'SyntaxError') {
    return `Syntax error: ${message}`;
  }
  return name && name !== 'Error' ? `${name}: ${message}` : message;
}

async function main() {
  const input = workerData as ScriptRunInput;
  const sandbox = new ScriptSandbox(input, {
    log: line => post({ type: 'log', line }),
    test: (index, result) => post({ type: 'test', index, result })
  });

  // Errors in promises nobody awaits must fail the script instead of vanishing.
  process.on('unhandledRejection', reason => sandbox.reportAsyncError(reason));
  process.on('uncaughtException', error => sandbox.reportAsyncError(error));

  let failure: unknown;
  try {
    // Make fer, console, require, the tracked timers, ... visible as globals.
    const globals = sandbox.createGlobals();
    for (const name of Object.keys(globals)) {
      const descriptor = Object.getOwnPropertyDescriptor(globals, name) as PropertyDescriptor;
      Object.defineProperty(globalThis, name, { ...descriptor, configurable: true });
    }

    // Wrapping in an async function allows `await` and `return` at the top level.
    // The wrapper starts on the same line as the script, so line numbers match.
    // Its parameters hide the Node internals a request script has no use for.
    const script = new vm.Script(
      `(async (process, global, module, exports, __dirname, __filename) => {${input.script}\n})()`,
      { filename: SCRIPT_FILE_NAME }
    );
    await script.runInThisContext();
  } catch (error) {
    failure = error;
  }

  // Like Postman: wait for timers, requests and async tests the script started.
  while (failure === undefined && sandbox.asyncError === undefined && sandbox.pending > 0) {
    await pause(2);
  }
  // One more turn so a rejection that just happened is noticed.
  await pause(0);

  const error = failure ?? sandbox.asyncError;
  sandbox.dispose();

  if (error === undefined || error instanceof SkipRequestSignal) {
    post({ type: 'done', output: sandbox.collectOutput() });
  } else {
    post({ type: 'done', output: sandbox.collectOutput({ message: describe(error), line: findScriptLine(error) }) });
  }
}

void main();
