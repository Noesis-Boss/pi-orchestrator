"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const path_1 = __importDefault(require("path"));
const ws_1 = require("ws");
const db_js_1 = require("./db.js");
const uuid_1 = require("uuid");
const app = (0, express_1.default)();
const PORT = parseInt(process.env.PORT || '4000', 10);
const HOST = process.env.HOST || '0.0.0.0';
// Kilo Gateway defaults
const LLM_BASE_URL = process.env.LLM_BASE_URL || 'https://ai-gateway.kilo.ai/api/v1';
const LLM_MODEL = process.env.LLM_MODEL || 'cohere/north-mini-code:free';
function loadKiloApiKey() {
    if (process.env.LLM_API_KEY)
        return process.env.LLM_API_KEY;
    try {
        const fs = require('fs');
        const os = require('os');
        const authPath = os.homedir() + '/.local/share/kilo/auth.json';
        if (fs.existsSync(authPath)) {
            const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
            return auth.kilo?.access;
        }
    }
    catch {
        // ignore
    }
    return undefined;
}
const LLM_API_KEY = loadKiloApiKey();
app.use((0, cors_1.default)());
app.use(express_1.default.json());
const PUBLIC_DIR = path_1.default.join(__dirname, '..', 'public');
app.use(express_1.default.static(PUBLIC_DIR));
// Serve the dashboard for any non-API route
app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path_1.default.join(PUBLIC_DIR, 'index.html'));
});
const agentSockets = new Map();
let sqlDb = null;
async function getDb() {
    if (!sqlDb)
        sqlDb = await (0, db_js_1.initDb)();
    return sqlDb;
}
// ---------- Agents ----------
app.post('/api/agents/register', async (req, res) => {
    const body = req.body;
    const id = (0, uuid_1.v4)();
    const now = new Date().toISOString();
    const agent = {
        id,
        name: body.name,
        hostname: body.hostname,
        platform: body.platform,
        arch: body.arch,
        capabilities: body.capabilities,
        status: 'online',
        lastHeartbeat: now,
        registeredAt: now,
    };
    const db = await getDb();
    (0, db_js_1.run)(db, `INSERT INTO agents (id, name, hostname, platform, arch, capabilities, status, last_heartbeat, registered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [agent.id, agent.name, agent.hostname, agent.platform, agent.arch, JSON.stringify(agent.capabilities), agent.status, agent.lastHeartbeat, agent.registeredAt]);
    const response = { agentId: id };
    res.json(response);
});
app.get('/api/agents', async (req, res) => {
    const db = await getDb();
    const rows = (0, db_js_1.queryAll)(db, `SELECT * FROM agents ORDER BY registered_at DESC`);
    const agents = rows.map((r) => ({
        id: r.id,
        name: r.name,
        hostname: r.hostname,
        platform: r.platform,
        arch: r.arch,
        capabilities: JSON.parse(r.capabilities),
        status: r.status,
        lastHeartbeat: r.last_heartbeat,
        registeredAt: r.registered_at,
    }));
    res.json(agents);
});
app.get('/api/agents/:id', async (req, res) => {
    const db = await getDb();
    const row = (0, db_js_1.queryOne)(db, `SELECT * FROM agents WHERE id = ?`, [req.params.id]);
    if (!row) {
        res.status(404).json({ error: 'agent not found' });
        return;
    }
    res.json({
        id: row.id,
        name: row.name,
        hostname: row.hostname,
        platform: row.platform,
        arch: row.arch,
        capabilities: JSON.parse(row.capabilities),
        status: row.status,
        lastHeartbeat: row.last_heartbeat,
        registeredAt: row.registered_at,
    });
});
app.post('/api/agents/:id/heartbeat', async (req, res) => {
    const body = req.body;
    const agentId = req.params.id;
    const status = body.status;
    const now = new Date().toISOString();
    const db = await getDb();
    const row = (0, db_js_1.queryOne)(db, `SELECT * FROM agents WHERE id = ?`, [agentId]);
    if (!row) {
        res.status(404).json({ error: 'agent not found' });
        return;
    }
    (0, db_js_1.run)(db, `UPDATE agents SET status = ?, last_heartbeat = ? WHERE id = ?`, [status, now, agentId]);
    const response = { ok: true };
    res.json(response);
});
// ---------- Tasks ----------
app.post('/api/tasks', async (req, res) => {
    const body = req.body;
    const id = (0, uuid_1.v4)();
    const now = new Date().toISOString();
    const task = {
        id,
        type: body.type,
        payload: body.payload,
        status: 'pending',
        agentId: null,
        createdAt: now,
        startedAt: null,
        completedAt: null,
        result: null,
        error: null,
        timeoutMs: body.timeoutMs ?? 30000,
    };
    const db = await getDb();
    (0, db_js_1.run)(db, `INSERT INTO tasks (id, type, payload, status, agent_id, created_at, started_at, completed_at, result, error, timeout_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [task.id, task.type, JSON.stringify(task.payload), task.status, task.agentId, task.createdAt, task.startedAt, task.completedAt, task.result ? JSON.stringify(task.result) : null, task.error, task.timeoutMs]);
    assignPendingTasks(db);
    const response = { taskId: id };
    res.status(201).json(response);
});
app.get('/api/tasks', async (req, res) => {
    const db = await getDb();
    const rows = (0, db_js_1.queryAll)(db, `SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100`);
    const tasks = rows.map(mapTaskRow);
    res.json(tasks);
});
app.get('/api/tasks/:id', async (req, res) => {
    const db = await getDb();
    const row = (0, db_js_1.queryOne)(db, `SELECT * FROM tasks WHERE id = ?`, [req.params.id]);
    if (!row) {
        res.status(404).json({ error: 'task not found' });
        return;
    }
    res.json(mapTaskRow(row));
});
// ---------- Cross-Agent Shared Memory ----------
app.post('/api/memory', async (req, res) => {
    const body = req.body;
    const { key, value, agentId } = body;
    const now = new Date().toISOString();
    const db = await getDb();
    const existing = (0, db_js_1.queryOne)(db, `SELECT * FROM memory WHERE key = ?`, [key]);
    if (existing) {
        (0, db_js_1.run)(db, `UPDATE memory SET value = ?, updated_by = ?, updated_at = ? WHERE key = ?`, [JSON.stringify(value), agentId, now, key]);
    }
    else {
        (0, db_js_1.run)(db, `INSERT INTO memory (key, value, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`, [key, JSON.stringify(value), agentId, agentId, now, now]);
    }
    const response = { ok: true };
    res.json(response);
});
app.get('/api/memory/:key', async (req, res) => {
    const { key } = req.params;
    const db = await getDb();
    const row = (0, db_js_1.queryOne)(db, `SELECT * FROM memory WHERE key = ?`, [key]);
    if (!row) {
        res.status(404).json({ error: 'memory key not found' });
        return;
    }
    const entry = {
        key: row.key,
        value: JSON.parse(row.value),
        createdBy: row.created_by,
        updatedBy: row.updated_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
    const response = { entry };
    res.json(response);
});
app.get('/api/memory', async (req, res) => {
    const db = await getDb();
    const rows = (0, db_js_1.queryAll)(db, `SELECT * FROM memory ORDER BY updated_at DESC`);
    const entries = rows.map((r) => ({
        key: r.key,
        value: JSON.parse(r.value),
        createdBy: r.created_by,
        updatedBy: r.updated_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    }));
    const response = { entries };
    res.json(response);
});
// ---------- Self-Evaluation ----------
app.post('/api/tasks/:id/evaluate', async (req, res) => {
    const body = req.body;
    const { id: taskId } = req.params;
    const id = (0, uuid_1.v4)();
    const now = new Date().toISOString();
    const db = await getDb();
    const evaluation = {
        id,
        taskId,
        agentId: body.agentId,
        score: body.score,
        correctness: body.correctness,
        efficiency: body.efficiency,
        quality: body.quality,
        notes: body.notes,
        lessonsLearned: body.lessonsLearned,
        createdAt: now,
    };
    (0, db_js_1.run)(db, `INSERT INTO evaluations (id, task_id, agent_id, score, correctness, efficiency, quality, notes, lessons_learned, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [evaluation.id, evaluation.taskId, evaluation.agentId, evaluation.score, evaluation.correctness,
        evaluation.efficiency, evaluation.quality, evaluation.notes, JSON.stringify(evaluation.lessonsLearned), evaluation.createdAt]);
    // Derive improvement patterns from this evaluation
    const taskRow = (0, db_js_1.queryOne)(db, `SELECT * FROM tasks WHERE id = ?`, [taskId]);
    if (taskRow && body.score === 'poor') {
        const patternId = (0, uuid_1.v4)();
        const pattern = {
            id: patternId,
            agentId: body.agentId,
            taskType: taskRow.type,
            pattern: `Avoid approach that led to: ${body.notes || 'poor result'}`,
            confidence: 70,
            sourceEvaluationIds: [id],
            createdAt: now,
            updatedAt: now,
        };
        (0, db_js_1.run)(db, `INSERT INTO improvements (id, agent_id, task_type, pattern, confidence, source_evaluation_ids, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [pattern.id, pattern.agentId, pattern.taskType, pattern.pattern, pattern.confidence,
            JSON.stringify(pattern.sourceEvaluationIds), pattern.createdAt, pattern.updatedAt]);
    }
    const response = { evaluationId: id };
    res.status(201).json(response);
});
app.get('/api/tasks/:id/evaluate', async (req, res) => {
    const { id: taskId } = req.params;
    const db = await getDb();
    const row = (0, db_js_1.queryOne)(db, `SELECT * FROM evaluations WHERE task_id = ?`, [taskId]);
    if (!row) {
        res.status(404).json({ error: 'evaluation not found' });
        return;
    }
    const evaluation = {
        id: row.id,
        taskId: row.task_id,
        agentId: row.agent_id,
        score: row.score,
        correctness: row.correctness,
        efficiency: row.efficiency,
        quality: row.quality,
        notes: row.notes,
        lessonsLearned: JSON.parse(row.lessons_learned),
        createdAt: row.created_at,
    };
    const response = { evaluation };
    res.json(response);
});
app.get('/api/evaluations', async (req, res) => {
    const db = await getDb();
    const rows = (0, db_js_1.queryAll)(db, `SELECT * FROM evaluations ORDER BY created_at DESC LIMIT 100`);
    const evaluations = rows.map((r) => ({
        id: r.id,
        taskId: r.task_id,
        agentId: r.agent_id,
        score: r.score,
        correctness: r.correctness,
        efficiency: r.efficiency,
        quality: r.quality,
        notes: r.notes,
        lessonsLearned: JSON.parse(r.lessons_learned),
        createdAt: r.created_at,
    }));
    const response = { evaluations };
    res.json(response);
});
// ---------- Self-Improvement ----------
app.get('/api/improvements/:agentId', async (req, res) => {
    const { agentId } = req.params;
    const { taskType } = req.query;
    const db = await getDb();
    let rows;
    if (taskType) {
        rows = (0, db_js_1.queryAll)(db, `SELECT * FROM improvements WHERE agent_id = ? AND task_type = ? ORDER BY confidence DESC`, [agentId, taskType]);
    }
    else {
        rows = (0, db_js_1.queryAll)(db, `SELECT * FROM improvements WHERE agent_id = ? ORDER BY confidence DESC`, [agentId]);
    }
    const patterns = rows.map((r) => ({
        id: r.id,
        agentId: r.agent_id,
        taskType: r.task_type,
        pattern: r.pattern,
        confidence: r.confidence,
        sourceEvaluationIds: JSON.parse(r.source_evaluation_ids),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    }));
    const response = { patterns };
    res.json(response);
});
function mapTaskRow(row) {
    return {
        id: row.id,
        type: row.type,
        payload: JSON.parse(row.payload),
        status: row.status,
        agentId: row.agent_id,
        createdAt: row.created_at,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        result: row.result ? JSON.parse(row.result) : null,
        error: row.error,
        timeoutMs: row.timeout_ms,
    };
}
// ---------- LLM Planner ----------
async function callLLM(messages) {
    try {
        const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(LLM_API_KEY ? { Authorization: `Bearer ${LLM_API_KEY}` } : {}),
            },
            body: JSON.stringify({
                model: LLM_MODEL,
                messages,
                temperature: 0.2,
                response_format: { type: 'json_object' },
            }),
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`LLM request failed: ${res.status} ${errText}`);
        }
        const data = await res.json();
        return data.choices?.[0]?.message?.content || '';
    }
    catch (err) {
        console.error('LLM call error:', err);
        throw err;
    }
}
function buildPlannerSystemPrompt(agents) {
    const agentList = agents
        .map((a) => {
        const caps = typeof a.capabilities === 'string' ? JSON.parse(a.capabilities) : a.capabilities;
        return `- ${a.name} (id: ${a.id}, status: ${a.status}, capabilities: ${caps.join(', ')})`;
    })
        .join('\n');
    return `You are PiPan's planning engine. You receive a natural language request and a list of available agents. You must produce a JSON plan with tasks to execute.

Available task types: bash, read, write, custom.
- bash: payload = { command: string, timeoutMs?: number }
- read: payload = { path: string }
- write: payload = { path: string, content: string }
- custom: payload = { echo?: string }

Available agents:
${agentList}

Respond with ONLY valid JSON matching this schema:
{
  "summary": "brief description of what will be done",
  "tasks": [
    {
      "type": "bash",
      "payload": { "command": "..." },
      "preferredAgentId": "agent-id-or-null",
      "timeoutMs": 30000,
      "reasoning": "why this task is needed"
    }
  ]
}

Rules:
- Only create tasks that are clearly requested.
- Assign each task to the most capable available agent (prefer idle/online agents).
- If no agents are available, still create tasks but set preferredAgentId to null.
- Be concise and accurate.`;
}
async function generatePlan(input, agents) {
    const systemPrompt = buildPlannerSystemPrompt(agents);
    const content = await callLLM([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: input },
    ]);
    // Try to parse the JSON from the LLM response
    let parsed;
    try {
        parsed = JSON.parse(content);
    }
    catch {
        // Try to extract JSON from markdown code blocks
        const match = content.match(/```json\n([\s\S]*?)\n```/) || content.match(/```([\s\S]*?)```/);
        if (match) {
            try {
                parsed = JSON.parse(match[1]);
            }
            catch {
                parsed = { summary: content, tasks: [] };
            }
        }
        else {
            parsed = { summary: content, tasks: [] };
        }
    }
    return {
        summary: parsed.summary || 'Plan generated',
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    };
}
app.post('/api/plan', async (req, res) => {
    const body = req.body;
    const { input, context } = body;
    const agents = (0, db_js_1.queryAll)(await getDb(), `SELECT * FROM agents WHERE status IN ('online', 'idle')`);
    if (agents.length === 0) {
        res.status(400).json({ error: 'No available agents to execute tasks' });
        return;
    }
    try {
        const { summary, tasks } = await generatePlan(input, agents);
        const plan = {
            planId: (0, uuid_1.v4)(),
            input,
            tasks,
            summary,
            createdAt: new Date().toISOString(),
        };
        res.json(plan);
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Planning failed' });
    }
});
app.post('/api/plan/execute', async (req, res) => {
    try {
        const body = req.body;
        const { input, plan } = body;
        let tasksToCreate;
        let summary;
        if (plan) {
            tasksToCreate = plan.tasks;
            summary = plan.summary;
        }
        else {
            const agents = (0, db_js_1.queryAll)(await getDb(), `SELECT * FROM agents WHERE status IN ('online', 'idle')`);
            if (agents.length === 0) {
                res.status(400).json({ error: 'No available agents to execute tasks' });
                return;
            }
            try {
                const generated = await generatePlan(input, agents);
                tasksToCreate = generated.tasks;
                summary = generated.summary;
            }
            catch (err) {
                res.status(502).json({ error: 'LLM planning failed: ' + (err instanceof Error ? err.message : String(err)) });
                return;
            }
        }
        const taskIds = [];
        const db = await getDb();
        for (const pt of tasksToCreate) {
            const id = (0, uuid_1.v4)();
            const now = new Date().toISOString();
            (0, db_js_1.run)(db, `INSERT INTO tasks (id, type, payload, status, agent_id, created_at, started_at, completed_at, result, error, timeout_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, pt.type, JSON.stringify(pt.payload), 'pending', pt.preferredAgentId ?? null, now, null, null, null, null, pt.timeoutMs ?? 30000]);
            taskIds.push(id);
        }
        assignPendingTasks(db);
        const response = {
            planId: (0, uuid_1.v4)(),
            taskIds,
            summary,
        };
        res.status(201).json(response);
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
});
// ---------- Task scheduler ----------
function assignPendingTasks(db) {
    const pending = (0, db_js_1.queryAll)(db, `SELECT * FROM tasks WHERE status = 'pending' ORDER BY created_at ASC`);
    const availableAgents = (0, db_js_1.queryAll)(db, `SELECT * FROM agents WHERE status IN ('online', 'idle')`);
    if (pending.length === 0 || availableAgents.length === 0)
        return;
    let agentIdx = 0;
    for (const taskRow of pending) {
        const agentRow = availableAgents[agentIdx % availableAgents.length];
        agentIdx++;
        (0, db_js_1.run)(db, `UPDATE tasks SET status = 'assigned', agent_id = ? WHERE id = ? AND status = 'pending'`, [agentRow.id, taskRow.id]);
        const ws = agentSockets.get(agentRow.id);
        if (ws && ws.readyState === ws_1.WebSocket.OPEN) {
            const message = {
                type: 'task.assign',
                task: mapTaskRow({
                    ...taskRow,
                    id: taskRow.id,
                    type: taskRow.type,
                    payload: taskRow.payload,
                    status: 'assigned',
                    agent_id: agentRow.id,
                    created_at: taskRow.created_at,
                    started_at: taskRow.started_at,
                    completed_at: taskRow.completed_at,
                    result: taskRow.result,
                    error: taskRow.error,
                    timeout_ms: taskRow.timeout_ms,
                }),
            };
            ws.send(JSON.stringify(message));
        }
    }
}
// ---------- WebSocket ----------
const wss = new ws_1.WebSocketServer({ noServer: true });
wss.on('connection', (ws) => {
    let currentAgentId = null;
    ws.on('message', (raw) => {
        const text = raw.toString();
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            return;
        }
        if (parsed.type === 'agent.heartbeat') {
            currentAgentId = parsed.agentId;
            getDb().then((db) => {
                (0, db_js_1.run)(db, `UPDATE agents SET status = ?, last_heartbeat = ? WHERE id = ?`, [parsed.status, new Date().toISOString(), parsed.agentId]);
            });
            agentSockets.set(parsed.agentId, ws);
        }
        else if (parsed.type === 'task.result') {
            getDb().then((db) => {
                const now = new Date().toISOString();
                (0, db_js_1.run)(db, `UPDATE tasks SET status = ?, completed_at = ?, result = ?, error = ? WHERE id = ?`, [parsed.status, now, parsed.result ? JSON.stringify(parsed.result) : null, parsed.error, parsed.taskId]);
                if (parsed.agentId) {
                    (0, db_js_1.run)(db, `UPDATE agents SET status = 'idle' WHERE id = ?`, [parsed.agentId]);
                }
            }).then(() => {
                getDb().then((db2) => assignPendingTasks(db2));
            });
        }
    });
    ws.on('close', () => {
        if (currentAgentId) {
            getDb().then((db) => (0, db_js_1.run)(db, `UPDATE agents SET status = 'offline' WHERE id = ?`, [currentAgentId]));
            agentSockets.delete(currentAgentId);
        }
    });
    ws.on('error', (err) => {
        console.error('WebSocket error:', err.message);
    });
});
const server = app.listen(PORT, HOST, async () => {
    await getDb();
    console.log(`Orchestrator listening on http://${HOST}:${PORT} (db: ${db_js_1.DB_PATH})`);
});
server.on('upgrade', (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
    });
});
process.on('SIGTERM', () => {
    server.close();
});
process.on('unhandledRejection', (err) => {
    console.error('Unhandled rejection:', err);
});
//# sourceMappingURL=index.js.map