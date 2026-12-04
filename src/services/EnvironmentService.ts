import { EnvironmentFile, VariableInfo } from '../types';
import { replaceVariables, ReplaceResult, stringifyVariable } from './variables';

export { extractVariableNames } from './variables';

export type ResolvedText = ReplaceResult;
export type PersistentScope = 'environment' | 'globals' | 'collection';

/**
 * Holds every variable scope and resolves `{{variable}}` placeholders.
 *
 * Like in Postman, the narrowest scope wins:
 *   local (one send)  >  environment  >  collection  >  globals
 *
 * - environment: the active file in `.environments/`
 * - collection:  `.request/_variables.json`, shared by all requests
 * - globals:     `.environments/_globals.json`, shared by all environments
 *
 * When no environment exists, "environment" values set by scripts live in
 * memory for the session.
 */
export class EnvironmentService {
  private environments: EnvironmentFile[] = [];
  private runtimeValues: Record<string, string> = {};
  private globalValues: Record<string, string> = {};
  private collectionValues: Record<string, string> = {};
  private activeEnvironmentId: string | undefined;

  public setEnvironments(environments: EnvironmentFile[]) {
    this.environments = environments;
    if (this.activeEnvironmentId && !this.getEnvironment(this.activeEnvironmentId)) {
      this.activeEnvironmentId = undefined;
    }
  }

  public setGlobals(values: Record<string, string>) {
    this.globalValues = { ...values };
  }

  public setCollectionVariables(values: Record<string, string>) {
    this.collectionValues = { ...values };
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

  /** The current values of a scope (a copy). */
  public getScopeValues(scope: PersistentScope): Record<string, string> {
    switch (scope) {
      case 'globals':
        return { ...this.globalValues };
      case 'collection':
        return { ...this.collectionValues };
      default:
        return { ...(this.getActiveEnvironment()?.values ?? this.runtimeValues) };
    }
  }

  /**
   * Replaces all values of a scope (after a script changed them).
   * Returns true when something actually changed and should be saved.
   */
  public replaceScopeValues(scope: PersistentScope, values: Record<string, unknown>): boolean {
    const next = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, stringifyVariable(value)]));
    const current = this.getScopeValues(scope);
    const changed = JSON.stringify(sortKeys(current)) !== JSON.stringify(sortKeys(next));
    if (!changed) {
      return false;
    }

    if (scope === 'globals') {
      this.globalValues = next;
      return true;
    }
    if (scope === 'collection') {
      this.collectionValues = next;
      return true;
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
    for (const values of [this.getActiveEnvironment()?.values ?? this.runtimeValues, this.collectionValues, this.globalValues]) {
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        return String(values[key]);
      }
    }
    return undefined;
  }

  /** Sets a variable in the environment scope. Returns true when the environment file changed. */
  public setValue(key: string, value: unknown): boolean {
    return this.replaceScopeValues('environment', { ...this.getScopeValues('environment'), [key]: value });
  }

  /** Deletes a variable from the environment scope. Returns true when the environment file changed. */
  public deleteValue(key: string): boolean {
    const values = this.getScopeValues('environment');
    delete values[key];
    return this.replaceScopeValues('environment', values);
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

  /** Every variable that is visible right now, with the scope its value comes from. */
  public listVariables(): VariableInfo[] {
    const merged = new Map<string, VariableInfo>();
    const add = (values: Record<string, string>, source: VariableInfo['source']) => {
      for (const [name, value] of Object.entries(values)) {
        merged.set(name, { name, value: String(value), source });
      }
    };
    add(this.globalValues, 'Globals');
    add(this.collectionValues, 'Collection');
    const environment = this.getActiveEnvironment();
    if (environment) {
      add(environment.values, 'Environment');
    } else {
      add(this.runtimeValues, 'Runtime');
    }
    return Array.from(merged.values());
  }
}

function sortKeys(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).sort(([left], [right]) => left.localeCompare(right)));
}
