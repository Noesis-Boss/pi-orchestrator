export type AgentStatus = 'online' | 'offline' | 'busy' | 'idle';
export type TaskType = 'bash' | 'read' | 'write' | 'custom';
export type TaskStatus = 'pending' | 'assigned' | 'running' | 'completed' | 'failed' | 'timeout';
export interface AgentInfo {
    id: string;
    name: string;
    hostname: string;
    platform: string;
    arch: string;
    capabilities: string[];
    status: AgentStatus;
    lastHeartbeat: string;
    registeredAt: string;
}
export interface RegisterAgentRequest {
    name: string;
    hostname: string;
    platform: string;
    arch: string;
    capabilities: string[];
}
export interface RegisterAgentResponse {
    agentId: string;
}
export interface HeartbeatRequest {
    agentId: string;
    status: AgentStatus;
}
export interface HeartbeatResponse {
    ok: boolean;
}
export interface Task {
    id: string;
    type: TaskType;
    payload: Record<string, unknown>;
    status: TaskStatus;
    agentId: string | null;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
    result: TaskResult | null;
    error: string | null;
    timeoutMs: number;
}
export interface CreateTaskRequest {
    type: TaskType;
    payload: Record<string, unknown>;
    preferredAgentId?: string;
    timeoutMs?: number;
}
export interface CreateTaskResponse {
    taskId: string;
}
export interface TaskResult {
    output: string;
    exitCode: number;
    durationMs: number;
}
export interface AssignTaskMessage {
    type: 'task.assign';
    task: Task;
}
export interface TaskResultMessage {
    type: 'task.result';
    taskId: string;
    agentId: string;
    result: TaskResult | null;
    error: string | null;
    status: TaskStatus;
}
export interface AgentHeartbeatMessage {
    type: 'agent.heartbeat';
    agentId: string;
    status: AgentStatus;
}
export type OrchestratorMessage = AssignTaskMessage;
export type AgentMessage = TaskResultMessage | AgentHeartbeatMessage;
export interface ACPInitializeRequest {
    protocolVersion: string;
    capabilities: string[];
}
export interface ACPInitializeResponse {
    protocolVersion: string;
    serverInfo: {
        name: string;
        version: string;
    };
    capabilities: string[];
}
export interface ACPSessionNewRequest {
    agentId: string;
    directory?: string;
    model?: string;
}
export interface ACPSessionNewResponse {
    sessionId: string;
}
export interface ACPSessionPromptRequest {
    sessionId: string;
    prompt: string;
    model?: string;
}
export interface ACPSessionPromptResponse {
    messageId: string;
}
export interface ACPEvent {
    type: string;
    sessionId: string;
    messageId?: string;
    data?: unknown;
}
export interface MemoryEntry {
    key: string;
    value: unknown;
    createdBy: string;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}
export interface WriteMemoryRequest {
    key: string;
    value: unknown;
    agentId: string;
}
export interface WriteMemoryResponse {
    ok: boolean;
}
export interface ReadMemoryRequest {
    key: string;
    agentId: string;
}
export interface ReadMemoryResponse {
    entry: MemoryEntry | null;
}
export interface ListMemoryResponse {
    entries: MemoryEntry[];
}
export type EvaluationScore = 'poor' | 'fair' | 'good' | 'excellent';
export interface TaskEvaluation {
    id: string;
    taskId: string;
    agentId: string;
    score: EvaluationScore;
    correctness: number;
    efficiency: number;
    quality: number;
    notes: string;
    lessonsLearned: string[];
    createdAt: string;
}
export interface SubmitEvaluationRequest {
    taskId: string;
    agentId: string;
    score: EvaluationScore;
    correctness: number;
    efficiency: number;
    quality: number;
    notes: string;
    lessonsLearned: string[];
}
export interface SubmitEvaluationResponse {
    evaluationId: string;
}
export interface GetEvaluationRequest {
    taskId: string;
}
export interface GetEvaluationResponse {
    evaluation: TaskEvaluation | null;
}
export interface ListEvaluationsResponse {
    evaluations: TaskEvaluation[];
}
export interface ImprovementPattern {
    id: string;
    agentId: string;
    taskType: string;
    pattern: string;
    confidence: number;
    sourceEvaluationIds: string[];
    createdAt: string;
    updatedAt: string;
}
export interface GetImprovementsRequest {
    agentId: string;
    taskType?: string;
}
export interface GetImprovementsResponse {
    patterns: ImprovementPattern[];
}
export interface TaskContext {
    improvements: ImprovementPattern[];
    memory: Record<string, unknown>;
}
export interface PlannedTask {
    type: TaskType;
    payload: Record<string, unknown>;
    preferredAgentId?: string;
    timeoutMs?: number;
    reasoning: string;
}
export interface PlanRequest {
    input: string;
    context?: TaskContext;
    systemPrompt?: string;
}
export interface PlanResponse {
    planId: string;
    input: string;
    tasks: PlannedTask[];
    summary: string;
    createdAt: string;
}
export interface ExecutePlanRequest {
    input: string;
}
export interface ExecutePlanResponse {
    planId: string;
    taskIds: string[];
    summary: string;
}
//# sourceMappingURL=protocol.d.ts.map