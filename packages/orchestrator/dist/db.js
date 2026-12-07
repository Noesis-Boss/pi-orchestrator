"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DB_PATH = void 0;
exports.queryAll = queryAll;
exports.queryOne = queryOne;
exports.run = run;
exports.initDb = initDb;
const path_1 = __importDefault(require("path"));
const sql_js_1 = __importDefault(require("sql.js"));
const DB_PATH = path_1.default.join(process.env.DB_DIR || process.cwd(), 'orchestrator.db');
exports.DB_PATH = DB_PATH;
let sqlDb = null;
function queryAll(db, sql, params = []) {
    const stmt = db.prepare(sql);
    if (params.length > 0) {
        stmt.bind(params);
    }
    const rows = [];
    while (stmt.step()) {
        rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
}
function queryOne(db, sql, params = []) {
    const stmt = db.prepare(sql);
    if (params.length > 0) {
        stmt.bind(params);
    }
    let row = null;
    if (stmt.step()) {
        row = stmt.getAsObject();
    }
    stmt.free();
    return row;
}
function run(db, sql, params = []) {
    const stmt = db.prepare(sql);
    if (params.length > 0) {
        stmt.bind(params);
    }
    stmt.run();
    stmt.free();
}
async function initDb() {
    if (sqlDb)
        return sqlDb;
    const SQL = await (0, sql_js_1.default)();
    const db = new SQL.Database();
    db.run(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      hostname TEXT NOT NULL,
      platform TEXT NOT NULL,
      arch TEXT NOT NULL,
      capabilities TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'offline',
      last_heartbeat TEXT NOT NULL,
      registered_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      agent_id TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      result TEXT,
      error TEXT,
      timeout_ms INTEGER NOT NULL DEFAULT 30000,
      FOREIGN KEY (agent_id) REFERENCES agents(id)
    );

    CREATE TABLE IF NOT EXISTS memory (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_by TEXT NOT NULL,
      updated_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (created_by) REFERENCES agents(id),
      FOREIGN KEY (updated_by) REFERENCES agents(id)
    );

    CREATE TABLE IF NOT EXISTS evaluations (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      score TEXT NOT NULL,
      correctness INTEGER NOT NULL,
      efficiency INTEGER NOT NULL,
      quality INTEGER NOT NULL,
      notes TEXT NOT NULL,
      lessons_learned TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id),
      FOREIGN KEY (agent_id) REFERENCES agents(id)
    );

    CREATE TABLE IF NOT EXISTS improvements (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      pattern TEXT NOT NULL,
      confidence INTEGER NOT NULL,
      source_evaluation_ids TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (agent_id) REFERENCES agents(id)
    );

    CREATE INDEX IF NOT EXISTS idx_memory_key ON memory(key);
    CREATE INDEX IF NOT EXISTS idx_evaluations_task ON evaluations(task_id);
    CREATE INDEX IF NOT EXISTS idx_evaluations_agent ON evaluations(agent_id);
    CREATE INDEX IF NOT EXISTS idx_improvements_agent ON improvements(agent_id);
    CREATE INDEX IF NOT EXISTS idx_improvements_type ON improvements(task_type);
  `);
    sqlDb = db;
    return db;
}
//# sourceMappingURL=db.js.map