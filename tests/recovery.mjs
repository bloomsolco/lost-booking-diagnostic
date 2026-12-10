import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Recovery } from '../lib/report-recovery.mjs';

// Real file-backed SQLite fixture adapter; NOT suitable for Vercel ephemeral disks.
class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS reports (
      purchase TEXT PRIMARY KEY, inputHash TEXT NOT NULL, token TEXT NOT NULL,
      status TEXT NOT NULL, attempts INTEGER NOT NULL, payload TEXT,
      completedAt INTEGER, expiresAt INTEGER)`);
  }
  async get(id) { return this.db.prepare('SELECT * FROM reports WHERE purchase=?').get(id); }
  async claim({ purchase, inputHash, token, maxAttempts }) {
    // One statement performs input binding, retry cap and concurrent-writer fencing.
    const r = this.db.prepare(`INSERT INTO reports(purchase,inputHash,token,status,attempts)
      VALUES(?,?,?,'processing',1) ON CONFLICT(purchase) DO UPDATE SET
      token=excluded.token,status='processing',attempts=reports.attempts+1
      WHERE reports.inputHash=excluded.inputHash AND reports.status='retryable'
      AND reports.attempts < ?`).run(purchase,inputHash,token,maxAttempts);
    return r.changes === 1;
  }
  async complete({ purchase, inputHash, token, payload, completedAt, expiresAt }) {
    return this.db.prepare(`UPDATE reports SET status='complete',payload=?,completedAt=?,expiresAt=?
      WHERE purchase=? AND inputHash=? AND token=? AND status='processing'`)
      .run(payload,completedAt,expiresAt,purchase,inputHash,token).changes === 1;
  }
  async fail({ purchase, token }) {
    this.db.prepare(`UPDATE reports SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'retryable' END
      WHERE purchase=? AND token=? AND status='processing'`).run(purchase,token);
  }
  close() { this.db.close(); }
}

const folder = mkdtempSync(join(tmpdir(), 'bsc-recovery-'));
const file = join(folder,'reports.sqlite');
const key = randomBytes(32), secret = randomBytes(32).toString('hex');
const input = createHash('sha256').update('canonical intake fixture').digest('hex');
let now = 100000, store = new Store(file), calls = 0;
const make = () => new Recovery({ store, secret, encryptionKey:key, now:()=>now });
let r = make(), release;
const gate = new Promise(resolve => release=resolve);
const first = r.generate('verified-sale-1',input,async()=>{calls++; await gate; return {summary:'PRIVATE_REPORT_FIXTURE'};});
await Promise.resolve();
assert.equal((await r.generate('verified-sale-1',input,async()=>{calls++;})).status,'processing');
release(); await first;
assert.equal(calls,1); // concurrent requests made only one provider call
store.close(); store = new Store(file); r = make();
assert.equal((await r.retrieve('verified-sale-1',input)).report.summary,'PRIVATE_REPORT_FIXTURE');
assert.equal(readFileSync(file).includes(Buffer.from('PRIVATE_REPORT_FIXTURE')),false);
assert.equal((await r.retrieve('verified-sale-2',input)).status,'missing');
assert.equal((await r.generate('verified-sale-1','f'.repeat(64),async()=>{calls++;})).status,'input_conflict');
assert.equal(calls,1);
now += 90*86400000-1;
assert.equal((await r.retrieve('verified-sale-1',input)).status,'complete');
now++;
assert.equal((await r.retrieve('verified-sale-1',input)).status,'expired');
let failedCalls=0;
for(let i=0;i<5;i++) await r.generate('verified-sale-failure',input,async()=>{failedCalls++; throw Error('fixture failure');});
assert.equal(failedCalls,3);
assert.equal((await r.retrieve('verified-sale-failure',input)).status,'failed');
// Failed retrieval must not reveal internal exception, secret, purchase ID or raw license.
assert.deepEqual(await r.retrieve('verified-sale-failure',input),{status:'failed',attempts:3});
store.close(); rmSync(folder,{recursive:true,force:true});
console.log('PASS: concurrency, restart recovery, encryption, purchase isolation, input binding, 90-day expiry and retry cap');
