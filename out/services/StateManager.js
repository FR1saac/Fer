"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.StateManager = void 0;
class StateManager {
    constructor() {
        this.state = {
            requestTree: [],
            environments: [],
            targetFolderPath: '.request'
        };
    }
    getState() {
        return this.state;
    }
    setRequestTree(requestTree) {
        this.state.requestTree = requestTree;
    }
    setEnvironments(environments) {
        this.state.environments = environments;
        if (!this.state.activeEnvironmentId && environments.length) {
            this.state.activeEnvironmentId = environments[0].id;
        }
    }
    setActiveEnvironment(id) {
        this.state.activeEnvironmentId = id;
    }
    setActiveRequestPath(path) {
        this.state.activeRequestPath = path;
    }
    setActiveRequest(request) {
        this.state.activeRequest = request;
    }
    setTargetFolderPath(path) {
        this.state.targetFolderPath = path;
    }
}
exports.StateManager = StateManager;
//# sourceMappingURL=StateManager.js.map