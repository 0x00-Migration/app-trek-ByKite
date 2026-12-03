import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from '../packages/mikro-orm-sqlite/better-sqlite3';

describe('better-sqlite3 bun:sqlite shim', () => {
  test('supports basic CRUD, get undefined on miss, reader, pluck, raw, iterate', () => {
    const db = new Database(':memory:');
    expect(db.open).toBe(true);
    expect(db.memory).toBe(true);
    expect(db.inTransaction).toBe(false);

    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, payload BLOB)');
    const ins = db.prepare('INSERT INTO items (name, payload) VALUES (?, ?)');
    expect(ins.reader).toBe(false);
    const res1 = ins.run('alpha', Buffer.from([1, 2, 3]));
    expect(res1.changes).toBe(1);
    expect(Number(res1.lastInsertRowid)).toBe(1);

    const ins2 = db.prepare('INSERT INTO items (name) VALUES (?)');
    ins2.run(['beta']);

    const sel = db.prepare('SELECT id, name, payload FROM items WHERE name = ?');
    expect(sel.reader).toBe(true);
    const hit = sel.get('alpha') as { id: number; name: string; payload: Buffer };
    expect(hit.name).toBe('alpha');
    expect(Buffer.isBuffer(hit.payload)).toBe(true);
    expect([...hit.payload]).toEqual([1, 2, 3]);
    expect(sel.get('missing')).toBeUndefined();

    const names = db.prepare('SELECT name FROM items ORDER BY id').pluck().all();
    expect(names).toEqual(['alpha', 'beta']);

    const rawRows = [...db.prepare('SELECT id, name FROM items ORDER BY id').raw().iterate()];
    expect(rawRows).toEqual([
      [1, 'alpha'],
      [2, 'beta'],
    ]);

    expect(() => ins.run('alpha', null)).toThrow(/UNIQUE constraint failed/);
    expect(() => db.prepare('   -- comment only')).toThrow('The supplied SQL string contains no statements');

    db.close();
    expect(db.open).toBe(false);
  });

  test('supports pragma, defaultSafeIntegers, nested transactions, serialize/deserialize, backup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trek-shim-'));
    const dbPath = path.join(tmpDir, 'test.db');
    const bakPath = path.join(tmpDir, 'bak.db');
    try {
      const db = new Database(dbPath);
      db.pragma('journal_mode = WAL');
      expect(String(db.pragma('journal_mode', { simple: true })).toUpperCase()).toBe('WAL');

      db.exec('CREATE TABLE nums (v INTEGER)');
      const inner = db.transaction((x: number, fail: boolean) => {
        db.prepare('INSERT INTO nums (v) VALUES (?)').run(x);
        if (fail) throw new Error('inner-rollback');
      });
      const outer = db.transaction(() => {
        db.prepare('INSERT INTO nums (v) VALUES (?)').run(1);
        expect(() => inner(2, true)).toThrow('inner-rollback');
        inner(3, false);
      });
      outer();
      expect(db.prepare('SELECT v FROM nums ORDER BY v').pluck().all()).toEqual([1, 3]);

      await db.backup(bakPath);
      const snap = db.serialize();
      db.close();

      const fromSnap = new Database(snap);
      fromSnap.defaultSafeIntegers(true);
      expect(fromSnap.prepare('SELECT v FROM nums ORDER BY v').pluck().all()).toEqual([1n, 3n]);
      fromSnap.close();

      const fromBak = new Database(bakPath, { readonly: true, fileMustExist: true });
      expect(fromBak.prepare('SELECT count(*) FROM nums').pluck().get()).toBe(2);
      fromBak.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
