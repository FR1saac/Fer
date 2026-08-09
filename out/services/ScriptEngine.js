"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ScriptEngine = exports.ScriptExecutionError = void 0;
const vm = __importStar(require("vm"));
class ScriptExecutionError extends Error {
    constructor(message, logs) {
        super(message);
        this.name = 'ScriptExecutionError';
        this.logs = logs;
    }
}
exports.ScriptExecutionError = ScriptExecutionError;
class ScriptEngine {
    run(script, context) {
        if (!script || !script.trim()) {
            return { logs: [] };
        }
        const logs = [];
        const sandbox = this.createSandbox(context, logs);
        const vmContext = vm.createContext(sandbox);
        const vmScript = new vm.Script(script);
        try {
            vmScript.runInContext(vmContext, {
                timeout: 1000,
                displayErrors: true
            });
        }
        catch (error) {
            throw new ScriptExecutionError(error?.message ?? String(error), [...logs]);
        }
        return { logs };
    }
    createSandbox(context, logs) {
        const formatValue = (value) => {
            if (typeof value === 'string')
                return value;
            try {
                return JSON.stringify(value);
            }
            catch {
                return String(value);
            }
        };
        const formatArgs = (args) => args.map(arg => {
            if (typeof arg === 'string')
                return arg;
            try {
                return JSON.stringify(arg);
            }
            catch {
                return String(arg);
            }
        }).join(' ');
        const logAssertion = (label, passed, details) => {
            logs.push(`${label} - ${passed ? 'OK' : 'FAIL'} (${details})`);
        };
        return {
            env: {
                get: (key) => context.env.get(key),
                set: (key, value) => context.env.set(key, value),
                delete: (key) => context.env.delete(key)
            },
            request: context.request,
            response: context.response,
            assert: {
                equal: (actual, expected, message) => {
                    const label = message ?? 'assert.equal';
                    const details = `expected=${formatValue(expected)}, actual=${formatValue(actual)}`;
                    if (actual !== expected) {
                        logAssertion(label, false, details);
                        throw new Error(label);
                    }
                    logAssertion(label, true, details);
                },
                true: (value, message) => {
                    const label = message ?? 'assert.true';
                    const details = `actual=${formatValue(value)}`;
                    if (value !== true) {
                        logAssertion(label, false, details);
                        throw new Error(label);
                    }
                    logAssertion(label, true, details);
                },
                false: (value, message) => {
                    const label = message ?? 'assert.false';
                    const details = `actual=${formatValue(value)}`;
                    if (value !== false) {
                        logAssertion(label, false, details);
                        throw new Error(label);
                    }
                    logAssertion(label, true, details);
                },
                exists: (value, message) => {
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
                int: (min, max) => this.int(min, max),
                string: (length = 12) => this.string(length)
            },
            print: (...args) => {
                logs.push(formatArgs(args));
            },
            console: {
                log: (...args) => {
                    logs.push(formatArgs(args));
                },
                info: (...args) => {
                    logs.push(formatArgs(args));
                },
                warn: (...args) => {
                    logs.push(`WARN: ${formatArgs(args)}`);
                },
                error: (...args) => {
                    logs.push(`ERROR: ${formatArgs(args)}`);
                }
            }
        };
    }
    uuid() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = (Math.random() * 16) | 0;
            const v = c === 'x' ? r : (r & 0x3) | 0x8;
            return v.toString(16);
        });
    }
    int(min, max) {
        const lower = Math.ceil(min);
        const upper = Math.floor(max);
        return Math.floor(Math.random() * (upper - lower + 1)) + lower;
    }
    string(length) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        let result = '';
        for (let i = 0; i < length; i++) {
            result += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return result;
    }
}
exports.ScriptEngine = ScriptEngine;
//# sourceMappingURL=ScriptEngine.js.map