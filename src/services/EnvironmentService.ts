import { EnvironmentFile } from '../types';

export class EnvironmentService {
  private environments: EnvironmentFile[] = [];
  private runtimeValues: Record<string, string> = {};
  private activeEnvironmentId: string | undefined;

  public setEnvironments(environments: EnvironmentFile[]) {
    this.environments = environments;
    if (this.activeEnvironmentId && !this.getEnvironment(this.activeEnvironmentId)) {
      this.activeEnvironmentId = environments[0]?.id;
      this.runtimeValues = {};
    }
  }

  public setActiveEnvironment(id: string | undefined) {
    this.activeEnvironmentId = id;
  }

  public clearRuntimeValues() {
    this.runtimeValues = {};
  }

  public getEnvironment(id: string): EnvironmentFile | undefined {
    return this.environments.find(env => env.id === id);
  }

  public getRuntimeValue(key: string): string | undefined {
    return this.runtimeValues[key];
  }

  public setRuntimeValue(key: string, value: string) {
    this.runtimeValues[key] = value;
  }

  public deleteRuntimeValue(key: string) {
    delete this.runtimeValues[key];
  }

  public getAllRuntimeValues(): Record<string, string> {
    return { ...this.runtimeValues };
  }

  public resolveVariables(text: string, runtime: Record<string, string> = {}): string {
    const activeEnvironment = this.activeEnvironmentId ? this.getEnvironment(this.activeEnvironmentId) : this.environments[0];
    return text.replace(/\{\{([^}]+)\}\}/g, (_, key) => {
      const runtimeValue = runtime[key] ?? this.runtimeValues[key];
      if (runtimeValue !== undefined) {
        return runtimeValue;
      }
      return activeEnvironment?.values[key] ?? '';
    });
  }

  public listVariables(): Array<{ name: string; value: string; source: 'Environment' | 'Runtime' }> {
    const runtimeVars = Object.entries(this.runtimeValues).map(([name, value]) => ({ name, value, source: 'Runtime' as const }));
    const activeEnvironment = this.activeEnvironmentId ? this.getEnvironment(this.activeEnvironmentId) : this.environments[0];
    const envVars = Object.entries(activeEnvironment?.values ?? {}).map(([name, value]) => ({ name, value, source: 'Environment' as const }));

    const merged: Record<string, { value: string; source: 'Environment' | 'Runtime' }> = {};
    envVars.forEach(item => {
      merged[item.name] = item;
    });
    runtimeVars.forEach(item => {
      merged[item.name] = item;
    });

    return Object.entries(merged).map(([name, data]) => ({ name, value: data.value, source: data.source }));
  }
}
