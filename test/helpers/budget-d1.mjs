import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export const day = '2026-12-01';
export const path = '/story/api/parseWork/videoDownload/bilibili';
export function budgetDB() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../budget/schema.sql', import.meta.url), 'utf8'));
  db.prepare('UPDATE rf_control SET enabled=1').run();
  db.prepare('INSERT INTO rf_day VALUES(?,1,30,100,80,10)').run(day);
  db.prepare('INSERT INTO rf_price(path,points) VALUES(?,2)').run(path);
  return { db, prepare(sql) {
    return { bind(...values) { return { async first() { return db.prepare(sql).get(...values); } }; } };
  } };
}
