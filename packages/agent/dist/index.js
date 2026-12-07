"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const ws_1 = require("ws");
const child_process_1 = require("child_process");
const fs_1 = require("fs");
const uuid_1 = require("uuid");
const os_1 = __importDefault(require("os"));
const express_1 = __importDefault(require("express"));
const ORCHESTRATOR_URL = process.env.ORCHESTRATOR_URL || 'http://localhost:4000';
const WS_URL = process.env.WS_URL || 'ws://localhost:4000';
const AGENT_NAME = process.env.AGENT_NAME || `pi-${os_1.default.hostname()}`;
const HEARTBEAT_INTERVAL_MS = 5000;
const ACP_PORT = parseInt(process.env.ACP_PORT || '4001', 10);
const EVALUATION_ENABLED = process.env.EVALUATION_ENABLED !== 'false';
const IMPROVEMENT_ENABLED = process.env.IMPROVEMENT_ENABLED !== 'false';
let agentId = null;
let ws = null;
let activeSessions = new Map();
async function register() {
    const body = {
        name: AGENT_NAME,
        hostname: os_1.default.hostname(),
        platform: os_1.default.platform(),
        arch: os_1.default.arch(),
        capabilities: ['bash', 'read', 'write', 'custom', 'memory', 'evaluate', 'improve'],
    };
    const res = await fetch(`${ORCHESTRATOR_URL}/api/agents/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!res.ok) {
        throw new Error(`Registration failed: ${res.status}`);
    }
    const data = (await res.json());
    agentId = data.agentId;
    console.log(`Registered as agent ${agentId}`);
    return agentId;
}
function connectWs() {
    ws = new ws_1.WebSocket(`${WS_URL}`);
    ws.on('open', () => {
        if (agentId) {
            sendHeartbeat();
        }
    });
    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'task.assign') {
            handleTask(msg.task);
        }
    });
    ws.on('close', () => {
        setTimeout(connectWs, 3000);
    });
    ws.on('error', (err) => {
        console.error('WebSocket error:', err.message);
    });
}
function sendHeartbeat() {
    if (!ws || ws.readyState !== ws_1.WebSocket.OPEN || !agentId)
        return;
    const msg = {
        type: 'agent.heartbeat',
        agentId,
        status: 'idle',
    };
    ws.send(JSON.stringify(msg));
}
const heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
// ---------- Shared Memory ----------
async function writeMemory(key, value) {
    try {
        await fetch(`${ORCHESTRATOR_URL}/api/memory`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, value, agentId: agentId }),
        });
    }
    catch (err) {
        console.error('Failed to write memory:', err);
    }
}
async function readMemory(key) {
    try {
        const res = await fetch(`${ORCHESTRATOR_URL}/api/memory/${key}`);
        if (!res.ok)
            return null;
        const data = await res.json();
        return data.entry?.value ?? null;
    }
    catch (err) {
        console.error('Failed to read memory:', err);
        return null;
    }
}
// ---------- Self-Improvement ----------
async function getImprovements(taskType) {
    try {
        const res = await fetch(`${ORCHESTRATOR_URL}/api/improvements/${agentId}?taskType=${encodeURIComponent(taskType)}`);
        if (!res.ok)
            return [];
        const data = await res.json();
        return data.patterns;
    }
    catch (err) {
        console.error('Failed to get improvements:', err);
        return [];
    }
}
function applyImprovements(payload, improvements) {
    const adjusted = { ...payload };
    for (const imp of improvements) {
        const p = imp.pattern.toLowerCase();
        if (p.includes('timeout') && adjusted.timeoutMs !== undefined) {
            const match = p.match(/(\d+)\s*ms/);
            if (match) {
                adjusted.timeoutMs = Math.max(adjusted.timeoutMs, parseInt(match[1], 10));
            }
        }
        if (p.includes('retries') && adjusted.maxRetries === undefined) {
            adjusted.maxRetries = 3;
        }
        if (p.includes('avoid') && adjusted.command) {
            const avoidMatch = p.match(/avoid\s+(.+)/);
            if (avoidMatch && adjusted.command.includes(avoidMatch[1])) {
                adjusted.command = adjusted.command.replace(avoidMatch[1], '[skipped per improvement]');
            }
        }
    }
    return adjusted;
}
// ---------- Self-Evaluation ----------
function selfEvaluate(task, result, error, status) {
    let score = 'good';
    let correctness = 80;
    let efficiency = 80;
    let quality = 80;
    const lessons = [];
    let notes = '';
    if (status === 'failed' || !result) {
        score = 'poor';
        correctness = 20;
        efficiency = 20;
        quality = 20;
        notes = error || 'Task failed';
        lessons.push('Avoid this approach for similar tasks');
    }
    else if (result.exitCode !== 0) {
        score = 'fair';
        correctness = 50;
        efficiency = 60;
        quality = 50;
        notes = `Non-zero exit code: ${result.exitCode}`;
        lessons.push('Check command syntax and permissions');
    }
    else if (result.durationMs > 10000) {
        score = 'fair';
        correctness = 70;
        efficiency = 40;
        quality = 60;
        notes = `Slow execution: ${result.durationMs}ms`;
        lessons.push('Consider optimizing command or increasing timeout');
    }
    else {
        score = 'excellent';
        correctness = 95;
        efficiency = 90;
        quality = 90;
        notes = 'Task completed successfully';
    }
    return {
        taskId: task.id,
        agentId: agentId,
        score,
        correctness,
        efficiency,
        quality,
        notes,
        lessonsLearned: lessons,
    };
}
async function submitEvaluation(evalData) {
    if (!EVALUATION_ENABLED)
        return;
    try {
        const body = evalData;
        await fetch(`${ORCHESTRATOR_URL}/api/tasks/${taskIdFromEval(evalData)}/evaluate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }
    catch (err) {
        console.error('Failed to submit evaluation:', err);
    }
}
function taskIdFromEval(evalData) {
    return evalData.taskId;
}
async function executeBash(payload) {
    const start = Date.now();
    let cmd = String(payload.command || '');
    let timeout = Number(payload.timeoutMs || 30000);
    try {
        const output = (0, child_process_1.execSync)(cmd, {
            timeout,
            encoding: 'utf8',
            maxBuffer: 10 * 1024 * 1024,
        });
        return { output, exitCode: 0, durationMs: Date.now() - start };
    }
    catch (err) {
        return {
            output: err.stdout ? err.stdout.toString() : '',
            exitCode: err.status ?? 1,
            durationMs: Date.now() - start,
        };
    }
}
async function executeRead(payload) {
    const start = Date.now();
    const file = String(payload.path || '');
    try {
        if (!(0, fs_1.existsSync)(file)) {
            return { output: `File not found: ${file}`, exitCode: 1, durationMs: Date.now() - start };
        }
        const content = (0, fs_1.readFileSync)(file, 'utf8');
        return { output: content, exitCode: 0, durationMs: Date.now() - start };
    }
    catch (err) {
        return { output: err.message, exitCode: 1, durationMs: Date.now() - start };
    }
}
async function executeWrite(payload) {
    const start = Date.now();
    const file = String(payload.path || '');
    const content = String(payload.content || '');
    try {
        (0, fs_1.writeFileSync)(file, content, 'utf8');
        return { output: `Wrote ${content.length} bytes to ${file}`, exitCode: 0, durationMs: Date.now() - start };
    }
    catch (err) {
        return { output: err.message, exitCode: 1, durationMs: Date.now() - start };
    }
}
async function executeCustom(payload) {
    const start = Date.now();
    try {
        const output = String(payload.echo || 'custom task executed');
        return { output, exitCode: 0, durationMs: Date.now() - start };
    }
    catch (err) {
        return { output: err.message, exitCode: 1, durationMs: Date.now() - start };
    }
}
async function handleTask(task) {
    // Self-improvement: fetch relevant patterns before executing
    let adjustedPayload = { ...task.payload };
    if (IMPROVEMENT_ENABLED) {
        const improvements = await getImprovements(task.type);
        if (improvements.length > 0) {
            adjustedPayload = applyImprovements(adjustedPayload, improvements);
            console.log(`Applied ${improvements.length} improvement(s) for task ${task.id}`);
        }
    }
    // Shared memory: check for relevant context before executing
    const memKey = `task:${task.type}:${task.id}`;
    const memValue = await readMemory(memKey);
    if (memValue) {
        console.log(`Task ${task.id} found shared memory context`);
    }
    let result = null;
    let error = null;
    let status = 'completed';
    const effectiveTimeout = Number(adjustedPayload.timeoutMs || task.timeoutMs);
    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), effectiveTimeout);
    try {
        switch (task.type) {
            case 'bash':
                result = await executeBash(adjustedPayload);
                break;
            case 'read':
                result = await executeRead(adjustedPayload);
                break;
            case 'write':
                result = await executeWrite(adjustedPayload);
                break;
            case 'custom':
                result = await executeCustom(adjustedPayload);
                break;
            default:
                error = `Unknown task type: ${task.type}`;
                status = 'failed';
        }
    }
    catch (err) {
        error = err.message;
        status = 'failed';
    }
    finally {
        clearTimeout(timeoutTimer);
    }
    // Self-evaluation: evaluate own performance
    const evalData = selfEvaluate(task, result, error, status);
    await submitEvaluation(evalData);
    // Shared memory: write result to shared memory for other agents
    await writeMemory(`task:result:${task.id}`, {
        status,
        result,
        error,
        agentId,
        evaluatedAt: new Date().toISOString(),
    });
    const resultMsg = {
        type: 'task.result',
        taskId: task.id,
        agentId: agentId,
        result,
        error,
        status,
    };
    if (ws && ws.readyState === ws_1.WebSocket.OPEN) {
        ws.send(JSON.stringify(resultMsg));
    }
}
// ---------- ACP ----------
function acpResponse(id, result) {
    return { jsonrpc: '2.0', id, result };
}
function acpError(id, code, message) {
    return { jsonrpc: '2.0', id, error: { code, message } };
}
function handleAcpMessage(message) {
    const { jsonrpc, id, method, params } = message;
    if (jsonrpc !== '2.0') {
        return acpError(id, -32600, 'Invalid Request');
    }
    switch (method) {
        case 'initialize': {
            const req = params;
            const resp = {
                protocolVersion: '1.0',
                serverInfo: { name: 'pi-agent', version: '0.1.0' },
                capabilities: ['bash', 'read', 'write', 'custom', 'memory', 'evaluate', 'improve'],
            };
            return acpResponse(id, resp);
        }
        case 'session/new': {
            const req = params;
            const sessionId = (0, uuid_1.v4)();
            activeSessions.set(sessionId, {
                model: req.model,
                directory: req.directory,
            });
            const resp = { sessionId };
            return acpResponse(id, resp);
        }
        case 'session/prompt': {
            const req = params;
            const session = activeSessions.get(req.sessionId);
            if (!session) {
                return acpError(id, -32600, 'Session not found');
            }
            const promptId = (0, uuid_1.v4)();
            const taskId = (0, uuid_1.v4)();
            fetch(`${ORCHESTRATOR_URL}/api/tasks`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 'custom',
                    payload: { echo: req.prompt },
                    timeoutMs: 30000,
                }),
            }).catch(() => { });
            const resp = { messageId: promptId };
            return acpResponse(id, resp);
        }
        default:
            return acpError(id, -32601, `Method not found: ${method}`);
    }
}
const acpApp = (0, express_1.default)();
acpApp.use(express_1.default.json());
acpApp.post('/acp/rpc', (req, res) => {
    const result = handleAcpMessage(req.body);
    res.json(result);
});
acpApp.listen(ACP_PORT, () => {
    console.log(`ACP server listening on port ${ACP_PORT}`);
});
// ---------- Main ----------
async function main() {
    await register();
    connectWs();
    process.on('unhandledRejection', (err) => {
        console.error('Unhandled rejection:', err);
    });
    process.on('SIGINT', () => {
        clearInterval(heartbeatTimer);
        process.exit(0);
    });
}
main().catch((err) => {
    console.error('Agent startup failed:', err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map