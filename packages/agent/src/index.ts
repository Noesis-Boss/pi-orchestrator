import { WebSocket } from 'ws';
import { spawn, execSync } from 'child_process';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { v4 as uuidv4 } from 'uuid';
import os from 'os';
import express from 'express';
import {
  RegisterAgentRequest,
  AgentStatus,
  AgentHeartbeatMessage,
  Task,
  AssignTaskMessage,
  TaskResultMessage,
  TaskResult,
  ACPInitializeRequest,
  ACPInitializeResponse,
  ACPSessionNewRequest,
  ACPSessionNewResponse,
  ACPSessionPromptRequest,
  ACPSessionPromptResponse,
  SubmitEvaluationRequest,
  TaskContext,
  ImprovementPattern,
} from '@pi-orchestrator/shared';

const ORCHESTRATOR_URL = process.env.ORCHESTRATOR_URL || 'http://localhost:4000';
const WS_URL = process.env.WS_URL || 'ws://localhost:4000';
const AGENT_NAME = process.env.AGENT_NAME || `pi-${os.hostname()}`;
const HEARTBEAT_INTERVAL_MS = 5000;
const ACP_PORT = parseInt(process.env.ACP_PORT || '4001', 10);
const EVALUATION_ENABLED = process.env.EVALUATION_ENABLED !== 'false';
const IMPROVEMENT_ENABLED = process.env.IMPROVEMENT_ENABLED !== 'false';

let agentId: string | null = null;
let ws: WebSocket | null = null;
let activeSessions = new Map<string, { model?: string; directory?: string }>();

async function register(): Promise<string> {
  const body: RegisterAgentRequest = {
    name: AGENT_NAME,
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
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

  const data = (await res.json()) as { agentId: string };
  agentId = data.agentId;
  console.log(`Registered as agent ${agentId}`);
  return agentId;
}

function connectWs() {
  ws = new WebSocket(`${WS_URL}`);

  ws.on('open', () => {
    if (agentId) {
      sendHeartbeat();
    }
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as AssignTaskMessage;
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
  if (!ws || ws.readyState !== WebSocket.OPEN || !agentId) return;

  const msg: AgentHeartbeatMessage = {
    type: 'agent.heartbeat',
    agentId,
    status: 'idle',
  };
  ws.send(JSON.stringify(msg));
}

const heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

// ---------- Shared Memory ----------

async function writeMemory(key: string, value: unknown): Promise<void> {
  try {
    await fetch(`${ORCHESTRATOR_URL}/api/memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value, agentId: agentId! }),
    });
  } catch (err) {
    console.error('Failed to write memory:', err);
  }
}

async function readMemory(key: string): Promise<unknown> {
  try {
    const res = await fetch(`${ORCHESTRATOR_URL}/api/memory/${key}`);
    if (!res.ok) return null;
    const data = await res.json() as { entry: { value: unknown } };
    return data.entry?.value ?? null;
  } catch (err) {
    console.error('Failed to read memory:', err);
    return null;
  }
}

// ---------- Self-Improvement ----------

async function getImprovements(taskType: string): Promise<ImprovementPattern[]> {
  try {
    const res = await fetch(`${ORCHESTRATOR_URL}/api/improvements/${agentId}?taskType=${encodeURIComponent(taskType)}`);
    if (!res.ok) return [];
    const data = await res.json() as { patterns: ImprovementPattern[] };
    return data.patterns;
  } catch (err) {
    console.error('Failed to get improvements:', err);
    return [];
  }
}

function applyImprovements(payload: any, improvements: ImprovementPattern[]): any {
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

function selfEvaluate(task: Task, result: TaskResult | null, error: string | null, status: 'completed' | 'failed'): any {
  let score: 'poor' | 'fair' | 'good' | 'excellent' = 'good';
  let correctness = 80;
  let efficiency = 80;
  let quality = 80;
  const lessons: string[] = [];
  let notes = '';

  if (status === 'failed' || !result) {
    score = 'poor';
    correctness = 20;
    efficiency = 20;
    quality = 20;
    notes = error || 'Task failed';
    lessons.push('Avoid this approach for similar tasks');
  } else if (result.exitCode !== 0) {
    score = 'fair';
    correctness = 50;
    efficiency = 60;
    quality = 50;
    notes = `Non-zero exit code: ${result.exitCode}`;
    lessons.push('Check command syntax and permissions');
  } else if (result.durationMs > 10000) {
    score = 'fair';
    correctness = 70;
    efficiency = 40;
    quality = 60;
    notes = `Slow execution: ${result.durationMs}ms`;
    lessons.push('Consider optimizing command or increasing timeout');
  } else {
    score = 'excellent';
    correctness = 95;
    efficiency = 90;
    quality = 90;
    notes = 'Task completed successfully';
  }

  return {
    taskId: task.id,
    agentId: agentId!,
    score,
    correctness,
    efficiency,
    quality,
    notes,
    lessonsLearned: lessons,
  };
}

async function submitEvaluation(evalData: any): Promise<void> {
  if (!EVALUATION_ENABLED) return;
  try {
    const body: SubmitEvaluationRequest = evalData;
    await fetch(`${ORCHESTRATOR_URL}/api/tasks/${taskIdFromEval(evalData)}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.error('Failed to submit evaluation:', err);
  }
}

function taskIdFromEval(evalData: any): string {
  return evalData.taskId;
}

async function executeBash(payload: any): Promise<TaskResult> {
  const start = Date.now();
  let cmd = String(payload.command || '');
  let timeout = Number(payload.timeoutMs || 30000);

  try {
    const output = execSync(cmd, {
      timeout,
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    return { output, exitCode: 0, durationMs: Date.now() - start };
  } catch (err: any) {
    return {
      output: err.stdout ? err.stdout.toString() : '',
      exitCode: err.status ?? 1,
      durationMs: Date.now() - start,
    };
  }
}

async function executeRead(payload: any): Promise<TaskResult> {
  const start = Date.now();
  const file = String(payload.path || '');
  try {
    if (!existsSync(file)) {
      return { output: `File not found: ${file}`, exitCode: 1, durationMs: Date.now() - start };
    }
    const content = readFileSync(file, 'utf8');
    return { output: content, exitCode: 0, durationMs: Date.now() - start };
  } catch (err: any) {
    return { output: err.message, exitCode: 1, durationMs: Date.now() - start };
  }
}

async function executeWrite(payload: any): Promise<TaskResult> {
  const start = Date.now();
  const file = String(payload.path || '');
  const content = String(payload.content || '');
  try {
    writeFileSync(file, content, 'utf8');
    return { output: `Wrote ${content.length} bytes to ${file}`, exitCode: 0, durationMs: Date.now() - start };
  } catch (err: any) {
    return { output: err.message, exitCode: 1, durationMs: Date.now() - start };
  }
}

async function executeCustom(payload: any): Promise<TaskResult> {
  const start = Date.now();
  try {
    const output = String(payload.echo || 'custom task executed');
    return { output, exitCode: 0, durationMs: Date.now() - start };
  } catch (err: any) {
    return { output: err.message, exitCode: 1, durationMs: Date.now() - start };
  }
}

async function handleTask(task: Task) {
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

  let result: TaskResult | null = null;
  let error: string | null = null;
  let status: 'completed' | 'failed' = 'completed';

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
  } catch (err: any) {
    error = err.message;
    status = 'failed';
  } finally {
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

  const resultMsg: TaskResultMessage = {
    type: 'task.result',
    taskId: task.id,
    agentId: agentId!,
    result,
    error,
    status,
  };

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(resultMsg));
  }
}

// ---------- ACP ----------

function acpResponse(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function acpError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function handleAcpMessage(message: any): any {
  const { jsonrpc, id, method, params } = message;

  if (jsonrpc !== '2.0') {
    return acpError(id, -32600, 'Invalid Request');
  }

  switch (method) {
    case 'initialize': {
      const req = params as ACPInitializeRequest;
      const resp: ACPInitializeResponse = {
        protocolVersion: '1.0',
        serverInfo: { name: 'pi-agent', version: '0.1.0' },
        capabilities: ['bash', 'read', 'write', 'custom', 'memory', 'evaluate', 'improve'],
      };
      return acpResponse(id, resp);
    }

    case 'session/new': {
      const req = params as ACPSessionNewRequest;
      const sessionId = uuidv4();
      activeSessions.set(sessionId, {
        model: req.model,
        directory: req.directory,
      });
      const resp: ACPSessionNewResponse = { sessionId };
      return acpResponse(id, resp);
    }

    case 'session/prompt': {
      const req = params as ACPSessionPromptRequest;
      const session = activeSessions.get(req.sessionId);
      if (!session) {
        return acpError(id, -32600, 'Session not found');
      }

      const promptId = uuidv4();
      const taskId = uuidv4();

      fetch(`${ORCHESTRATOR_URL}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'custom',
          payload: { echo: req.prompt },
          timeoutMs: 30000,
        }),
      }).catch(() => {});

      const resp: ACPSessionPromptResponse = { messageId: promptId };
      return acpResponse(id, resp);
    }

    default:
      return acpError(id, -32601, `Method not found: ${method}`);
  }
}

const acpApp = express();
acpApp.use(express.json());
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
