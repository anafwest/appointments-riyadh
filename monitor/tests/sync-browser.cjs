// Real page/form, two isolated browser contexts, one shared transactional fake server.
// No production Firebase requests. Requires playwright-core and Chromium; see README.md.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
html = html.replace(/<script type="module">[\s\S]*?<\/script>/, '').replace(/<script\b[^>]*\bsrc=[^>]*>[\s\S]*?<\/script>/g, '');
const copy = value => JSON.parse(JSON.stringify(value));
const rows = count => Array.from({ length: count }, (_, i) => ({ id: i + 1, name: 'recovery test ' + (i + 1), number: 'REC-' + (i + 1) }));
const seed = count => ({ appointments: rows(count), rev: 9, users: [], departments: [], meta: {} });
(async () => {
  const binary = process.env.CHROMIUM_EXECUTABLE ? null : require('@sparticuz/chromium').default;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || await binary.executablePath(), args: binary ? binary.args : ['--no-sandbox'], headless: true });
  let database = seed(0);
  const subscribers = new Set();
  const errors = [];
  const total = page => page.locator('#stats-grid .stat-number').first().innerText();
  const pending = page => page.evaluate(() => JSON.parse(localStorage.getItem('appointments_sync_v1')).pending.length);
  async function install(context) {
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === 'https://appointments.test' && url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.origin === 'https://appointments.test' && url.pathname === '/db.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(seed(0)) });
      return route.abort();
    });
    await context.exposeBinding('__mockRead', () => copy(database));
    await context.exposeBinding('__mockSubscribe', ({ page }) => { subscribers.add(page); });
    await context.exposeBinding('__mockCommit', (_source, revision, next) => {
      if (revision !== database.rev) return false;
      database = copy(next);
      const snapshot = copy(database);
      setImmediate(() => Promise.all([...subscribers].filter(page => !page.isClosed()).map(page => page.evaluate(db => {
        if (!navigator.onLine || !window.fakeFirebase.notify) return;
        window.fakeFirebase.notify({ metadata: { fromCache: false, hasPendingWrites: false }, exists: () => true, data: () => ({ db }) });
      }, snapshot).catch(() => {}))));
      return true;
    });
    await context.addInitScript(() => {
      window.fakeFirebase = { reject: true, commits: 0, legacyReads: 0 };
      window.__FS = {
        docRef: {}, dbFirestore: {},
        async getDoc() { window.fakeFirebase.legacyReads++; return this.getDocFromServer(); },
        async getDocFromServer() {
          if (!navigator.onLine) throw Object.assign(new Error('offline'), { code: 'unavailable' });
          const db = await window.__mockRead();
          return { metadata: { fromCache: false, hasPendingWrites: false }, exists: () => true, data: () => ({ db }) };
        },
        onSnapshot(ref, options, next) { window.fakeFirebase.notify = next; window.__mockSubscribe(); return () => {}; },
        async runTransaction(ref, work) {
          for (let attempt = 0; attempt < 5; attempt++) {
            if (window.fakeFirebase.reject) throw Object.assign(new Error('permission denied'), { code: 'permission-denied' });
            const db = await window.__mockRead(); let next;
            const value = await work({ async get() { return { exists: () => true, data: () => ({ db }) }; }, set(ref, payload) { next = payload.db; } });
            if (await window.__mockCommit(db.rev, next)) { window.fakeFirebase.commits++; return value; }
          }
          throw Object.assign(new Error('conflict'), { code: 'aborted' });
        }
      };
    });
  }
  async function open(context) {
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
    await page.goto('https://appointments.test/');
    await page.locator('#login-user').fill('M2'); await page.locator('#login-pass').fill('123');
    await page.locator('#login-fields button').click(); await page.locator('#login-overlay').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => window.fakeFirebase.legacyReads > 0);
    return page;
  }
  async function importRow(page, id, name) {
    await page.locator('#sync-backup-input').setInputFiles({ name: 'test-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ appointments: [{ id, name }] })) });
    await page.waitForFunction(value => JSON.parse(localStorage.getItem('appointments_sync_v1')).pending.some(a => a.id === value), id);
  }
  try {
    const a = await browser.newContext(); await install(a); const page = await open(a);
    await page.locator('#search').fill('بحث يخفي الموعد');
    for (const [id, value] of Object.entries({ name: 'موعد اختبار عدم الاختفاء', number: 'TEST-1', idNumber: '1234567890', subject: 'اختبار الحفظ', requestText: 'بيانات تجريبية فقط', phone: '0500000000', date: '2026-12-03', time: '10:00' })) await page.locator('#' + id).fill(value);
    await page.locator('#department').selectOption({ index: 1 }); await page.locator('#submit-btn').click();
    await page.waitForFunction(() => document.getElementById('sync-message').textContent.includes('permission-denied'));
    assert.equal(await page.locator('#search').inputValue(), ''); assert.equal(await total(page), '0');
    assert.equal(await page.locator('.appt-name', { hasText: 'موعد اختبار عدم الاختفاء' }).count(), 1);
    assert.match(await page.locator('#table-body').innerText(), /محلي — لم يصل للخادم/);
    await page.reload(); await page.locator('#login-overlay').waitFor({ state: 'hidden' }); assert.equal(await pending(page), 1);
    await page.evaluate(() => { window.fakeFirebase.reject = false; retrySyncNow(); });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('appointments_sync_v1')).pending.length === 0);
    assert.equal(await total(page), '1'); assert.equal(await pending(page), 0);
    database = seed(106);
    await page.evaluate(() => {
      const rows = count => Array.from({ length: count }, (_, i) => ({ id: i + 1, name: 'recovery test ' + (i + 1), number: 'REC-' + (i + 1) }));
      localStorage.clear();
      localStorage.setItem('appointments_sync_v1', JSON.stringify({ version: 1, cache: rows(107), pending: [], deletes: [], settings: {}, savedAt: 1 }));
      localStorage.setItem('appointments_backup', JSON.stringify({ appointments: rows(110) }));
      localStorage.setItem('appointments_data', JSON.stringify([rows(111)[110]]));
    });
    await page.reload(); await page.locator('#login-overlay').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('sync-message').textContent.includes('permission-denied'));
    assert.equal(await total(page), '106'); assert.equal(await pending(page), 5);
    await page.locator('#sync-local-toggle').click(); assert.equal(await page.locator('#table-body .appt-card').count(), 5);
    await page.locator('#sync-local-toggle').click();
    await page.evaluate(() => { window.fakeFirebase.reject = false; window.dispatchEvent(new Event('online')); });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('appointments_sync_v1')).pending.length === 0); assert.equal(await total(page), '111');
    await page.reload(); await page.locator('#login-overlay').waitFor({ state: 'hidden' }); assert.equal(await total(page), '111');
    const b = await browser.newContext(); await install(b); const other = await open(b); assert.equal(await total(other), '111');
    await importRow(page, 112, 'local A'); await importRow(other, 113, 'local B');
    assert.equal(await total(page), '111'); assert.equal(await total(other), '111');
    assert.equal(await other.locator('.appt-name', { hasText: 'local A' }).count(), 0);
    assert.equal(await page.locator('.appt-name', { hasText: 'local B' }).count(), 0);
    // A successful read-only check must not upload either client's pending row.
    await page.getByRole('button', { name: 'فحص اتصال الخادم', exact: true }).click();
    await page.locator('#sync-diagnostic-output').waitFor({ state: 'visible' });
    const diagnostic = JSON.parse(await page.locator('#sync-diagnostic-output').innerText());
    assert.equal(diagnostic.read.ok, true); assert.equal(diagnostic.snapshot.scopedCount, 111); assert.equal(database.appointments.length, 111);
    assert.equal(await pending(page), 1); assert.equal(await pending(other), 1);
    assert.doesNotMatch(JSON.stringify(diagnostic), /local A|local B|1234567890/);
    // Simultaneous writes use revision retry and preserve both new records.
    await Promise.all([page, other].map(client => client.evaluate(() => { window.fakeFirebase.reject = false; retrySyncNow(); })));
    await Promise.all([page, other].map(client => client.waitForFunction(() => document.querySelector('#stats-grid .stat-number').textContent === '113')));
    assert.equal(database.appointments.length, 113); assert.equal(await pending(page), 0); assert.equal(await pending(other), 0);
    await b.setOffline(true);
    await other.waitForFunction(() => document.querySelector('#stats-grid .stat-label').textContent.includes('غير محدث'));
    assert.equal(await total(other), '113');
    await b.setOffline(false); await other.evaluate(() => retrySyncNow());
    await other.waitForFunction(() => document.querySelector('#stats-grid .stat-label').textContent === 'إجمالي الطلبات على الخادم');
    // Actual multi-file input and downloaded backups: a colleague's differing version is not overwritten.
    await page.evaluate(() => { window.fakeFirebase.reject = true; });
    const baseRow = copy(database.appointments.find(row => row.id === 1));
    const incoming = { ...baseRow, statement: '<img src=x onerror="window.mergeXss=true"> colleague fixture' };
    const files = [
      { name: 'colleague.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ appointments: [incoming] })) },
      { name: 'work.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ appointments: [{ id: 114, name: 'merge addition' }, { id: '114', name: 'merge addition' }] })) }
    ];
    await page.locator('#sync-backup-input').setInputFiles(files);
    await page.waitForFunction(() => storedMergeConflicts().length === 1 && appointments.some(row => row.id === 114));
    assert.equal(await page.evaluate(() => appointments.find(row => row.id === 1).statement || ''), baseRow.statement || '');
    assert.equal(await page.evaluate(() => appointments.filter(row => row.id === 114).length), 1);
    assert.equal(await total(page), '113'); assert.equal(database.appointments.length, 113);
    assert.equal(await page.locator('#sync-merge-conflicts-output img').count(), 0);
    assert.equal(await page.evaluate(() => window.mergeXss), undefined);
    const beforeEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تنزيل نسخة ما قبل الدمج', exact: true }).click();
    const beforeDownload = await beforeEvent;
    const beforeData = JSON.parse(fs.readFileSync(await beforeDownload.path(), 'utf8'));
    assert.equal(beforeData.appointments.length, 113);
    // Reimporting the same files duplicates neither live rows nor the conflict archive.
    await page.locator('#sync-backup-input').setInputFiles(files);
    assert.equal(await page.evaluate(() => appointments.filter(row => row.id === 114).length), 1);
    assert.equal(await page.evaluate(() => storedMergeConflicts().length), 1);
    await page.locator('#sync-merge-conflict-actions button').first().click();
    await page.waitForFunction(() => appointments.find(row => row.id === 1).statement?.includes('colleague fixture'));
    assert.equal(await page.evaluate(() => storedMergeConflicts()[0].base.statement || ''), baseRow.statement || '');
    const exportEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تنزيل نسخة احتياطية', exact: true }).click();
    const exported = JSON.parse(fs.readFileSync(await (await exportEvent).path(), 'utf8'));
    assert.equal(exported.appointments.length, 114); assert.equal(exported.mergeConflicts.length, 1);
    await page.reload(); await page.locator('#login-overlay').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'مراجعة اختلافات الدمج', exact: true }).click();
    assert.equal(await page.evaluate(() => storedMergeConflicts().length), 1);
    assert.equal(await page.evaluate(() => appointments.find(row => row.id === 1).statement.includes('colleague fixture')), true);
    assert.equal(await page.evaluate(() => window.mergeXss), undefined);
    console.log('PASS: multi-file merge, deduplication, conflict review/adoption, premerge/download export and archive persistence across reload.');
    assert.deepEqual(errors, []);
    console.log('PASS: real form save/failure/reload/retry, 107/110 local recovery, shared server total stays 106 until ACK → 111.');
    console.log('PASS: two isolated devices share total 111 despite separate pending records, read diagnostic does not write, concurrent commits converge to 113 on both via realtime updates.');
    console.log('PASS: offline snapshot labelled stale; reconnection refreshes it. No page errors.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
