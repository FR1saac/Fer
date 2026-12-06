import { EnvironmentFile, VariableInfo } from '../types';
import { replaceVariables, ReplaceResult, stringifyVariable } from './variables';

export { extractVariableNames } from './variables';

export type ResolvedText = ReplaceResult;

/**
 * Holds the environment variables and resolves `{{variable}}` placeholders.
 *
 * A value set for one send (fer.variables.set) wins over the active
 * environment, which is the active file in `.environments/`.
 *
 * When no environment exists, values set by scripts live in memory for the
 * session.
 */
export class EnvironmentService {
  private environments: EnvironmentFile[] = [];
  private runtimeValues: Record<string, string> = {};
  private activeEnvironmentId: string | undefined;

  public setEnvironments(environments: EnvironmentFile[]) {
    this.environments = environments;
    if (this.activeEnvironmentId && !this.getEnvironment(this.activeEnvironmentId)) {
      this.activeEnvironmentId = undefined;
    }
  }

  public setActiveEnvironment(id: string | undefined) {
    if (id !== this.activeEnvironmentId) {
      this.runtimeValues = {};
    }
    this.activeEnvironmentId = id;
  }

  public getActiveEnvironmentId(): string | undefined {
    return this.activeEnvironmentId;
  }

  public getEnvironment(id: string): EnvironmentFile | undefined {
    return this.environments.find(env => env.id === id);
  }

  public getActiveEnvironment(): EnvironmentFile | undefined {
    return this.activeEnvironmentId ? this.getEnvironment(this.activeEnvironmentId) : undefined;
  }

  /** The current environment values (a copy). */
  public getEnvironmentValues(): Record<string, string> {
    return { ...(this.getActiveEnvironment()?.values ?? this.runtimeValues) };
  }

  /**
   * Replaces all environment values (after a script changed them).
   * Returns true when the environment file changed and should be saved.
   */
  public replaceEnvironmentValues(values: Record<string, unknown>): boolean {
    const next = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, stringifyVariable(value)]));
    const current = this.getEnvironmentValues();
    const changed = JSON.stringify(sortKeys(current)) !== JSON.stringify(sortKeys(next));
    if (!changed) {
      return false;
    }

    const environment = this.getActiveEnvironment();
    if (environment) {
      environment.values = next;
      return true;
    }
    // No environment file to save to: keep the values for this session only.
    this.runtimeValues = next;
    return false;
  }

  public getValue(key: string, locals: Record<string, unknown> = {}): string | undefined {
    if (Object.prototype.hasOwnProperty.call(locals, key)) {
      return stringifyVariable(locals[key]);
    }
    const values = this.getActiveEnvironment()?.values ?? this.runtimeValues;
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      return String(values[key]);
    }
    return undefined;
  }

  /** Sets an environment variable. Returns true when the environment file changed. */
  public setValue(key: string, value: unknown): boolean {
    return this.replaceEnvironmentValues({ ...this.getEnvironmentValues(), [key]: value });
  }

  /** Deletes an environment variable. Returns true when the environment file changed. */
  public deleteValue(key: string): boolean {
    const values = this.getEnvironmentValues();
    delete values[key];
    return this.replaceEnvironmentValues(values);
  }

  public clearRuntimeValues() {
    this.runtimeValues = {};
  }

  /** Fills `{{variables}}` (including dynamic ones such as `{{$guid}}`). */
  public resolve(text: string, locals: Record<string, unknown> = {}): ResolvedText {
    return replaceVariables(text, name => this.getValue(name, locals));
  }

  public resolveVariables(text: string, locals: Record<string, unknown> = {}): string {
    return this.resolve(text, locals).text;
  }

  /** Every variable that is visible right now. */
  public listVariables(): VariableInfo[] {
    const environment = this.getActiveEnvironment();
    const source: VariableInfo['source'] = environment ? 'Environment' : 'Runtime';
    return Object.entries(environment?.values ?? this.runtimeValues)
      .map(([name, value]) => ({ name, value: String(value), source }));
  }
}

function sortKeys(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).sort(([left], [right]) => left.localeCompare(right)));
}
