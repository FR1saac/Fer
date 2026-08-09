import * as vm from 'vm';

export interface RuntimeEnvironment {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

export interface ScriptContext {
  env: RuntimeEnvironment;
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  };
  response: {
    status: number;
    headers: Record<string, string>;
    body: any;
  };
}

export interface ScriptRunResult {
  logs: string[];
}

export class ScriptExecutionError extends Error {
  public readonly logs: string[];

  constructor(message: string, logs: string[]) {
    super(message);
    this.name = 'ScriptExecutionError';
    this.logs = logs;
  }
}

export class ScriptEngine {
  public run(script: string, context: ScriptContext): ScriptRunResult {
    if (!script || !script.trim()) {
      return { logs: [] };
    }

    const logs: string[] = [];
    const sandbox = this.createSandbox(context, logs);
    const vmContext = vm.createContext(sandbox);
    const vmScript = new vm.Script(script);
    try {
      vmScript.runInContext(vmContext, {
        timeout: 1000,
        displayErrors: true
      });
    } catch (error: any) {
      throw new ScriptExecutionError(error?.message ?? String(error), [...logs]);
    }

    return { logs };
  }

  private createSandbox(context: ScriptContext, logs: string[]) {
    const formatValue = (value: any) => {
      if (typeof value === 'string') return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    };

    const formatArgs = (args: any[]) => args.map(arg => {
      if (typeof arg === 'string') return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    }).join(' ');

    const logAssertion = (label: string, passed: boolean, details: string) => {
      logs.push(`${label} - ${passed ? 'OK' : 'FAIL'} (${details})`);
    };

    return {
      env: {
        get: (key: string) => context.env.get(key),
        set: (key: string, value: string) => context.env.set(key, value),
        delete: (key: string) => context.env.delete(key)
      },
      request: context.request,
      response: context.response,
      assert: {
        equal: (actual: any, expected: any, message?: string) => {
          const label = message ?? 'assert.equal';
          const details = `expected=${formatValue(expected)}, actual=${formatValue(actual)}`;
          if (actual !== expected) {
            logAssertion(label, false, details);
            throw new Error(label);
          }
          logAssertion(label, true, details);
        },
        true: (value: any, message?: string) => {
          const label = message ?? 'assert.true';
          const details = `actual=${formatValue(value)}`;
          if (value !== true) {
            logAssertion(label, false, details);
            throw new Error(label);
          }
          logAssertion(label, true, details);
        },
        false: (value: any, message?: string) => {
          const label = message ?? 'assert.false';
          const details = `actual=${formatValue(value)}`;
          if (value !== false) {
            logAssertion(label, false, details);
            throw new Error(label);
          }
          logAssertion(label, true, details);
        },
        exists: (value: any, message?: string) => {
          const label = message ?? 'assert.exists';
          const details = `actual=${formatValue(value)}`;
          if (value === undefined || value === null) {
            logAssertion(label, false, details);
            throw new Error(label);
          }
          logAssertion(label, true, details);
        }
      },
      random: {
        uuid: () => this.uuid(),
        int: (min: number, max: number) => this.int(min, max),
        string: (length = 12) => this.string(length)
      },
      print: (...args: any[]) => {
        logs.push(formatArgs(args));
      },
      console: {
        log: (...args: any[]) => {
          logs.push(formatArgs(args));
        },
        info: (...args: any[]) => {
          logs.push(formatArgs(args));
        },
        warn: (...args: any[]) => {
          logs.push(`WARN: ${formatArgs(args)}`);
        },
        error: (...args: any[]) => {
          logs.push(`ERROR: ${formatArgs(args)}`);
        }
      }
    };
  }

  private uuid(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  private int(min: number, max: number): number {
    const lower = Math.ceil(min);
    const upper = Math.floor(max);
    return Math.floor(Math.random() * (upper - lower + 1)) + lower;
  }

  private string(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }
}
