import { Database as BunDatabase, type Statement as BunStatement } from 'bun:sqlite';
import fs from 'node:fs';

export interface DatabaseOptions {
  readonly?: boolean;
  fileMustExist?: boolean;
  timeout?: number;
  verbose?: (message?: unknown, ...additionalArgs: unknown[]) => void;
  nativeBinding?: string;
}

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface ColumnDefinition {
  name: string;
  column: string | null;
  table: string | null;
  database: string | null;
  type: string | null;
}

export interface Transaction<F extends (...args: any[]) => any> {
  (...args: Parameters<F>): ReturnType<F>;
  default: (...args: Parameters<F>) => ReturnType<F>;
  deferred: (...args: Parameters<F>) => ReturnType<F>;
  immediate: (...args: Parameters<F>) => ReturnType<F>;
  exclusive: (...args: Parameters<F>) => ReturnType<F>;
}

export class SqliteError extends Error {
  code: string;
  constructor(message: string, code = 'SQLITE_ERROR') {
    super(message);
    this.name = 'SqliteError';
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value) || value instanceof Uint8Array || value instanceof Date || value instanceof RegExp) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function coerceBindValue(value: unknown): any {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return value;
}

function normalizeParams(args: unknown[]): unknown[] {
  if (args.length === 0) return [];
  if (args.length === 1) {
    const single = args[0];
    if (Array.isArray(single)) {
      return single.map(coerceBindValue);
    }
    if (isPlainObject(single)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(single)) {
        out[k] = coerceBindValue(v);
      }
      return [out];
    }
    return [coerceBindValue(single)];
  }
  const flat: unknown[] = [];
  for (const arg of args) {
    if (Array.isArray(arg)) {
      for (const item of arg) flat.push(coerceBindValue(item));
    } else if (isPlainObject(arg)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(arg)) {
        out[k] = coerceBindValue(v);
      }
      flat.push(out);
    } else {
      flat.push(coerceBindValue(arg));
    }
  }
  return flat;
}

function convertOutValue(value: unknown): unknown {
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return value;
}

function convertRawRow(row: unknown[]): unknown[] {
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    if (v instanceof Uint8Array && !Buffer.isBuffer(v)) {
      row[i] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    }
  }
  return row;
}

function convertObjRow(row: unknown): unknown {
  if (!row || typeof row !== 'object') return row;
  const rec = row as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    const v = rec[key];
    if (v instanceof Uint8Array && !Buffer.isBuffer(v)) {
      rec[key] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    }
  }
  return rec;
}

export class Statement {
  private readonly _stmt: BunStatement;
  private readonly _db: Database;
  private readonly _sql: string;
  private _pluck = false;
  private _raw = false;
  private _expand = false;
  private _safeIntegers: boolean;
  private _boundParams: unknown[] | null = null;
  private readonly _reader: boolean;

  constructor(db: Database, stmt: BunStatement, sql: string, safeIntegers: boolean) {
    this._db = db;
    this._stmt = stmt;
    this._sql = sql;
    this._safeIntegers = safeIntegers;
    this._reader = stmt.columnNames.length > 0;
    if (safeIntegers) {
      this._stmt.safeIntegers(true);
    }
  }

  get database(): Database {
    return this._db;
  }

  get source(): string {
    return this._sql;
  }

  get reader(): boolean {
    return this._reader;
  }

  get readonly(): boolean {
    return Boolean((this._stmt as unknown as { readonly?: boolean }).readonly);
  }

  get busy(): boolean {
    return false;
  }

  pluck(toggleState = true): this {
    this._pluck = Boolean(toggleState);
    if (this._pluck) {
      this._raw = false;
      this._expand = false;
    }
    return this;
  }

  raw(toggleState = true): this {
    this._raw = Boolean(toggleState);
    if (this._raw) {
      this._pluck = false;
      this._expand = false;
    }
    return this;
  }

  expand(toggleState = true): this {
    this._expand = Boolean(toggleState);
    if (this._expand) {
      this._pluck = false;
      this._raw = false;
    }
    return this;
  }

  safeIntegers(toggleState = true): this {
    this._safeIntegers = Boolean(toggleState);
    this._stmt.safeIntegers(this._safeIntegers);
    return this;
  }

  bind(...params: unknown[]): this {
    if (this._boundParams !== null) {
      throw new TypeError('The bind() method can only be invoked once per statement object');
    }
    this._boundParams = normalizeParams(params);
    return this;
  }

  private resolveParams(params: unknown[]): unknown[] {
    if (this._boundParams !== null) {
      if (params.length > 0) {
        throw new TypeError('This statement already has bound parameters');
      }
      return this._boundParams;
    }
    return normalizeParams(params);
  }

  run(...params: unknown[]): RunResult {
    this._db._assertOpen();
    const resolved = this.resolveParams(params);
    const res = this._stmt.run(...(resolved as []));
    return {
      changes: Number(res.changes),
      lastInsertRowid: this._safeIntegers ? BigInt(res.lastInsertRowid) : res.lastInsertRowid,
    };
  }

  get(...params: unknown[]): unknown {
    this._db._assertOpen();
    const resolved = this.resolveParams(params);
    if (this._raw || this._pluck) {
      const rows = this._stmt.values(...(resolved as [])) as unknown[][];
      if (rows.length === 0) return undefined;
      return this._pluck ? convertOutValue(rows[0][0]) : convertRawRow(rows[0]);
    }
    const row = this._stmt.get(...(resolved as []));
    if (row === null || row === undefined) return undefined;
    return convertObjRow(row);
  }

  all(...params: unknown[]): unknown[] {
    this._db._assertOpen();
    const resolved = this.resolveParams(params);
    if (this._raw) {
      const rows = this._stmt.values(...(resolved as [])) as unknown[][];
      return rows.map(convertRawRow);
    }
    if (this._pluck) {
      const rows = this._stmt.values(...(resolved as [])) as unknown[][];
      return rows.map((r) => convertOutValue(r[0]));
    }
    const rows = this._stmt.all(...(resolved as []));
    return rows.map(convertObjRow);
  }

  *iterate(...params: unknown[]): IterableIterator<unknown> {
    this._db._assertOpen();
    const resolved = this.resolveParams(params);
    if (this._raw) {
      const rows = this._stmt.values(...(resolved as [])) as unknown[][];
      for (const row of rows) {
        yield convertRawRow(row);
      }
      return;
    }
    if (this._pluck) {
      const rows = this._stmt.values(...(resolved as [])) as unknown[][];
      for (const row of rows) {
        yield convertOutValue(row[0]);
      }
      return;
    }
    for (const row of this._stmt.iterate(...(resolved as []))) {
      yield convertObjRow(row);
    }
  }

  columns(): ColumnDefinition[] {
    const names = this._stmt.columnNames;
    const types = (this._stmt as unknown as { declaredTypes?: Array<string | null> }).declaredTypes ?? [];
    return names.map((name, idx) => ({
      name,
      column: null,
      table: null,
      database: null,
      type: types[idx] ?? null,
    }));
  }
}

export class Database {
  static SqliteError = SqliteError;
  private readonly _db: BunDatabase;
  private _open = true;
  private _safeIntegers = false;
  private _txDepth = 0;
  readonly readonly: boolean;
  readonly memory: boolean;
  readonly name: string;

  constructor(filename: string | Buffer | Uint8Array = ':memory:', options: DatabaseOptions = {}) {
    this.readonly = Boolean(options.readonly);
    if (filename instanceof Uint8Array || Buffer.isBuffer(filename)) {
      this.memory = true;
      this.name = '';
      // SQLite cannot open an in-memory deserialized database whose header marks WAL mode (bytes 18..19 == 2).
      let bytes = filename;
      if (bytes.length >= 20 && bytes[18] === 2 && bytes[19] === 2) {
        bytes = Uint8Array.from(bytes);
        bytes[18] = 1;
        bytes[19] = 1;
      }
      this._db = BunDatabase.deserialize(bytes, { readonly: this.readonly });
    } else {
      const pathStr = filename || ':memory:';
      this.memory = pathStr === ':memory:' || pathStr === '';
      this.name = pathStr;
      if (!this.memory && (options.fileMustExist || this.readonly) && !fs.existsSync(pathStr)) {
        throw new SqliteError(`unable to open database file: ${pathStr}`, 'SQLITE_CANTOPEN');
      }
      this._db = new BunDatabase(pathStr, {
        readonly: this.readonly,
        create: !this.readonly && !options.fileMustExist,
      });
    }
    if (typeof options.timeout === 'number' && Number.isFinite(options.timeout)) {
      this._db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(options.timeout))}`);
    }
  }

  _assertOpen(): void {
    if (!this._open) {
      throw new TypeError('The database connection is not open');
    }
  }

  get open(): boolean {
    return this._open;
  }

  get inTransaction(): boolean {
    return this._open ? this._db.inTransaction : false;
  }

  defaultSafeIntegers(toggleState = true): this {
    this._safeIntegers = Boolean(toggleState);
    return this;
  }

  prepare(sql: string): Statement {
    this._assertOpen();
    if (typeof sql !== 'string') {
      throw new TypeError('Expected first argument to be a string');
    }
    try {
      const stmt = this._db.query(sql);
      return new Statement(this, stmt, sql, this._safeIntegers);
    } catch (err) {
      if (
        err instanceof RangeError &&
        (err.message === 'SQL query cannot be empty.' || err.message === 'Invalid SQL statement')
      ) {
        throw new RangeError('The supplied SQL string contains no statements');
      }
      throw err;
    }
  }

  exec(sql: string): this {
    this._assertOpen();
    this._db.exec(sql);
    return this;
  }

  pragma(source: string, options?: { simple?: boolean }): unknown {
    this._assertOpen();
    const trimmed = source.trim();
    const sql = /^pragma\b/i.test(trimmed) ? trimmed : `PRAGMA ${trimmed}`;
    const stmt = this.prepare(sql);
    if (stmt.reader) {
      if (options?.simple) {
        return stmt.pluck(true).get();
      }
      return stmt.all();
    }
    stmt.run();
    return options?.simple ? undefined : [];
  }

  transaction<F extends (...args: any[]) => any>(fn: F): Transaction<F> {
    if (typeof fn !== 'function') {
      throw new TypeError('Expected first argument to be a function');
    }
    const wrap = (mode: '' | 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE') => {
      return (...args: Parameters<F>): ReturnType<F> => {
        this._assertOpen();
        const depth = this._txDepth;
        const savepoint = `_bs3_sp_${depth}`;
        if (depth === 0) {
          this._db.exec(mode ? `BEGIN ${mode}` : 'BEGIN');
        } else {
          this._db.exec(`SAVEPOINT ${savepoint}`);
        }
        this._txDepth = depth + 1;
        try {
          const result = fn(...args);
          if (depth === 0) {
            this._db.exec('COMMIT');
          } else {
            this._db.exec(`RELEASE SAVEPOINT ${savepoint}`);
          }
          return result;
        } catch (err) {
          try {
            if (depth === 0) {
              if (this._db.inTransaction) this._db.exec('ROLLBACK');
            } else {
              this._db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
              this._db.exec(`RELEASE SAVEPOINT ${savepoint}`);
            }
          } catch {
            // Preserve original error
          }
          throw err;
        } finally {
          this._txDepth = depth;
        }
      };
    };

    const defaultFn = wrap('') as Transaction<F>;
    defaultFn.default = defaultFn;
    defaultFn.deferred = wrap('DEFERRED');
    defaultFn.immediate = wrap('IMMEDIATE');
    defaultFn.exclusive = wrap('EXCLUSIVE');
    return defaultFn;
  }

  function(_name: string, _optionsOrFn: unknown, _maybeFn?: unknown): this {
    // bun:sqlite does not expose JS custom SQL functions; TREK does not register any at runtime.
    return this;
  }

  serialize(): Buffer {
    this._assertOpen();
    return Buffer.from(this._db.serialize());
  }

  async backup(destination: string): Promise<{ totalPages: number; remainingPages: number }> {
    this._assertOpen();
    const escaped = destination.replaceAll("'", "''");
    this._db.exec(`VACUUM INTO '${escaped}'`);
    return { totalPages: 0, remainingPages: 0 };
  }

  close(): this {
    if (this._open) {
      this._open = false;
      this._db.close(false);
    }
    return this;
  }
}

export namespace Database {
  export type Database = InstanceType<typeof Database>;
  export type Options = DatabaseOptions;
  export type Statement = InstanceType<typeof Statement>;
  export type RunResult = import('./better-sqlite3').RunResult;
}

export default Database;
