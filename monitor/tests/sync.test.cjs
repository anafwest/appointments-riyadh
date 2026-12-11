// Offline regression tests. No requests to production Firebase or real appointment data.
// Run: node --test monitor/tests/*.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
function section(a, b) { const i = html.indexOf(a); assert.ok(i >= 0); return html.slice(i, html.indexOf(b, i)); }
const source = section("        const STORAGE_KEY =", '        async function connectGh()') +
  section('        function startFirestoreListener()', '        function startPolling()') +
  section('        function statBox(', '        const ALERT_OFFICE_MAILS');
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function db(rows = [], rev = 1) { return { appointments: rows, rev, users: [], departments: [], meta: {} }; }
function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key), values };
}
function setup(options = {}) {
  const storage = options.storage || memoryStorage();
  const timers = new Map(); let timerId = 0;
  const elements = Object.fromEntries(['sync-status', 'sync-message', 'settings-overlay', 'login-overlay', 'stats-grid', 'sync-diagnostic-output', 'sync-diagnostic-details', 'sync-merge-conflicts', 'sync-merge-conflicts-output'].map(id => [id, { style: {}, dataset: {}, hidden: true, textContent: '' }]));
  const context = {
    localStorage: storage, sessionStorage: memoryStorage(), TextEncoder,
    document: { hidden: false, getElementById: id => elements[id] },
    window: {}, navigator: { onLine: true },
    console: { warn() {}, error() {} },
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout(id) { timers.delete(id); },
    setInterval() {}, fetch: async () => ({ ok: false }),
    render() {}, renderDeptOptions() {}, normStr: value => String(value || '').trim(), isDone: a => !!a.status, adminDeptFilter: null, adminThreadFilter: false, adminStatusFilter: false, currentTab: 'active', loadWaCfg() { return {}; }, applyUser() {},
    USERS: [], DEPARTMENTS: [], WA: {}, waDirty: false, currentUser: null,
    ...options.context
  };
  vm.createContext(context); vm.runInContext(source, context);
  const run = code => vm.runInContext(code, context);
  const state = () => JSON.parse(run('JSON.stringify({appointments, dirtyIds: [...dirtyIds], dirtyDeletes: [...dirtyDeletes], syncing, retryAttempt, usersDirty, deptsDirty, metaDirty, waDirty, META, LAST_REV})'));
  const setRows = (rows, baseline = rows) => {
    context.rows = clone(rows); context.baseline = clone(baseline);
    run('appointments = rows; LAST_SYNCED = {}; baseline.forEach(a => LAST_SYNCED[a.id] = JSON.stringify(a));');
  };
  const journal = () => JSON.parse(storage.getItem('appointments_sync_v1'));
  return { context, run, state, setRows, journal, storage, timers, elements };
}
function server(s, options = {}) {
  // Mirrors the items-v2 architecture: a shared settings document plus one document per appointment.
  let data = clone(s); let writes = 0; let blindWrites = 0;
  const items = new Map();
  const mainSnap = () => ({ metadata: { fromCache: false, hasPendingWrites: false }, exists: () => data !== null, data: () => ({ db: clone(data) }) });
  const itemsSnap = () => ({ metadata: { fromCache: false }, forEach(fn) { [...items.values()].forEach(v => fn({ data: () => clone(v) })); } });
  const api = {
    dbFirestore: {}, docRef: {}, itemsCol: {},
    doc(_db, col, id) { return { col, id: String(id) }; },
    async getDoc() { return mainSnap(); },
    async getDocFromServer() { return mainSnap(); },
    async getDocs() { return itemsSnap(); },
    async getDocsFromServer() { return itemsSnap(); },
    async runTransaction(_db, work) {
      let next;
      const stagedItems = new Map(); const stagedDeletes = new Set();
      const tx = {
        async get() { return { exists: () => data !== null, data: () => ({ db: clone(data) }) }; },
        set(ref, payload) { if (ref && ref.col === 'appointments_items') stagedItems.set(ref.id, clone(payload)); else next = clone(payload.db); },
        delete(ref) { if (ref && ref.col === 'appointments_items') stagedDeletes.add(ref.id); }
      };
      const result = await work(tx);
      if (options.beforeCommit) await options.beforeCommit();
      if (options.failure) throw Object.assign(new Error('rejected'), { code: options.failure });
      stagedItems.forEach((v, k) => items.set(k, v)); stagedDeletes.forEach(k => items.delete(k));
      data = next; writes++;
      return result;
    },
    async setDoc() { blindWrites++; }
  };
  const composed = () => {
    const d = clone(data) || { rev: 0, users: [], departments: [], meta: {} };
    const seen = new Set([...items.keys()]);
    d.appointments = [...items.values()].map(clone).concat((Array.isArray(d.appointments) ? d.appointments : []).filter(a => a && !seen.has(String(a.id))));
    return d;
  };
  const visible = () => { const d = composed(); return d.appointments.filter(a => !(d.deletedAppointments || {})[a.id]); };
  return { api, data: composed, visible, writes: () => writes, blindWrites: () => blindWrites };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('offline save persists before debounce; reload and empty server keep new appointment', () => {
  const a = setup(); a.setRows([], []);
  a.run('appointments.push({id: 2, name: "new"}); saveAppointments(appointments);');
  assert.equal(a.journal().pending[0].id, 2);
  const b = setup({ storage: a.storage }); b.run('restoreLocalState(); applyRemote({appointments: [], rev: 2}, true);');
  assert.equal(b.state().appointments[0].id, 2); assert.deepEqual(b.state().dirtyIds, [2]);
});
test('failed/missing SDK is never reported as server success and schedules retry', async () => {
  const s = setup(); s.run('appointments = [{id: 2}]; saveAppointments(appointments);');
  await s.run('doSync()');
  assert.deepEqual(s.state().dirtyIds, [2]); assert.equal(s.journal().pending.length, 1);
  assert.ok([...s.timers.values()].some(t => t.delay === 2000));
  assert.match(s.elements['sync-message'].textContent, /لم يؤكد الخادم/);
  assert.doesNotMatch(s.elements['sync-message'].textContent, /تم تأكيد/);
});
test('permission denied keeps journal and exposes the actual Firebase failure category', async () => {
  const s = setup(); const remote = server(db(), { failure: 'permission-denied' }); s.context.window.__FS = remote.api;
  s.run('appointments = [{id: 1}]; saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(remote.writes(), 0); assert.equal(remote.blindWrites(), 0);
  assert.equal(s.journal().pending.length, 1); assert.match(s.elements['sync-message'].textContent, /صلاحية/);
});
test('dirty edit wins over an old server snapshot, including after browser restart', () => {
  const a = setup(); a.setRows([{ id: 1, name: 'old' }]); a.run('appointments[0].name="edited"; saveAppointments(appointments);');
  const b = setup({ storage: a.storage }); b.run('restoreLocalState();');
  b.context.remote = db([{ id: 1, name: 'old' }], 3); b.run('applyRemote(remote, true);');
  assert.equal(b.state().appointments[0].name, 'edited'); assert.deepEqual(b.state().dirtyIds, [1]);
});
test('transaction preserves other users appointments and clean remote edits', async () => {
  const s = setup(); s.setRows([{ id: 1, name: 'old' }]);
  const remote = server(db([{ id: 1, name: 'server edit' }, { id: 3, name: 'other user' }])); s.context.window.__FS = remote.api;
  s.run('appointments.push({id: 2, name: "new"}); saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(remote.data().appointments.length, 3);
  assert.equal(s.state().appointments.find(a => a.id === 1).name, 'server edit');
  assert.equal(s.journal().pending.length, 0); assert.equal(s.elements['sync-status'].dataset.state, 'saved');
});
test('new appointment and edit made while a write is in flight survive acknowledgement', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const s = setup(); const remote = server(db(), { beforeCommit: () => gate }); s.context.window.__FS = remote.api;
  s.run('appointments=[{id:1,name:"sent"}];saveAppointments(appointments);'); const syncing = s.run('doSync()'); await tick();
  s.run('appointments[0].name="newer edit";appointments.push({id:2,name:"added during write"});saveAppointments(appointments);');
  release(); await syncing;
  assert.equal(s.state().appointments.length, 2); assert.equal(s.state().appointments[0].name, 'newer edit');
  assert.deepEqual(s.state().dirtyIds.sort(), [1, 2]); assert.equal(s.journal().pending.length, 2);
  await s.run('doSync()'); assert.equal(remote.data().appointments.length, 2); assert.equal(s.journal().pending.length, 0);
});
test('deletions survive reload and backups cannot resurrect a deleted appointment', async () => {
  const s = setup(); s.setRows([{ id: 1 }]); s.run('appointments=[];saveAppointments(appointments);');
  s.storage.setItem('appointments_force', JSON.stringify({ appointments: [{ id: 1 }] }));
  const b = setup({ storage: s.storage }); b.run('restoreLocalState(); applyRemote({appointments:[{id:1}],rev:3},true);');
  assert.equal(b.state().appointments.length, 0); assert.deepEqual(b.state().dirtyDeletes, [1]);
  const remote = server(db([{ id: 1 }])); b.context.window.__FS = remote.api; await b.run('doSync()');
  assert.equal(remote.visible().length, 0); assert.deepEqual(b.state().dirtyDeletes, []);
  const c = setup({ storage: b.storage }); c.run('restoreLocalState();'); assert.equal(c.state().appointments.length, 0);
});
test('deleting a not-yet-acknowledged addition during write is not undone by acknowledgement', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const s = setup(); const remote = server(db(), { beforeCommit: () => gate }); s.context.window.__FS = remote.api;
  s.run('appointments=[{id:1}];saveAppointments(appointments);'); const p = s.run('doSync()'); await tick();
  s.run('appointments=[];saveAppointments(appointments);'); release(); await p;
  assert.equal(s.state().appointments.length, 0); assert.deepEqual(s.state().dirtyDeletes, [1]);
  await s.run('doSync()'); assert.equal(remote.visible().length, 0);
});
test('static db.json cannot roll back an authoritative Firestore read', () => {
  const s = setup(); s.run('applyRemote({appointments:[{id:1,name:"live"}],rev:2},true);applyRemote({appointments:[{id:1,name:"stale"},{id:2}],rev:99},false);');
  assert.deepEqual(s.state().appointments, [{ id: 1, name: 'live' }]); assert.equal(s.state().LAST_REV, 2);
});
test('static bootstrap is not acknowledgement and does not discard pending data', () => {
  const s = setup(); s.run('appointments=[{id:2}];saveAppointments(appointments);applyRemote({appointments:[{id:1}],rev:99},false);');
  assert.deepEqual(s.state().appointments.map(a => a.id).sort(), [1, 2]); assert.deepEqual(s.state().dirtyIds, [2]);
});
test('offline is handled without attempting any server write', async () => {
  const s = setup(); const remote = server(db()); s.context.window.__FS = remote.api; s.context.navigator.onLine = false;
  s.run('appointments=[{id:1}];saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(remote.writes(), 0); assert.equal(s.journal().pending.length, 1);
});
test('failed reads throw rather than fabricate an empty server database', async () => {
  const s = setup(); await assert.rejects(s.run('ghGetDb(true)'), /تعذّر تحميل/);
});
test('storage quota fallback preserves essential pending changes without the full cache', () => {
  const storage = memoryStorage(); const set = storage.setItem;
  storage.setItem = (key, value) => { if (JSON.parse(value).cache) throw new Error('quota'); set(key, value); };
  const s = setup({ storage }); s.run('appointments=[{id:1}];saveAppointments(appointments);');
  assert.equal(s.journal().cache, undefined); assert.equal(s.journal().pending[0].id, 1);
  const b = setup({ storage }); b.run('restoreLocalState();'); assert.equal(b.state().appointments[0].id, 1);
});
test('total local storage failure is visible and save reports unsafe rather than pretending success', () => {
  const storage = memoryStorage(); storage.setItem = () => { throw new Error('quota'); };
  const s = setup({ storage }); assert.equal(s.run('appointments=[{id:1}];saveAppointments(appointments);'), false);
  assert.equal(s.state().appointments.length, 1); assert.match(s.elements['sync-message'].textContent, /لا تغلق الصفحة/);
});
test('settings dirty flags and edits survive reload and concurrent acknowledgement', async () => {
  const s = setup(); s.run('USERS=[{user:"test"}];usersDirty=true;META={directorSignature:"sig"};metaDirty=true;scheduleSync();');
  const b = setup({ storage: s.storage }); b.run('restoreLocalState();');
  assert.equal(b.state().usersDirty, true); assert.equal(b.state().META.directorSignature, 'sig');
  const remote = server(db()); b.context.window.__FS = remote.api; await b.run('doSync()');
  assert.equal(remote.data().users[0].user, 'test'); assert.equal(b.state().usersDirty, false); assert.equal(b.state().metaDirty, false);
});
test('SDK retry uses immutable captured input instead of silently acknowledging later additions', async () => {
  const s = setup(); let setCount = 0;
  s.context.window.__FS = {
    itemsCol: {}, doc(_d, col, id) { return { col, id: String(id) }; },
    async runTransaction(_db, work) {
      const tx = { async get() { return { exists: () => true, data: () => ({ db: db() }) }; }, set() { setCount++; }, delete() {} };
      await work(tx); s.run('appointments.push({id:2});saveAppointments(appointments);'); return work(tx);
    },
    async getDocFromServer() { return { exists: () => true, data: () => ({ db: db([], 2) }) }; },
    async getDocsFromServer() { return { metadata: { fromCache: false }, forEach(fn) { [{ id: 1 }].forEach(v => fn({ data: () => v })); } }; }
  };
  s.run('appointments=[{id:1}];saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(setCount, 4); assert.deepEqual(s.state().dirtyIds, [2]);
});
test('a slow transaction cannot overlap a retry or overwrite a newer write later', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const s = setup(); const remote = server(db(), { beforeCommit: () => gate }); s.context.window.__FS = remote.api;
  s.run('appointments=[{id:1}];saveAppointments(appointments);'); const p = s.run('doSync()'); await tick();
  [...s.timers.values()].find(t => t.delay === 15000).fn();
  assert.equal(s.state().syncing, true); await s.run('doSync()'); assert.equal(remote.writes(), 0);
  release(); await p; assert.equal(remote.writes(), 1); assert.equal(s.journal().pending.length, 0);
});
test('listener ignores cached and locally pending snapshots', async () => {
  const s = setup(); let notify;
  s.context.window.__FS = {
    itemsCol: {}, onSnapshot(_ref, options, cb) { notify = cb; return () => {}; },
    async getDocFromServer() { return { exists: () => true, data: () => ({ db: db([{ id: 9 }]) }) }; },
    async getDocsFromServer() { return { metadata: { fromCache: false }, forEach() {} }; }
  };
  s.run('startFirestoreListener();');
  const snap = metadata => ({ metadata, exists: () => true, data: () => ({ db: db([{ id: 9 }]) }) });
  notify(snap({ fromCache: true })); assert.equal(s.state().appointments.length, 0);
  notify(snap({ hasPendingWrites: true })); assert.equal(s.state().appointments.length, 0);
  notify(snap({ fromCache: false, hasPendingWrites: false }));
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.state().appointments[0].id, 9);
});
test('oversized document remains queued with actionable status instead of losing appointments', async () => {
  const s = setup(); const remote = server(db()); s.context.window.__FS = remote.api;
  s.run('appointments=[{id:1,statement:"x".repeat(960000)}];saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(remote.writes(), 0); assert.equal(s.journal().pending.length, 1); assert.match(s.elements['sync-message'].textContent, /حجم/);
});
test('different tabs additions survive even when their shared cache overwrites the other tab cache', () => {
  const storage = memoryStorage();
  const a = setup({ storage }); const b = setup({ storage });
  a.run('restoreLocalState();'); b.run('restoreLocalState();');
  a.run('appointments=[{id:101,name:"tab A"}];saveAppointments(appointments);');
  b.run('appointments=[{id:202,name:"tab B"}];saveAppointments(appointments);');
  const restarted = setup({ storage }); restarted.run('restoreLocalState();applyRemote({appointments:[],rev:2},true);');
  assert.deepEqual(restarted.state().appointments.map(a => a.id).sort(), [101, 202]);
  assert.deepEqual(restarted.state().dirtyIds.sort(), [101, 202]);
});
test('confirmed records remove per-record recovery copies, so acknowledged deletions stay deleted', async () => {
  const s = setup(); const remote = server(db()); s.context.window.__FS = remote.api;
  s.run('appointments=[{id:1}];saveAppointments(appointments);'); assert.ok(s.storage.getItem('appointments_pending_v1:1'));
  await s.run('doSync()'); assert.equal(s.storage.getItem('appointments_pending_v1:1'), null);
  s.run('appointments=[];saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(s.storage.getItem('appointments_pending_v1:1'), null);
  const b = setup({ storage: s.storage }); b.run('restoreLocalState();'); assert.equal(b.state().appointments.length, 0);
});
test('server confirmation after restart acknowledges a previously committed pending record', () => {
  const a = setup(); a.run('appointments=[{id:1}];saveAppointments(appointments);');
  const b = setup({ storage: a.storage }); b.run('restoreLocalState();applyRemote({appointments:[{id:1}],rev:2},true);');
  assert.equal(b.storage.getItem('appointments_pending_v1:1'), null); assert.equal(b.state().dirtyIds.length, 0);
});
test('pending records remain recoverable if the shared cache JSON is corrupt', () => {
  const a = setup(); a.run('appointments=[{id:1,name:"safe record"}];saveAppointments(appointments);');
  a.storage.setItem('appointments_sync_v1', '{broken');
  const b = setup({ storage: a.storage }); b.run('restoreLocalState();');
  assert.equal(b.state().appointments[0].name, 'safe record'); assert.deepEqual(b.state().dirtyIds, [1]);
});
test('automatic retry retains pending data until a subsequent successful server acknowledgement', async () => {
  const s = setup(); const remote = server(db());
  s.run('appointments=[{id:1}];saveAppointments(appointments);'); await s.run('doSync()');
  const retry = [...s.timers.values()].find(t => t.delay === 2000);
  s.context.window.__FS = remote.api; retry.fn(); await tick();
  assert.equal(remote.writes(), 1); assert.equal(s.journal().pending.length, 0);
});
test('even a previously confirmed appointment survives an unexpectedly empty newer server snapshot', () => {
  const s = setup(); s.setRows([{ id: 1, name: 'confirmed appointment' }]);
  s.run('applyRemote({appointments:[],rev:9},true);');
  assert.equal(s.state().appointments[0].id, 1); assert.deepEqual(s.state().dirtyIds, [1]);
  assert.equal(s.journal().pending[0].id, 1);
});
test('an explicit remote deletion receipt removes a clean cached row and prevents legacy resurrection', () => {
  const s = setup(); s.setRows([{ id: 1 }]);
  s.run('legacyRecovery=[{id:1}];applyRemote({appointments:[],deletedAppointments:{1:123},rev:9},true);');
  assert.equal(s.state().appointments.length, 0); assert.deepEqual(s.state().dirtyIds, []);
});
test('deletion transactions write a receipt rather than silently dropping a record', async () => {
  const s = setup(); s.setRows([{ id: 1 }]); const remote = server(db([{ id: 1 }])); s.context.window.__FS = remote.api;
  s.run('appointments=[];saveAppointments(appointments);'); await s.run('doSync()');
  assert.equal(remote.visible().length, 0); assert.equal(typeof remote.data().deletedAppointments['1'], 'number');
});

function rows(count, start = 1) {
  return Array.from({ length: count }, (_, i) => ({ id: start + i, name: 'test ' + (start + i), number: 'REQ-' + (start + i) }));
}
test('107-row journal cannot hide 110-row legacy backup and a missing record in appointments_data', async () => {
  const storage = memoryStorage({
    appointments_sync_v1: JSON.stringify({ version: 1, cache: rows(107), pending: [], deletes: [], settings: {}, savedAt: 1 }),
    appointments_backup: JSON.stringify({ appointments: rows(110) }),
    appointments_data: JSON.stringify([rows(1, 111)[0]])
  });
  const s = setup({ storage }); s.run('restoreLocalState();');
  assert.equal(s.state().appointments.length, 111);
  s.context.seed = db(rows(106)); s.run('applyRemote(seed, true);');
  assert.equal(s.state().appointments.length, 111); assert.equal(s.journal().pending.length, 5);
  const remote = server(db(rows(106))); s.context.window.__FS = remote.api;
  await s.run('doSync()');
  assert.equal(remote.data().appointments.length, 111); assert.equal(s.journal().pending.length, 0);
  assert.match(s.elements['sync-message'].textContent, /إجمالي الخادم: 111/);
  assert.match(s.elements['sync-message'].textContent, /الخادم: 111/);
});
test('legacy recovery only fills missing IDs and never overwrites a current local or server edit', () => {
  const storage = memoryStorage({ appointments_force: JSON.stringify({ appointments: [{ id: 1, name: 'old' }, { id: 2, name: 'recovered' }] }) });
  const s = setup({ storage }); s.setRows([{ id: 1, name: 'current' }]); s.run('persistSyncState();');
  const b = setup({ storage }); b.run('restoreLocalState();applyRemote({appointments:[{id:1,name:"server latest"}],rev:9},true);');
  assert.equal(b.state().appointments.find(a => a.id === 1).name, 'server latest');
  assert.equal(b.state().appointments.find(a => a.id === 2).name, 'recovered');
});
test('confirmed deletion receipts survive reload and block recovery from an older larger backup', async () => {
  const s = setup(); s.setRows([{ id: 1 }]); const remote = server(db([{ id: 1 }])); s.context.window.__FS = remote.api;
  s.run('appointments=[];saveAppointments(appointments);'); await s.run('doSync()');
  s.storage.setItem('appointments_backup', JSON.stringify({ appointments: [{ id: 1 }] }));
  const b = setup({ storage: s.storage }); b.run('restoreLocalState();');
  assert.equal(b.state().appointments.length, 0);
});
test('107 local rows and 110 overlapping backup rows merge to 111 real unique requests', () => {
  const s = setup(); s.setRows(rows(107));
  s.context.backup = { appointments: [...rows(106), ...rows(4, 108)] };
  const plan = JSON.parse(s.run('JSON.stringify(planBackupMerge(backup))'));
  assert.equal(plan.additions.length, 4); assert.equal(plan.skipped, 106);
  assert.equal(new Set([...s.state().appointments, ...plan.additions].map(a => a.id)).size, 111);
  assert.equal(s.state().appointments.length, 107); // Preview is read-only.
});
test('reimport deduplicates numeric-string IDs and ignores deletions/settings from a backup', () => {
  const s = setup(); s.setRows(rows(1));
  s.context.backup = { appointments: [{ id: '1', name: 'do not overwrite' }, { id: '2', name: 'new' }, { id: 2, name: 'duplicate' }], deletedIds: [1], users: [{ user: 'ignored' }] };
  const plan = JSON.parse(s.run('JSON.stringify(planBackupMerge(backup))'));
  assert.equal(plan.skipped, 2); assert.deepEqual(plan.additions.map(a => a.id), [2]);
  assert.equal(s.state().appointments[0].name, 'test 1');
});
test('invalid import is rejected atomically instead of dropping requests from the current list', () => {
  const s = setup(); s.setRows(rows(2));
  s.context.backup = { appointments: [{ id: 3, name: 'valid' }, { id: 4 }] };
  assert.throws(() => s.run('planBackupMerge(backup)'), /غير صالحة/);
  assert.equal(s.state().appointments.length, 2); assert.equal(s.storage.getItem('appointments_sync_v1'), null);
});
test('import cancellation changes no rows and writes no journal', async () => {
  const s = setup({ context: { currentUser: { role: 'admin' }, alert() {}, confirm: () => false } });
  s.setRows(rows(1)); s.context.input = { value: 'backup.json', files: [{ size: 40, text: async () => JSON.stringify({ appointments: rows(2) }) }] };
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments.length, 1); assert.equal(s.context.input.value, '');
  assert.equal(s.storage.getItem('appointments_sync_v1'), null);
});
test('confirmed backup import is missing-only, remains durable, and is idempotent', async () => {
  const s = setup({ context: { currentUser: { role: 'admin' }, alert() {}, confirm: () => true } });
  s.setRows(rows(107));
  s.context.input = { value: '', files: [{ size: 100, text: async () => JSON.stringify({ appointments: [...rows(106), ...rows(4, 108)] }) }] };
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments.length, 111); assert.equal(s.journal().pending.length, 4);
  await s.run('importLocalBackup(input)'); assert.equal(s.state().appointments.length, 111);
  const b = setup({ storage: s.storage }); b.run('restoreLocalState();'); assert.equal(b.state().appointments.length, 111);
});
test('static fallback is visibly marked unverified, not reported as the complete server total', () => {
  const s = setup(); s.context.seed = db(rows(106)); s.run('applyRemote(seed, false);');
  assert.equal(s.elements['sync-status'].dataset.state, 'readonly');
  assert.match(s.elements['sync-message'].textContent, /قد لا يشمل جميع الطلبات/);
  assert.match(s.elements['sync-message'].textContent, /الخادم: غير متحقق/);
});
test('storage reconciliation discovers another tabs new pending appointment without a reload', () => {
  const a = setup(); a.setRows(rows(110)); a.run('persistSyncState();');
  const b = setup({ storage: a.storage }); b.run('restoreLocalState();');
  b.run('appointments.push({id:111,name:"new tab"});saveAppointments(appointments);');
  a.run('reconcileLocalCopies();');
  assert.equal(a.state().appointments.length, 111); assert.ok(a.state().dirtyIds.includes(111));
});
test('retry with no dirty records actively rereads the server even if a listener already exists', async () => {
  const s = setup(); let reads = 0;
  s.context.window.__FS = { itemsCol: {}, onSnapshot() { return () => {}; }, async getDocFromServer() { reads++; return { exists: () => true, data: () => ({ db: db(rows(111), 3) }) }; }, async getDocs() { return { metadata: { fromCache: false }, forEach() {} }; } };
  s.run('fsState="up";startFirestoreListener();retrySyncNow();'); await tick();
  assert.equal(reads, 1); assert.equal(s.state().appointments.length, 111);
});
test('a delayed older authoritative read cannot replace a newer 111-row snapshot', () => {
  const s = setup(); s.context.newer = db(rows(111), 30); s.context.older = db(rows(107), 29);
  s.run('applyRemote(newer,true);applyRemote(older,true);');
  assert.equal(s.state().appointments.length, 111); assert.equal(s.state().LAST_REV, 30);
  assert.equal(s.state().dirtyIds.length, 0);
});
test('backup merge never restores a request with a known explicit deletion receipt', () => {
  const s = setup(); s.setRows(rows(1));
  s.run('confirmedDeletions={2:123};'); s.context.backup = { appointments: rows(3) };
  const plan = JSON.parse(s.run('JSON.stringify(planBackupMerge(backup))'));
  assert.deepEqual(plan.additions.map(a => a.id), [3]); assert.equal(plan.deleted, 1);
});

function primaryStat(s) {
  s.run('updateStats();');
  return s.elements['stats-grid'].innerHTML.match(/class="stat-number">([^<]*)/)[1];
}
test('a 111-row local cache is not displayed as the shared server total before verification', () => {
  const s = setup({ context: { currentUser: { role: 'admin' } } }); s.setRows(rows(111));
  assert.equal(primaryStat(s), '—');
  assert.match(s.elements['stats-grid'].innerHTML, /غير متحقق/);
});
test('107 confirmed records plus four local additions still show shared total 107, not 111', () => {
  const s = setup({ context: { currentUser: { role: 'admin' } } });
  s.context.remote = db(rows(107)); s.context.extra = rows(4, 108);
  s.run('applyRemote(remote,true);appointments.push(...extra);saveAppointments(appointments);');
  assert.equal(s.state().appointments.length, 111); assert.equal(primaryStat(s), '107');
  const summary = JSON.parse(s.run('JSON.stringify(localRequestSummary())'));
  assert.equal(summary.additions, 4); assert.equal(summary.edits, 0);
  assert.match(s.run('localRequestBadge(appointments[110])'), /لم يصل للخادم/);
});
test('two devices show the same shared total even with different local additions', () => {
  const a = setup({ context: { currentUser: { role: 'admin' } } }); const b = setup({ context: { currentUser: { role: 'admin' } } });
  for (const s of [a, b]) { s.context.remote = db(rows(107)); s.run('applyRemote(remote,true);'); }
  a.run('appointments.push({id:108,name:"only A"});saveAppointments(appointments);');
  b.run('appointments.push({id:109,name:"only B"},{id:110,name:"also B"});saveAppointments(appointments);');
  assert.equal(primaryStat(a), '107'); assert.equal(primaryStat(b), '107');
  assert.equal(a.state().appointments.length, 108); assert.equal(b.state().appointments.length, 109);
});
test('local edits cannot mutate server snapshot metrics before write acknowledgement', () => {
  const s = setup({ context: { currentUser: { role: 'admin' } } }); s.context.remote = db(rows(1));
  s.run('applyRemote(remote,true);appointments[0].status="done";saveAppointments(appointments);');
  assert.equal(s.run('sharedRowsForRole()[0].status'), undefined);
  assert.equal(s.run('localRequestSummary().edits'), 1);
});
test('local pending deletion does not reduce shared count until server commit', async () => {
  const s = setup({ context: { currentUser: { role: 'admin' } } }); s.context.remote = db(rows(2));
  s.run('applyRemote(remote,true);appointments=appointments.filter(a=>a.id!==1);saveAppointments(appointments);');
  assert.equal(primaryStat(s), '2'); assert.equal(s.run('localRequestSummary().deletions'), 1);
  s.context.window.__FS = server(db(rows(2))).api; await s.run('doSync()'); assert.equal(primaryStat(s), '1');
});
test('confirmed snapshot survives restart only as an explicitly stale last-known count', () => {
  const a = setup({ context: { currentUser: { role: 'admin' } } }); a.context.remote = db(rows(110)); a.run('applyRemote(remote,true);');
  const b = setup({ storage: a.storage, context: { currentUser: { role: 'admin' } } }); b.run('restoreLocalState();');
  assert.equal(primaryStat(b), '110'); assert.equal(b.run('snapshotIsFresh()'), false);
  assert.match(b.elements['stats-grid'].innerHTML, /غير محدث/);
});
test('department shared metrics remain scoped to the department, not all cached records', () => {
  const s = setup({ context: { currentUser: { role: 'dept', dept: 'A' } } });
  s.context.remote = db([{ id: 1, department: 'A' }, { id: 2, department: 'B' }]);
  s.run('applyRemote(remote,true);appointments.push({id:3,department:"A"});saveAppointments(appointments);');
  assert.equal(primaryStat(s), '1'); assert.equal(s.run('localRequestSummary().additions'), 1);
  const report = JSON.parse(s.run('JSON.stringify(syncDiagnosticReport())')); assert.equal(report.snapshot.scopedCount, 1);
});
test('read-only server diagnostic performs no writes and does not claim write permission', async () => {
  const s = setup({ context: { currentUser: { role: 'admin' } } }); let writes = 0;
  s.context.window.__FS = { itemsCol: {}, async getDocFromServer() { return { exists: () => true, data: () => ({ db: db(rows(111)) }) }; }, async getDocsFromServer() { return { metadata: { fromCache: false }, forEach() {} }; }, async runTransaction() { writes++; } };
  s.run('appointments=[{id:112,name:"not uploaded"}];saveAppointments(appointments);');
  await s.run('checkServerConnection()');
  assert.equal(writes, 0); assert.equal(s.state().dirtyIds.length, 1);
  const report = JSON.parse(s.run('JSON.stringify(syncDiagnosticReport())'));
  assert.equal(report.read.ok, true); assert.equal(report.write, null); assert.equal(report.snapshot.scopedCount, 111);
  assert.match(s.elements['sync-message'].textContent, /لا يؤكد/);
});
test('read success does not erase a previous permission-denied write failure', async () => {
  const s = setup(); const remote = server(db(), { failure: 'permission-denied' });
  s.context.window.__FS = remote.api; s.run('appointments=[{id:1}];saveAppointments(appointments);'); await s.run('doSync()');
  s.context.window.__FS.getDocFromServer = async () => ({ exists: () => true, data: () => ({ db: db() }) });
  await s.run('checkServerConnection()');
  const report = JSON.parse(s.run('JSON.stringify(syncDiagnosticReport())'));
  assert.equal(report.read.ok, true); assert.equal(report.write.ok, false); assert.equal(report.write.code, 'permission-denied');
});
test('diagnostic reports contain no appointment fields, tokens, raw error messages or arbitrary codes', () => {
  const s = setup(); s.run('appointments=[{id:123,name:"PRIVATE-NAME",phone:"PRIVATE-PHONE"}];GH_TOKEN="PRIVATE-TOKEN";noteSyncFailure({code:"PRIVATE-ERROR",message:"PRIVATE-MESSAGE"},"write");');
  const report = s.run('JSON.stringify(syncDiagnosticReport())');
  assert.doesNotMatch(report, /PRIVATE-|"(?:appointments|name|phone|id|token)"\s*:/); assert.match(report, /unknown/);
});
test('missing SDK and missing database are distinguished by the read diagnostic', async () => {
  const s = setup(); await s.run('checkServerConnection()');
  assert.equal(s.run('lastReadCheck.code'), 'sdk-unavailable');
  s.context.window.__FS = { itemsCol: {}, async getDocFromServer() { return { exists: () => false }; }, async getDocsFromServer() { return { metadata: {}, forEach() {} }; } };
  await s.run('checkServerConnection()'); assert.equal(s.run('lastReadCheck.code'), 'not-found');
});
test('offline status labels the last confirmed count stale and never folds in local additions', () => {
  const s = setup({ context: { currentUser: { role: 'admin' } } }); s.context.remote = db(rows(107));
  s.run('applyRemote(remote,true);appointments.push({id:108});saveAppointments(appointments);');
  s.context.navigator.onLine = false; s.run('setSyncStatus("readonly", {code:"unavailable"});');
  assert.equal(primaryStat(s), '107'); assert.match(s.elements['stats-grid'].innerHTML, /غير محدث/);
  assert.match(s.elements['sync-message'].textContent, /إضافات محلية معلّقة: 1/);
});
test('freshness expires even if the realtime listener stops delivering events', () => {
  const s = setup(); s.context.remote = db(rows(1)); s.run('applyRemote(remote,true);lastConfirmedAt=Date.now()-31000;');
  assert.equal(s.run('snapshotIsFresh()'), false);
});
test('a new verified read can replace a stale cached revision after a server restore', () => {
  const s = setup(); s.run('confirmedRevision=1000;confirmedAppointments=[{id:1}];serverSnapshotFresh=false;recordServerSnapshot({appointments:[{id:1},{id:2}],rev:2});');
  assert.equal(s.run('confirmedRevision'), 2); assert.equal(s.run('sharedRowsForRole().length'), 2);
});

test('items reader prefers original getDoc API and verifies a server snapshot', async () => {
  const s = setup(); let reads = 0;
  s.context.window.__FS = {
    itemsCol: {},
    async getDoc() { reads++; return { metadata: { fromCache: false, hasPendingWrites: false }, exists: () => true, data: () => ({ db: db([], 8) }) }; },
    async getDocFromServer() { throw new Error('ordinary read should use getDoc'); },
    async getDocs() { return { metadata: { fromCache: false }, forEach(fn) { rows(111).forEach(v => fn({ data: () => v })); } }; }
  };
  const result = await s.run('ghGetDb(true)'); s.context.result = result;
  assert.equal(reads, 1); assert.equal(s.run('authoritativeReads.has(result)'), true);
  s.run('applyRemote(result, authoritativeReads.has(result))');
  assert.equal(s.run('syncDiagnosticReport().snapshot.scopedCount'), 111);
  assert.equal(s.run('syncDiagnosticReport().syncMode'), 'firestore-items-v2');
});
test('legacy SDK cache and pending local snapshots are never reported as server confirmation', async () => {
  for (const metadata of [{ fromCache: true, hasPendingWrites: false }, { fromCache: false, hasPendingWrites: true }]) {
    const s = setup(); s.context.window.__FS = {
      itemsCol: {},
      async getDoc() { return { metadata, exists: () => true, data: () => ({ db: db([]) }) }; },
      async getDocs() { return { metadata: { fromCache: metadata.fromCache }, forEach(fn) { rows(110).forEach(v => fn({ data: () => v })); } }; }
    };
    s.run('appointments = [{id: 111, name: "pending"}]; saveAppointments(appointments)');
    const result = await s.run('ghGetDb(true)'); s.context.result = result;
    assert.equal(s.run('authoritativeReads.has(result)'), false);
    s.run('applyRemote(result, authoritativeReads.has(result))');
    assert.equal(s.journal().pending.some(a => a.id === 111), true);
    assert.equal(s.run('syncDiagnosticReport().snapshot.scopedCount'), null);
    assert.equal(s.run('syncDiagnosticReport().read'), null);
  }
});
test('legacy reader retries Firebase after a previous failure instead of staying on db.json', async () => {
  const s = setup(); let reads = 0;
  s.context.window.__FS = { itemsCol: {}, async getDoc() {
    reads++; if (reads === 1) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
    return { metadata: { fromCache: false, hasPendingWrites: false }, exists: () => true, data: () => ({ db: db([]) }) };
  }, async getDocs() { return { metadata: { fromCache: false }, forEach(fn) { rows(111).forEach(v => fn({ data: () => v })); } }; } };
  s.context.fetch = async () => ({ ok: true, text: async () => JSON.stringify(db(rows(106))) });
  s.context.fallback = await s.run('ghGetDb(true)'); assert.equal(s.run('authoritativeReads.has(fallback)'), false);
  s.context.live = await s.run('ghGetDb(true)'); assert.equal(s.run('authoritativeReads.has(live)'), true);
  assert.equal(reads, 2); assert.equal(s.context.live.appointments.length, 111);
});
test('legacy write boundary fails safely without transactions rather than overwriting a cached full document', async () => {
  const s = setup(); let blindWrites = 0;
  s.context.window.__FS = { async setDoc() { blindWrites++; } };
  s.run('appointments = [{id: 111, name: "pending"}]; saveAppointments(appointments)');
  await s.run('doSync()');
  assert.equal(blindWrites, 0); assert.equal(s.journal().pending.length, 1);
  assert.equal(s.run('syncDiagnosticReport().write.ok'), false);
  assert.equal(s.run('syncDiagnosticReport().write.code'), 'sdk-unavailable');
});

function backupInput(...values) {
  return { value: 'backup.json', files: values.map(value => ({ size: 100, text: async () => JSON.stringify(value) })) };
}
function mergeSetup() {
  const messages = [];
  const s = setup({ context: { currentUser: { role: 'admin' }, alert: message => messages.push(message), confirm: () => true } });
  return { ...s, messages };
}
test('multi-file merge unions IDs, archives differing versions, and never overwrites current or credentials', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'original', statement: 'local' }]);
  s.context.USERS = [{ user: 'unchanged', pass: 'synthetic-only' }];
  s.context.input = backupInput(
    { appointments: [{ id: '1', name: 'original', statement: 'colleague' }, { id: 2, name: 'new two' }], users: [{ user: 'not-imported' }] },
    [{ id: '2', name: 'new two' }, { id: 3, name: 'new three' }]
  );
  await s.run('importLocalBackup(input)');
  assert.deepEqual(s.state().appointments.map(a => a.id), [1, 2, 3]);
  assert.equal(s.state().appointments[0].statement, 'local');
  assert.equal(s.run('storedMergeConflicts().length'), 1);
  assert.equal(s.run('storedMergeConflicts()[0].incoming.statement'), 'colleague');
  assert.equal(s.run('USERS[0].user'), 'unchanged');
  const before = JSON.parse(s.storage.getItem('appointments_before_merge_v1'));
  assert.deepEqual(before.appointments, [{ id: 1, name: 'original', statement: 'local' }]);
  assert.equal(s.journal().pending.length, 2);
  const b = setup({ storage: s.storage }); b.run('restoreLocalState()');
  assert.equal(b.state().appointments.length, 3); assert.equal(b.run('storedMergeConflicts().length'), 1);
});
test('repeat imports deduplicate both rows and archived conflicts across sessions', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'local' }]);
  s.context.input = backupInput([{ id: 1, name: 'incoming' }, { id: 2, name: 'new' }]);
  await s.run('importLocalBackup(input)'); await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments.length, 2); assert.equal(s.run('storedMergeConflicts().length'), 1);
  const b = setup({ storage: s.storage }); b.run('restoreLocalState()');
  b.context.value = { appointments: [{ id: 1, name: 'incoming' }, { id: 2, name: 'new' }] };
  assert.equal(b.run('planBackupMerge(value).conflicts.length'), 0);
  assert.equal(b.run('planBackupMerge(value).additions.length'), 0);
});
test('conflict-only merge preserves current without scheduling a server write', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'local' }]);
  s.context.input = backupInput([{ id: 1, name: 'incoming' }]);
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments[0].name, 'local'); assert.equal(s.run('storedMergeConflicts().length'), 1);
  assert.equal(s.run('hasPendingChanges()'), false);
  assert.equal(s.storage.getItem('appointments_sync_v1'), null);
  assert.match(s.elements['sync-merge-conflicts-output'].textContent, /incoming/);
  assert.equal(s.elements['sync-merge-conflicts'].hidden, false);
});
test('property order and numeric-string ID differences are not treated as conflicts', () => {
  const s = setup(); s.setRows([{ id: 1, name: 'same', nested: { a: 1, b: 2 }, files: [] }]);
  s.context.backup = [{ nested: { b: 2, a: 1 }, files: [], name: 'same', id: '1' }];
  assert.equal(s.run('planBackupMerge(backup).conflicts.length'), 0);
  assert.equal(s.run('planBackupMerge(backup).skipped'), 1);
});
test('different IDs are never collapsed based only on a shared name', () => {
  const s = setup(); s.setRows([{ id: 1, name: 'same person' }]);
  s.context.backup = [{ id: 2, name: 'same person' }];
  assert.equal(s.run('planBackupMerge(backup).additions.length'), 1);
});
test('conflicting copies inside one input archive all variants while adding only one request', async () => {
  const s = mergeSetup(); s.setRows([]);
  s.context.input = backupInput([{ id: 1, name: 'first' }, { id: '1', name: 'second' }, { id: 1, name: 'third' }, { id: 1, name: 'second' }]);
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments.length, 1); assert.equal(s.state().appointments[0].name, 'first');
  assert.equal(s.run('storedMergeConflicts().length'), 2);
});
test('invalid later file and canceled preview change neither rows nor archives or premerge backup', async () => {
  for (const canceled of [true, false]) {
    const s = mergeSetup(); s.setRows([{ id: 1, name: 'local' }]);
    s.context.confirm = () => !canceled;
    s.context.input = backupInput([{ id: 1, name: 'incoming' }, { id: 2, name: 'new' }], canceled ? [] : [{ id: 3 }]);
    await s.run('importLocalBackup(input)');
    assert.equal(s.state().appointments.length, 1); assert.equal(s.run('storedMergeConflicts().length'), 0);
    assert.equal(s.storage.getItem('appointments_before_merge_v1'), null);
    assert.equal(s.storage.getItem('appointments_sync_v1'), null);
  }
});
test('storage failure before merge or during archive creation never mutates live appointments', async () => {
  for (const failure of ['appointments_before_merge_v1', 'appointments_merge_conflict_v1:']) {
    const s = mergeSetup(); s.setRows([{ id: 1, name: 'local' }]);
    const write = s.storage.setItem;
    s.storage.setItem = (key, value) => { if (key.startsWith(failure)) throw new Error('quota'); write(key, value); };
    s.context.input = backupInput([{ id: 1, name: 'incoming' }, { id: 2, name: 'new' }]);
    await s.run('importLocalBackup(input)');
    assert.equal(s.state().appointments.length, 1); assert.equal(s.state().appointments[0].name, 'local');
    assert.equal(s.storage.getItem('appointments_sync_v1'), null);
    assert.match(s.messages.at(-1), /تعذّر إكمال الدمج/);
  }
});
test('export includes archived variants, and import on another device preserves them idempotently', async () => {
  const a = mergeSetup(); a.setRows([{ id: 1, name: 'local' }]);
  a.context.input = backupInput([{ id: 1, name: 'colleague' }, { id: 2, name: 'new' }]);
  await a.run('importLocalBackup(input)');
  const source = section('        function localBackupPayload()', '        function downloadLocalBackup()');
  vm.runInContext(source, a.context);
  const payload = JSON.parse(a.run('JSON.stringify(localBackupPayload())'));
  assert.equal(payload.mergeConflicts.length, 1); assert.equal(payload.users, undefined);
  const b = mergeSetup(); b.setRows([]); b.context.input = backupInput(payload);
  await b.run('importLocalBackup(input)'); await b.run('importLocalBackup(input)');
  assert.equal(b.state().appointments.length, 2); assert.equal(b.run('storedMergeConflicts().length'), 1);
});
test('malformed imported or local archives fail closed instead of silently dropping versions', async () => {
  for (const corruptLocal of [false, true]) {
    const s = mergeSetup(); s.setRows([{ id: 1, name: 'local' }]);
    if (corruptLocal) s.storage.setItem('appointments_merge_conflict_v1:broken', '{bad');
    s.context.input = backupInput({ appointments: [{ id: 2, name: 'new' }], mergeConflicts: corruptLocal ? [] : [{ base: { id: 1, name: 'a' }, incoming: { id: 2, name: 'b' } }] });
    await s.run('importLocalBackup(input)');
    assert.equal(s.state().appointments.length, 1); assert.equal(s.storage.getItem('appointments_before_merge_v1'), null);
  }
});
test('record edits while files load are preserved as current and archived against incoming', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'before' }]);
  s.context.input = { value: '', files: [{ size: 20, async text() {
    s.setRows([{ id: 1, name: 'edited while reading' }]);
    return JSON.stringify([{ id: 1, name: 'incoming' }]);
  } }] };
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments[0].name, 'edited while reading');
  assert.equal(s.run('storedMergeConflicts()[0].base.name'), 'edited while reading');
});

test('explicit conflict resolution archives displaced record, preserves role data and queues only chosen record', () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'current edited' }, { id: 2, name: 'other' }]);
  s.context.entry = { base: { id: 1, name: 'older base' }, incoming: { id: 1, name: 'chosen incoming' } };
  s.context.expected = { id: 1, name: 'current edited' };
  s.run('resolveMergeConflict(entry, expected)');
  assert.equal(s.state().appointments[0].name, 'chosen incoming');
  assert.equal(s.state().appointments[1].name, 'other');
  assert.equal(s.run('storedMergeConflicts()[0].base.name'), 'current edited');
  assert.deepEqual(s.journal().pending.map(a => a.id), [1]);
});
test('resolution never overwrites a changed, deleted, unauthorized or canceled record', () => {
  for (const mode of ['changed', 'deleted', 'unauthorized', 'canceled', 'quota']) {
    const s = mergeSetup(); s.setRows([{ id: 1, name: 'current' }]);
    s.context.entry = { base: { id: 1, name: 'base' }, incoming: { id: 1, name: 'incoming' } };
    s.context.expected = { id: 1, name: mode === 'changed' ? 'stale' : 'current' };
    if (mode === 'deleted') s.run('dirtyDeletes.add(1)');
    if (mode === 'unauthorized') s.context.currentUser = { role: 'dept' };
    if (mode === 'canceled') s.context.confirm = () => false;
    if (mode === 'quota') s.storage.setItem = () => { throw new Error('full'); };
    s.run('resolveMergeConflict(entry, expected)');
    assert.equal(s.state().appointments[0].name, 'current');
    assert.equal(s.storage.getItem('appointments_sync_v1'), null);
  }
});

test('existing same-ID duplicates are consolidated with original full list backed up and variants archived', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'first' }, { id: '1', name: 'second' }, { id: 1, name: 'first' }, { id: 2, name: 'unique' }]);
  s.context.input = backupInput([]);
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments.length, 2);
  assert.deepEqual(s.state().appointments.map(a => a.id), [1, 2]);
  assert.equal(s.state().appointments[0].name, 'first');
  assert.equal(s.run('storedMergeConflicts().length'), 1);
  assert.equal(JSON.parse(s.storage.getItem('appointments_before_merge_v1')).appointments.length, 4);
});
test('identical existing duplicates consolidate even if there are no new records or variants', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'same' }, { id: '1', name: 'same' }]);
  s.context.input = backupInput([{ id: 1, name: 'same' }]);
  await s.run('importLocalBackup(input)');
  assert.equal(s.state().appointments.length, 1); assert.equal(s.run('storedMergeConflicts().length'), 0);
  assert.equal(JSON.parse(s.storage.getItem('appointments_before_merge_v1')).appointments.length, 2);
});

test('one-click local merge includes older backup variants without ever reading user/password storage', async () => {
  const s = mergeSetup(); s.setRows([{ id: 1, name: 'current' }]);
  s.storage.setItem('appointments_data', JSON.stringify([{ id: 1, name: 'older' }, { id: 2, name: 'missing two' }]));
  s.storage.setItem('appointments_backup', JSON.stringify({ appointments: [{ id: 1, name: 'other old' }, { id: 3, name: 'missing three' }] }));
  s.storage.setItem('app_users', JSON.stringify([{ user: 'not imported', pass: 'synthetic-only' }]));
  await s.run('mergeLocalDeviceCopies()');
  assert.deepEqual(s.state().appointments.map(row => row.id), [1, 2, 3]);
  assert.equal(s.state().appointments[0].name, 'current');
  assert.equal(s.run('storedMergeConflicts().length'), 2);
  assert.deepEqual(s.context.USERS, []);
});
