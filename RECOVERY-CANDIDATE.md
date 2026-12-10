# BSC-030 — first executable recovery slice

Internal candidate only. The production API is unchanged. No live database, paid generation or license use is involved.

`lib/report-recovery.mjs` implements one report per verified purchase, canonical input binding, single-writer fencing, three total attempts, encrypted report payloads and retrieval through 90 days after completion. `tests/recovery.mjs` uses a real file-backed SQLite adapter, closes and reopens it, then recovers the report. Run with `node tests/recovery.mjs` on Node 24.

The SQLite adapter is a local acceptance fixture. Vercel's temporary filesystem is not the production store. Deployment requires a durable database adapter implementing atomic `claim`, token-fenced `complete`, `fail` and `get`, integration with the existing non-consuming purchase verifier on **every** retrieval, canonical hashing of sanitized intake, and storage/key configuration. The caller must pass only server-verified purchase identity and validated model output. Never derive purchase identity from an unverified browser field.

Retries are explicit requests and capped at three total attempts; processing claims are never automatically stolen. A crash after provider completion requires reconciliation rather than another automatic charge. This first slice does not implement a background reconciler, API rate limiting, refunds/revocation wiring, production retention cleanup or the retrieval UI. Those must be completed and tested before release. Encryption key rotation must preserve the ability to decrypt reports still within retention.
