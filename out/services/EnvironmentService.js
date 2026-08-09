"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EnvironmentService = void 0;
class EnvironmentService {
    constructor() {
        this.environments = [];
        this.runtimeValues = {};
    }
    setEnvironments(environments) {
        this.environments = environments;
        if (this.activeEnvironmentId && !this.getEnvironment(this.activeEnvironmentId)) {
            this.activeEnvironmentId = environments[0]?.id;
            this.runtimeValues = {};
        }
    }
    setActiveEnvironment(id) {
        this.activeEnvironmentId = id;
    }
    clearRuntimeValues() {
        this.runtimeValues = {};
    }
    getEnvironment(id) {
        return this.environments.find(env => env.id === id);
    }
    getRuntimeValue(key) {
        return this.runtimeValues[key];
    }
    setRuntimeValue(key, value) {
        this.runtimeValues[key] = value;
    }
    deleteRuntimeValue(key) {
        delete this.runtimeValues[key];
    }
    getAllRuntimeValues() {
        return { ...this.runtimeValues };
    }
    resolveVariables(text, runtime = {}) {
        const activeEnvironment = this.activeEnvironmentId ? this.getEnvironment(this.activeEnvironmentId) : this.environments[0];
        return text.replace(/\{\{([^}]+)\}\}/g, (_, key) => {
            const runtimeValue = runtime[key] ?? this.runtimeValues[key];
            if (runtimeValue !== undefined) {
                return runtimeValue;
            }
            return activeEnvironment?.values[key] ?? '';
        });
    }
    listVariables() {
        const runtimeVars = Object.entries(this.runtimeValues).map(([name, value]) => ({ name, value, source: 'Runtime' }));
        const activeEnvironment = this.activeEnvironmentId ? this.getEnvironment(this.activeEnvironmentId) : this.environments[0];
        const envVars = Object.entries(activeEnvironment?.values ?? {}).map(([name, value]) => ({ name, value, source: 'Environment' }));
        const merged = {};
        envVars.forEach(item => {
            merged[item.name] = item;
        });
        runtimeVars.forEach(item => {
            merged[item.name] = item;
        });
        return Object.entries(merged).map(([name, data]) => ({ name, value: data.value, source: data.source }));
    }
}
exports.EnvironmentService = EnvironmentService;
//# sourceMappingURL=EnvironmentService.js.map