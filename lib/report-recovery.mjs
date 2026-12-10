// BSC-030 candidate: persistent-store contract; not wired to the production API.
// Only server-verified purchase IDs may be passed to this module.
import { createHmac, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const DAY = 86400000;
export class Recovery {
  constructor({ store, secret, encryptionKey, now = Date.now }) {
    if (typeof secret !== 'string' || secret.length < 32) throw Error('Strong identity secret required');
    if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) throw Error('32-byte encryption key required');
    this.store = store; this.secret = secret; this.key = encryptionKey; this.now = now;
  }
  identity(purchaseId, inputHash) {
    if (!purchaseId || !/^[a-f0-9]{64}$/.test(inputHash)) throw Error('Verified purchase and canonical input hash required');
    const purchase = createHmac('sha256', this.secret).update(purchaseId).digest('hex');
    return { purchase, inputHash };
  }
  seal(value, id) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(`${id.purchase}:${id.inputHash}`));
    const data = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
  }
  open(value, id) {
    const b = Buffer.from(value, 'base64');
    const d = createDecipheriv('aes-256-gcm', this.key, b.subarray(0,12));
    d.setAuthTag(b.subarray(12,28));
    d.setAAD(Buffer.from(`${id.purchase}:${id.inputHash}`));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
  }
  async retrieve(purchaseId, inputHash) {
    const id = this.identity(purchaseId, inputHash);
    const row = await this.store.get(id.purchase);
    if (!row) return { status: 'missing' };
    if (row.inputHash !== inputHash) return { status: 'input_conflict' };
    if (row.status === 'complete') {
      if (row.expiresAt <= this.now()) return { status: 'expired' };
      return { status: 'complete', report: this.open(row.payload, id), expiresAt: row.expiresAt };
    }
    return { status: row.status, attempts: row.attempts };
  }
  async generate(purchaseId, inputHash, producer) {
    const id = this.identity(purchaseId, inputHash);
    const token = randomBytes(24).toString('hex');
    // claim must atomically bind input, increment attempt and fence one writer.
    const claimed = await this.store.claim({ ...id, token, now: this.now(), maxAttempts: 3 });
    if (!claimed) return this.retrieve(purchaseId, inputHash);
    try {
      const report = await producer();
      if (!report || typeof report !== 'object') throw Error('Validated report required');
      const completedAt = this.now();
      const saved = await this.store.complete({ ...id, token,
        payload: this.seal(report, id), completedAt, expiresAt: completedAt + 90 * DAY });
      if (!saved) throw Error('Lost writer fence');
      return { status: 'complete', report, expiresAt: completedAt + 90 * DAY };
    } catch {
      // A timeout may have incurred provider cost. Never automatically steal a running claim.
      await this.store.fail({ ...id, token });
      return this.retrieve(purchaseId, inputHash);
    }
  }
}
