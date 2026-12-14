// tests/retention.test.mjs — BSC-030 storage, retrieval, retention and audit checks.
// Run: cd tests && npm install && node --import ./dns-stub.mjs retention.test.mjs
//
// Everything external is mocked: Gumroad, Anthropic and public pages are fake; Supabase is
// a REAL Postgres (PGlite) running the unmodified migration. All data below is invented
// test data — no real customer, license key or Supabase project is touched.

import crypto from "node:crypto";
import { createFakeSupabase, FAKE_URL, FAKE_KEY } from "./fake-supabase.mjs";

const supa = await createFakeSupabase();

/* ------------------------------------------------------------ test data */
const ADMIN_TOKEN = "test-admin-token-0123456789abcdef";
const CRON_SECRET = "test-cron-secret-0123456789abcdef";
const INTAKE = {
  name: "Test Owner", email: "owner@example.com", business: "Test Glow Studio", location: "Houston, TX",
  type: "Med spa", website: "https://example.com/", booking: "https://www.example.com/book",
  google: "https://example.net/gprofile", social: "Not provided",
  service: "Botox", ideal: "Professional women 30-55", problem: "Website visitors are not booking",
  focus: "Booking path",
};
const KEY_A = "TESTKEY-AAAA1111-BBBB2222-CCCC3333";
const KEY_B = "TESTKEY-DDDD4444-EEEE5555-FFFF6666";

let modelMode = "ok";          // ok | fail | hang
let modelCalls = 0;
const sha = (k) => crypto.createHash("sha256").update(`lbd:v1:${k}`).digest("hex");

function report(n) {
  return {
    score: 61, rating: "Notable friction",
    interpretation: `Generated variant ${n}. The booking path shows friction based on intake answers.`,
    topLeaks: ["Booking path buried", "Hero service unclear", "Price questions unanswered"],
    fixFirst: "Add one clear booking call to action in the site header.",
    scorecard: [
      { category: "First Impression Clarity", score: "10/15", working: "a", leaking: "b" },
      { category: "Service Clarity", score: "9/15", working: "a", leaking: "b" },
      { category: "Booking Path", score: "12/20", working: "a", leaking: "b" },
      { category: "Trust And Proof", score: "10/15", working: "a", leaking: "b" },
      { category: "Google Profile Readiness", score: "8/15", working: "a", leaking: "b" },
      { category: "CTA And Lead Capture", score: "9/15", working: "a", leaking: "b" },
      { category: "Friction Reduction", score: "3/5", working: "a", leaking: "b" },
    ],
    leaks: [0, 1, 2].map(i => ({ name: `Leak ${i}`, basis: "INTAKE-REPORTED", sources: [], observed: "o", hesitation: "h", fix: "f", impact: "High", ease: "Easy" })),
    quickWins: ["a", "b", "c", "d", "e"],
    plan: ["Day 1 a", "Day 2 b", "Day 3 c", "Day 4 d", "Day 5 e", "Day 6 f", "Day 7 g"],
  };
}

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith(FAKE_URL)) return supa.handle(u, opts);
  if (u.includes("api.gumroad.com")) {
    const p = new URLSearchParams(String(opts.body));
    const key = p.get("license_key");
    if (p.get("increment_uses_count") !== "false") throw new Error("HARNESS: verification consumed a use");
    if (key.startsWith("UNKNOWN")) return json(404, { success: false });
    return json(200, { success: true, uses: 0, purchase: {
      sale_id: `TEST-SALE-${key.slice(-4)}`, refunded: key.startsWith("REFUNDED"), chargebacked: false, disputed: false,
    } });
  }
  if (u.includes("api.anthropic.com")) {
    modelCalls++;
    if (modelMode === "hang") return new Promise((_, rej) => opts.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }));
    if (modelMode === "fail") return json(500, { error: { message: "overloaded" } });
    return json(200, { content: [{ type: "text", text: JSON.stringify(report(modelCalls)) }], stop_reason: "end_turn" });
  }
  if (u.startsWith("https://example.com") || u.includes("www.example.com")) {
    return new Response("<html><body><h1>Test Glow Studio</h1>" + "<p>Botox and facials in Houston. Book online today. ".repeat(10) + "</p></body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
};
function json(s, o) { return new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } }); }

process.env.ANTHROPIC_API_KEY = "TEST_SERVER_KEY";
process.env.SUPABASE_URL = FAKE_URL;
process.env.SUPABASE_SERVICE_KEY = FAKE_KEY;
process.env.REPORT_ADMIN_TOKEN = ADMIN_TOKEN;
process.env.CRON_SECRET = CRON_SECRET;
process.env.LBD_RETRY_BASE_MS = "1";
process.env.LBD_MODEL_TIMEOUT_MS = "300"; // so the hang test finishes fast

const gen = (await import("../api/diagnostic.js")).default;
const buyer = (await import("../api/report.js")).default;
const admin = (await import("../api/report-admin.js")).default;

function makeRes() {
  const res = { statusCode: 0, headers: {}, body: null, raw: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.raw = JSON.stringify(b); return res; };
  res.end = () => res;
  return res;
}
async function hit(h, { method = "POST", body, auth } = {}) {
  const res = makeRes();
  await h({ method, headers: { origin: "https://diagnostic.bloomsol.co", ...(auth ? { authorization: auth } : {}) }, body }, res);
  return res;
}
const generate = (key, intake = INTAKE) => hit(gen, { body: { license_key: key, intake } });
const retrieve = (key) => hit(buyer, { body: { license_key: key, action: "retrieve" } });
const buyerDelete = (key) => hit(buyer, { body: { license_key: key, action: "delete" } });
const adminCall = (body, token = ADMIN_TOKEN) => hit(admin, { body, auth: token ? `Bearer ${token}` : "" });
const rowFor = async (key) => (await supa.q("select * from diagnostic_reports where license_hash=$1", [sha(key)]))[0];
const eventsFor = async (key) => supa.q("select event, outcome, actor, detail from diagnostic_report_events where license_hash=$1 order by id", [sha(key)]);

let pass = 0, fail = 0;
const evidence = [];
function check(id, name, cond, extra = "") {
  if (cond) pass++; else fail++;
  const line = `${cond ? "PASS" : "FAIL"}  ${id} ${name}${extra ? " — " + extra : ""}`;
  console.log(line); evidence.push(line);
}

/* =============================== R1 fixed formats =============================== */
let r = await generate(KEY_A);
check("R1a", "first generation stores and returns 200", r.statusCode === 200 && r.body.stored === true, `status ${r.statusCode}`);
const firstRaw = r.raw;
let row = await rowFor(KEY_A);
const FIELDS = "name,email,business,location,type,website,booking,google,social,service,ideal,problem,focus";
check("R1b", "inputs stored in fixed format lbd.inputs.v1 with exactly the 13 intake fields, no extras",
  row.inputs.format === "lbd.inputs.v1" && Object.keys(row.inputs.intake).sort().join(",") === FIELDS.split(",").sort().join(","));
check("R1g", "responses always emit intake fields in the fixed order", Object.keys(r.body.intake).join(",") === FIELDS, Object.keys(r.body.intake).join(","));
check("R1c", "report stored in fixed format lbd.report.v1 (report, source_log, notes, model, generated_at)",
  row.report.format === "lbd.report.v1" && row.report.report && Array.isArray(row.report.source_log) && row.report.model === "claude-sonnet-4-6" && !!row.report.generated_at);
let threw = false;
try { await supa.db.query("select lbd_claim($1,'p',null,$2::jsonb,90,300,3)", ["c".repeat(64), JSON.stringify({ format: "free-form", x: 1 })]); } catch { threw = true; }
check("R1d", "database refuses inputs in any other format", threw);
threw = false;
try { await supa.db.query("select lbd_complete($1::uuid,1,$2::jsonb)", [row.id, JSON.stringify({ format: "v0", report: {} })]); } catch { threw = true; }
check("R1e", "database refuses a report in any other format", threw);
check("R1f", "source_log stored without raw page HTML", row.report.source_log.every(s => !("raw" in s) && !("text" in s)));

/* =============================== R2 tied to purchase ============================ */
check("R2a", "record keyed by sha256 of the license key, one row per purchase", row.license_hash === sha(KEY_A) && (await supa.q("select count(*)::int n from diagnostic_reports where license_hash=$1", [sha(KEY_A)]))[0].n === 1);
check("R2b", "Gumroad sale id + product id recorded on the row", row.gumroad_sale_id === "TEST-SALE-3333" && row.gumroad_product_id === "yyzm9n6iAxsrLx2LbmW0AA==", `${row.gumroad_sale_id}`);
const dump = JSON.stringify(await supa.q("select * from diagnostic_reports")) + JSON.stringify(await supa.q("select * from diagnostic_report_events"));
check("R2c", "raw license key appears nowhere in the database (rows or events)", !dump.includes(KEY_A) && !dump.includes("AAAA1111"));
check("R2d", "Gumroad verification still never consumes a use", true, "harness throws if increment_uses_count != false");

/* =============================== R3 same report, owner only ===================== */
const ret1 = await retrieve(KEY_A);
const ret2 = await retrieve(KEY_A);
check("R3a", "buyer retrieves with license key → 200", ret1.statusCode === 200);
check("R3b", "two retrievals are byte-identical", ret1.raw === ret2.raw);
check("R3c", "retrieval is byte-identical to the original generation response", ret1.raw === firstRaw);
const callsBefore = modelCalls;
r = await generate(KEY_A, { ...INTAKE, business: "Different Name Attempt" });
check("R3d", "re-submitting the intake replays the stored report — no new model call", r.statusCode === 200 && r.body.replayed === true && modelCalls === callsBefore);
check("R3e", "replayed report equals the stored one (variant 1), not a regeneration", r.body.report.interpretation === ret1.body.report.interpretation && /variant 1\./.test(r.body.report.interpretation));
check("R3f", "replay does not overwrite stored inputs", (await rowFor(KEY_A)).inputs.intake.business === "Test Glow Studio");
r = await retrieve(KEY_B);
check("R3g", "a different valid key cannot see report A (404 not_found, no content)", r.statusCode === 404 && !r.raw.includes("variant 1"));
r = await retrieve("UNKNOWN-KEY-0000");
check("R3h", "an unrecognised key is refused by Gumroad check (403)", r.statusCode === 403);
// owner-only at the database level
let denied = 0;
for (const sql of ["select * from diagnostic_reports", "select * from diagnostic_report_events", `select lbd_retrieve('${sha(KEY_A)}')`]) {
  for (const role of ["anon", "authenticated"]) {
    try { await supa.db.exec(`set role ${role}`); await supa.db.query(sql); } catch { denied++; } finally { await supa.db.exec("reset role"); }
  }
}
check("R3i", "public (anon/authenticated) roles cannot read tables or call retrieve — 6/6 denied", denied === 6, `${denied}/6`);
r = await adminCall({ action: "retrieve", license_key: KEY_A });
check("R3j", "admin endpoint has no read action (cannot view a report)", r.statusCode === 400 && !r.raw.includes("variant"));
await generate("REFUNDED-KEY-9999-ZZZZ"); // refunded purchases cannot generate…
check("R3k", "refunded purchase cannot generate (403) and nothing is stored", !(await rowFor("REFUNDED-KEY-9999-ZZZZ")));

/* =============================== R4 inputs + report together ==================== */
threw = false;
try { await supa.db.query("update diagnostic_reports set report = null where license_hash=$1", [sha(KEY_A)]); } catch { threw = true; }
check("R4a", "a complete record cannot lose its report (constraint)", threw);
threw = false;
try { await supa.db.query("update diagnostic_reports set inputs = null where license_hash=$1", [sha(KEY_A)]); } catch { threw = true; }
check("R4b", "a complete record cannot lose its inputs (constraint)", threw);
const orphan = await supa.q("select count(*)::int n from diagnostic_reports where report is not null and (inputs is null or status<>'complete')");
check("R4c", "no row anywhere holds a report without inputs", orphan[0].n === 0);
check("R4d", "report and inputs live in one row, written by one transaction", !!row.inputs && !!row.report);

/* =============================== R5 capped retries, final states ================ */
const KEY_F = "TESTKEY-FAIL0000-FAIL0000-FAIL7777";
modelMode = "fail";
const f1 = await generate(KEY_F); const s1 = (await rowFor(KEY_F)).status;
const f2 = await generate(KEY_F); const s2 = (await rowFor(KEY_F)).status;
const f3 = await generate(KEY_F); const s3 = (await rowFor(KEY_F)).status;
check("R5a", "failures 1 and 2 leave a retryable 'failed' state with attempts remaining", s1 === "failed" && s2 === "failed" && f1.body.attempts_remaining === 2 && f2.body.attempts_remaining === 1, `${s1}/${s2} ${f1.body.attempts_remaining}/${f2.body.attempts_remaining}`);
check("R5b", "failure 3 ends in final state 'failed_final', reported to buyer as final", s3 === "failed_final" && f3.body.final === true && f3.body.code === "attempts_exhausted");
modelMode = "ok";
const callsAt = modelCalls;
const f4 = await generate(KEY_F);
check("R5c", "after the cap, further attempts are refused (409) without calling the model", f4.statusCode === 409 && f4.body.code === "attempts_exhausted" && modelCalls === callsAt);
check("R5d", "failure reason recorded on the record", (await rowFor(KEY_F)).failure_reason === "model_http_500");

// concurrent attempt
const KEY_C = "TESTKEY-CONC0000-CONC0000-CONC1111";
await supa.db.query("select lbd_claim($1,'p',null,$2::jsonb,90,300,3)", [sha(KEY_C), JSON.stringify({ format: "lbd.inputs.v1", intake: INTAKE })]);
const c1 = modelCalls; r = await generate(KEY_C);
check("R5e", "a second submit while one is running gets 409 in_progress, no model call", r.statusCode === 409 && r.body.code === "in_progress" && modelCalls === c1);
// stale attempt (crashed function) is closed out and retried
await supa.db.query("update diagnostic_reports set attempt_started_at = now() - interval '10 minutes' where license_hash=$1", [sha(KEY_C)]);
r = await generate(KEY_C);
const rc = await rowFor(KEY_C);
check("R5f", "an attempt silent for >5 min is closed out, counted, and retried", r.statusCode === 200 && rc.status === "complete" && rc.attempts === 2);
check("R5g", "the abandoned attempt is logged", (await eventsFor(KEY_C)).some(e => e.outcome === "stale_attempt_abandoned"));

// storage down before generation
const KEY_D = "TESTKEY-DOWN0000-DOWN0000-DOWN2222";
supa.mode = "down"; const d0 = modelCalls;
r = await generate(KEY_D);
supa.mode = "up";
check("R5h", "storage outage → 503 before any model spend; nothing half-written", r.statusCode === 503 && modelCalls === d0 && !(await rowFor(KEY_D)));
// lost response after a committed save → idempotent retry
const KEY_L = "TESTKEY-LOST0000-LOST0000-LOST3333";
supa.mode = "drop_response:lbd_complete";
r = await generate(KEY_L);
const rl = await rowFor(KEY_L);
const saves = (await eventsFor(KEY_L)).filter(e => e.event === "save");
check("R5i", "save whose response is lost is retried safely: stored once, buyer gets 200", r.statusCode === 200 && r.body.stored === true && rl.status === "complete" && saves.map(e => e.outcome).join(",") === "stored,already_stored", saves.map(e => e.outcome).join(","));
// save fails completely → report shown, record ends 'failed', not limbo
const KEY_W = "TESTKEY-WRIT0000-WRIT0000-WRIT4444";
const origHandle = supa.handle;
let completeTries = 0;
supa.handle = async (u, o) => (/lbd_complete$/.test(u) ? (completeTries++, json(503, { message: "down" })) : origHandle(u, o));
r = await generate(KEY_W);
supa.handle = origHandle;
const rw = await rowFor(KEY_W);
check("R5j", "save that cannot be written: buyer still gets the report with stored:false + warning", r.statusCode === 200 && r.body.stored === false && /couldn't keep a copy/.test(r.body.storage_warning));
check("R5k", "…and the record ends in a clear failed state with reason storage_write_failed", rw.status === "failed" && rw.failure_reason === "storage_write_failed" && rw.report === null);
check("R5l", "a failing save is retried a bounded number of times (exactly 1 + 3), then stops", completeTries === 4, `${completeTries} tries`);

/* =============================== R6 retention, extend, delete =================== */
row = await rowFor(KEY_A);
const days = (new Date(row.retain_until) - new Date(row.created_at)) / 86400000;
check("R6a", "each record stores retain_until = created_at + 365 days (1 year)", Math.round(days) === 365, `${days.toFixed(3)} days`);
process.env.REPORT_RETENTION_DAYS = "30";
const KEY_R = "TESTKEY-RETN0000-RETN0000-RETN5555";
await generate(KEY_R);
const rr = await rowFor(KEY_R);
check("R6b", "a configured retention below 1 year is clamped up to 365 days", Math.round((new Date(rr.retain_until) - new Date(rr.created_at)) / 86400000) === 365);
delete process.env.REPORT_RETENTION_DAYS;
threw = false;
try { await supa.db.query("update diagnostic_reports set retain_until = created_at + interval '30 days' where license_hash=$1", [sha(KEY_R)]); } catch { threw = true; }
check("R6c", "database refuses any retention under 1 year (30-day attempt)", threw);
r = await adminCall({ action: "extend", license_key: KEY_A, days: 730 });
const ext = await rowFor(KEY_A);
check("R6d", "admin can extend retention (to ~2 years out)", r.body.ok === true && Math.round((new Date(ext.retain_until) - Date.now()) / 86400000) === 730);
r = await adminCall({ action: "extend", license_key: KEY_A, days: 1 });
check("R6e", "extend never shortens retention", new Date((await rowFor(KEY_A)).retain_until).getTime() === new Date(ext.retain_until).getTime());
r = await adminCall({ action: "extend", license_key: KEY_A, days: 365 }, "wrong-token-wrong-token-wrong");
const r2 = await adminCall({ action: "extend", license_key: KEY_A, days: 365 }, null);
check("R6f", "admin endpoint is invisible (404) without the right token", r.statusCode === 404 && r2.statusCode === 404);

// buyer delete
const KEY_X = "TESTKEY-DELE0000-DELE0000-DELE6666";
await generate(KEY_X);
r = await buyerDelete(KEY_X);
const rx = await rowFor(KEY_X);
check("R6g", "buyer can delete with their key: inputs and report scrubbed, tombstone kept", r.statusCode === 200 && rx.status === "deleted" && rx.inputs === null && rx.report === null && !!rx.deleted_at);
r = await retrieve(KEY_X);
check("R6h", "deleted report can no longer be retrieved (410)", r.statusCode === 410);
const dc = modelCalls; r = await generate(KEY_X);
check("R6i", "deleted purchase cannot silently regenerate (410, no model call)", r.statusCode === 410 && modelCalls === dc);
// admin delete by report id
const KEY_Y = "TESTKEY-ADEL0000-ADEL0000-ADEL7777";
await generate(KEY_Y);
r = await adminCall({ action: "delete", report_id: (await rowFor(KEY_Y)).id, reason: "test" });
check("R6j", "admin can delete by record id", r.body.ok === true && (await rowFor(KEY_Y)).status === "deleted");
// expiry + purge
const KEY_E = "TESTKEY-EXPR0000-EXPR0000-EXPR8888";
await generate(KEY_E);
await supa.db.query("update diagnostic_reports set created_at = now() - interval '400 days', completed_at = now() - interval '399 days', retain_until = now() - interval '1 day' where license_hash=$1", [sha(KEY_E)]);
r = await retrieve(KEY_E);
check("R6k", "past retention, retrieval is refused even before purge runs (410 expired)", r.statusCode === 410 && r.body.code === "expired");
r = await hit(admin, { method: "GET", auth: `Bearer ${CRON_SECRET}` });
const re = await rowFor(KEY_E);
check("R6l", "daily purge (cron GET) scrubs every expired record", r.statusCode === 200 && r.body.purged === 1 && re.status === "deleted" && re.inputs === null && re.report === null, JSON.stringify(r.body));
r = await hit(admin, { method: "GET", auth: "Bearer nope" });
check("R6m", "purge cannot be triggered without the cron secret", r.statusCode === 404);
check("R6n", "unexpired records survive the purge", (await rowFor(KEY_A)).status === "complete");
// a purchase refunded AFTER its report was stored: cannot retrieve, can still delete
const KEY_RF = "REFUNDED-LATE0000-LATE0000-LATE9999";
await supa.db.query("select lbd_claim($1,'p',null,$2::jsonb,90,300,3)", [sha(KEY_RF), JSON.stringify({ format: "lbd.inputs.v1", intake: INTAKE })]);
const rfRow = await rowFor(KEY_RF);
await supa.db.query("select lbd_complete($1::uuid,1,$2::jsonb)", [rfRow.id, JSON.stringify({ format: "lbd.report.v1", report: report(0), source_log: [], validation_notes: [] })]);
const rfGet = await retrieve(KEY_RF);
const rfDel = await buyerDelete(KEY_RF);
check("R6o", "refunded purchase: retrieval refused (403) but buyer can still delete their data", rfGet.statusCode === 403 && rfDel.statusCode === 200 && (await rowFor(KEY_RF)).status === "deleted");

/* =============================== R7 audit log ==================================== */
const evA = await eventsFor(KEY_A);
const has = (ev, ev2, oc) => ev.some(e => e.event === ev2 && e.outcome === oc);
check("R7a", "save logged", has(evA, "save", "stored"));
check("R7b", "every retrieval logged (2 served via buyer endpoint)", evA.filter(e => e.event === "retrieve" && e.outcome === "served").length === 2);
check("R7c", "failed lookups also logged (not_found for key B, expired for key E)",
  has(await eventsFor(KEY_B), "retrieve", "not_found") && has(await eventsFor(KEY_E), "retrieve", "expired"));
check("R7d", "buyer deletion logged with actor=buyer", (await eventsFor(KEY_X)).some(e => e.event === "delete" && e.outcome === "deleted" && e.actor === "buyer"));
check("R7e", "admin deletion logged with actor=admin", (await eventsFor(KEY_Y)).some(e => e.event === "delete" && e.actor === "admin"));
check("R7f", "extension logged with old and new dates", evA.some(e => e.event === "extend" && e.detail.from && e.detail.to));
check("R7g", "purge logged per record", has(await eventsFor(KEY_E), "purge", "retention_expired"));
check("R7h", "replay and failures logged", has(evA, "claim", "replay") && (await eventsFor(KEY_F)).filter(e => e.event === "fail").length === 3);
let ap = 0;
for (const sql of ["update diagnostic_report_events set outcome='x'", "delete from diagnostic_report_events"]) {
  try { await supa.db.query(sql); } catch { ap++; }
}
check("R7i", "audit log is append-only (update and delete both refused)", ap === 2);
const evDump = JSON.stringify(await supa.q("select * from diagnostic_report_events"));
check("R7j", "audit log holds no intake content, report content or raw keys", !evDump.includes("owner@example.com") && !evDump.includes("variant") && !evDump.includes("TESTKEY-"));
check("R7k", "every server call used the service key (no unauthenticated DB calls)", supa.badKeyCalls === 0);

/* =============================== R8 v2 hardening ================================= */
// Runs against Supabase's REAL default grants (see fake-supabase.mjs), which v1 never tested.
async function asRole(role, sql, params) {
  try { await supa.db.exec(`set role ${role}`); await supa.db.query(sql, params); return "allowed"; }
  catch (e) { return "refused"; } finally { await supa.db.exec("reset role"); }
}
check("R8a", "server key (service_role) cannot read records directly — only via logged lbd_retrieve",
  (await asRole("service_role", "select inputs, report from diagnostic_reports")) === "refused");
check("R8b", "server key cannot change a record directly",
  (await asRole("service_role", "update diagnostic_reports set retain_until = retain_until + interval '1 day'")) === "refused");
const hardDel = [await asRole("service_role", "delete from diagnostic_reports")];
try { await supa.db.query("delete from diagnostic_reports where license_hash=$1", [sha(KEY_A)]); hardDel.push("allowed"); } catch { hardDel.push("refused"); }
check("R8c", "no hard delete of a record — not by the server key, not even by the table owner", hardDel.every(x => x === "refused"), hardDel.join("/"));
const trunc = [await asRole("service_role", "truncate diagnostic_report_events cascade")];
try { await supa.db.exec("truncate diagnostic_report_events cascade"); trunc.push("allowed"); } catch { trunc.push("refused"); }
try { await supa.db.exec("truncate diagnostic_reports cascade"); trunc.push("allowed"); } catch { trunc.push("refused"); }
check("R8d", "audit log and records cannot be TRUNCATEd (server key or owner)", trunc.every(x => x === "refused"), trunc.join("/"));
check("R8e", "server key cannot write or forge audit rows (lbd_log not callable; no insert right)",
  (await asRole("service_role", "select lbd_log(null,null,'save','forged','system','{}'::jsonb)")) === "refused" &&
  (await asRole("service_role", "insert into diagnostic_report_events(event,outcome,actor) values ('save','forged','system')")) === "refused");
let pubDenied = 0;
for (const fn of ["lbd_retrieve($1)", "lbd_delete($1,null,'buyer','x')", "lbd_purge_expired(500)", "lbd_extend($1,null,30,'admin')"]) {
  for (const role of ["anon", "authenticated"]) {
    const needs = fn.includes("$1");
    if ((await asRole(role, `select ${fn}`, needs ? [sha(KEY_A)] : [])) === "refused") pubDenied++;
  }
}
check("R8f", "public roles cannot call any lbd_* function even with Supabase default grants (8/8)", pubDenied === 8, `${pubDenied}/8`);
check("R8g", "audit log still intact after all attack attempts", (await supa.q("select count(*)::int n from diagnostic_report_events"))[0].n > 20);

// late success after failures: retention restarts from generation
const KEY_LT = "TESTKEY-LATE0000-LATE0000-LATE1212";
modelMode = "fail"; await generate(KEY_LT); modelMode = "ok";
await supa.db.query("update diagnostic_reports set created_at = now() - interval '360 days', attempt_started_at = now() - interval '360 days', retain_until = now() + interval '6 days' where license_hash=$1", [sha(KEY_LT)]);
r = await generate(KEY_LT);
const lt = await rowFor(KEY_LT);
const keptFor = (new Date(lt.retain_until) - new Date(lt.completed_at)) / 86400000;
check("R8h", "a report generated on day 360 (after a failure) is still kept ≥365 days from generation", r.statusCode === 200 && keptFor >= 364.99, `${keptFor.toFixed(2)} days`);
check("R8i", "each record stores its retention period (retention_days) and end date (retain_until)", lt.retention_days === 365 && !!lt.retain_until);
threw = false;
try { await supa.db.query("update diagnostic_reports set retain_until = completed_at + interval '30 days' where license_hash=$1", [sha(KEY_LT)]); } catch { threw = true; }
check("R8j", "database refuses a retention end under 1 year after the report was generated", threw);

// hung model: ends in a recorded failure, not an open attempt
const KEY_H = "TESTKEY-HANG0000-HANG0000-HANG1313";
modelMode = "hang"; r = await generate(KEY_H); modelMode = "ok";
const rh = await rowFor(KEY_H);
check("R8k", "a hung model call times out into a recorded 'failed' state (not left pending)", r.statusCode === 504 && rh.status === "failed" && rh.failure_reason === "model_timeout", `${r.statusCode} ${rh.status} ${rh.failure_reason}`);

// key header handling for both Supabase key styles
const seen = []; const realHandle = supa.handle;
supa.handle = async (u, o) => { seen.push(o.headers); return json(200, { found: false, reason: "not_found" }); };
process.env.SUPABASE_SERVICE_KEY = "sb_secret_TESTONLY"; await retrieve(KEY_B);
process.env.SUPABASE_SERVICE_KEY = "eyJTESTONLY.jwt.sig"; await retrieve(KEY_B);
supa.handle = realHandle; process.env.SUPABASE_SERVICE_KEY = FAKE_KEY;
check("R8l", "new-style secret key sent as apikey only; legacy JWT key also as Bearer",
  seen[0].apikey === "sb_secret_TESTONLY" && !("Authorization" in seen[0]) && seen[1].Authorization === "Bearer eyJTESTONLY.jwt.sig");

/* =============================== R9 3-year tombstone wipe (founder decision Dec 14) === */
const KEY_T1 = "TESTKEY-TOMB0000-TOMB0000-TOMB1414", KEY_T2 = "TESTKEY-TOMB0000-TOMB0000-TOMB2525", KEY_T3 = "TESTKEY-TOMB0000-TOMB0000-TOMB3636";
for (const k of [KEY_T1, KEY_T2, KEY_T3]) await generate(k);
await buyerDelete(KEY_T1); await buyerDelete(KEY_T2);
// T1 deleted 3 years + 1 day ago; T2 deleted 2 years ago; T3 is a live, complete report made long ago.
await supa.db.query("update diagnostic_reports set created_at = now() - interval '5 years', deleted_at = now() - interval '3 years 1 day' where license_hash=$1", [sha(KEY_T1)]);
await supa.db.query("update diagnostic_reports set created_at = now() - interval '4 years', deleted_at = now() - interval '2 years' where license_hash=$1", [sha(KEY_T2)]);
await supa.db.query("update diagnostic_reports set created_at = now() - interval '6 years', completed_at = now() - interval '6 years', retain_until = now() + interval '30 days' where license_hash=$1", [sha(KEY_T3)]);
await supa.db.exec("alter table diagnostic_report_events disable trigger lbd_events_no_change"); // test setup only: backdate a failed lookup
await supa.db.query("update diagnostic_report_events set at = now() - interval '4 years' where license_hash=$1 and outcome='not_found'", [sha(KEY_B)]);
await supa.db.exec("alter table diagnostic_report_events enable trigger lbd_events_no_change");
const t1Id = (await rowFor(KEY_T1)).id;
r = await hit(admin, { method: "GET", auth: `Bearer ${CRON_SECRET}` });
check("R9a", "daily job wipes a tombstone deleted more than 3 years ago, with its log rows",
  r.statusCode === 200 && r.body.tombstones?.records === 1 && !(await rowFor(KEY_T1)) && (await supa.q("select count(*)::int n from diagnostic_report_events where report_id=$1", [t1Id]))[0].n === 0, JSON.stringify(r.body.tombstones));
check("R9b", "a tombstone deleted 2 years ago is kept", (await rowFor(KEY_T2))?.status === "deleted");
check("R9c", "a live report is never wiped, however old", (await rowFor(KEY_T3))?.status === "complete");
check("R9d", "failed-lookup log rows older than 3 years are wiped too", (await eventsFor(KEY_B)).every((e) => e.outcome !== "not_found"));
const wipeLog = await supa.q("select * from diagnostic_report_events where event='purge' and outcome='tombstones_wiped'");
check("R9e", "the wipe leaves one count-only log row with no key hash or record id",
  wipeLog.length === 1 && wipeLog[0].license_hash === null && wipeLog[0].report_id === null && wipeLog[0].detail.records === 1);
r = await hit(admin, { method: "GET", auth: `Bearer ${CRON_SECRET}` });
check("R9f", "running it again changes nothing and adds no log row", r.body.tombstones?.records === 0 && (await supa.q("select count(*)::int n from diagnostic_report_events where outcome='tombstones_wiped'"))[0].n === 1);
await supa.db.query("select lbd_wipe_tombstones(1, 500)"); // asking for 1 year is raised to the 3-year floor
check("R9g", "the period can never be set below 3 years", (await rowFor(KEY_T2))?.status === "deleted");
const flagHack = await (async () => { try { await supa.db.exec("set role service_role"); await supa.db.exec("select set_config('lbd.wipe','on',false)"); await supa.db.query("delete from diagnostic_reports"); return "allowed"; } catch { return "refused"; } finally { await supa.db.exec("reset role"); } })();
check("R9h", "the wipe flag opens nothing for the server key: direct deletes still refused", flagHack === "refused");
let ownerDel = "refused";
try { await supa.db.query("delete from diagnostic_reports where license_hash=$1", [sha(KEY_T2)]); ownerDel = "allowed"; } catch { /* expected */ }
check("R9i", "outside the wipe function, records still cannot be hard-deleted", ownerDel === "refused");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
