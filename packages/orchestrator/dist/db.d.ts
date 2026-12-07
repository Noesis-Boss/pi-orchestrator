import { Database as SqlJsDatabase } from 'sql.js';
declare const DB_PATH: string;
export declare function queryAll(db: SqlJsDatabase, sql: string, params?: any[]): any[];
export declare function queryOne(db: SqlJsDatabase, sql: string, params?: any[]): any | null;
export declare function run(db: SqlJsDatabase, sql: string, params?: any[]): void;
export declare function initDb(): Promise<SqlJsDatabase>;
export { DB_PATH };
//# sourceMappingURL=db.d.ts.map