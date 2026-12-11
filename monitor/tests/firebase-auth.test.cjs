const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const login = html.slice(html.indexOf('        function doLogin()'), html.indexOf('        function applyUser()'));
const users = [
  { user: 'fixture-office', pass: 'test-password', name: 'Office fixture', role: 'admin' },
  { user: 'fixture-director', pass: 'test-password', name: 'Director fixture', role: 'director' },
  { user: 'fixture-dept', pass: 'test-password', name: 'Department fixture', role: 'dept', dept: 'Department A' }
];
function setup() {
  const elements = Object.fromEntries(['login-user', 'login-pass', 'login-error', 'login-overlay'].map(id => [id, { value: '', textContent: '', style: {} }]));
  const sessions = new Map();
  const ctx = {
    USERS: structuredClone(users), currentUser: null, currentTab: 'done', syncing: false,
    document: { getElementById: id => elements[id] },
    sessionStorage: { setItem: (k, v) => sessions.set(k, v), getItem: k => sessions.get(k), removeItem: k => sessions.delete(k) },
    applyUser() { ctx.applied++; }, render() { ctx.rendered++; },
    hasPendingChanges: () => false, persistSyncState: () => true,
    alert() { ctx.warned = true; }, location: { reload() { ctx.reloaded = true; } }, applied: 0, rendered: 0
  };
  vm.createContext(ctx); vm.runInContext(login, ctx);
  return { ctx, elements, sessions };
}
test('old usernames/passwords log in without Firebase Auth, email or external hosting', () => {
  for (const user of users) {
    const { ctx, elements } = setup();
    elements['login-user'].value = ' ' + user.user + ' '; elements['login-pass'].value = ' ' + user.pass + ' ';
    ctx.doLogin();
    assert.equal(ctx.currentUser.user, user.user); assert.equal(ctx.currentUser.role, user.role);
    assert.equal(ctx.currentUser.dept, user.dept); assert.equal(ctx.currentTab, 'active');
    assert.equal(elements['login-overlay'].style.display, 'none'); assert.equal(ctx.applied, 1); assert.equal(ctx.rendered, 1);
  }
});
test('incorrect or differently cased credentials do not enter UI', () => {
  for (const [username, password] of [['fixture-office', 'wrong'], ['FIXTURE-OFFICE', 'test-password'], ['', '']]) {
    const { ctx, elements, sessions } = setup();
    elements['login-user'].value = username; elements['login-pass'].value = password; ctx.doLogin();
    assert.equal(ctx.currentUser, null); assert.equal(ctx.applied, 0); assert.equal(sessions.size, 0);
    assert.match(elements['login-error'].textContent, /غير صحيحة/);
  }
});
test('no credentials or roles are rewritten; session contains username only', () => {
  const { ctx, elements, sessions } = setup();
  elements['login-user'].value = users[0].user; elements['login-pass'].value = users[0].pass;
  ctx.doLogin(); assert.deepEqual(JSON.parse(JSON.stringify(ctx.USERS)), users);
  assert.deepEqual(JSON.parse(sessions.get('appointments_user')), { user: users[0].user });
  assert.doesNotMatch(sessions.get('appointments_user'), /test-password|admin/);
});
test('logout blocks during save and preserves pending data if storage fails', () => {
  const { ctx } = setup(); ctx.syncing = true; ctx.doLogout(); assert.equal(ctx.reloaded, undefined);
  ctx.syncing = false; ctx.hasPendingChanges = () => true; ctx.persistSyncState = () => false;
  ctx.doLogout(); assert.equal(ctx.reloaded, undefined); assert.equal(ctx.warned, true);
  ctx.persistSyncState = () => true; ctx.doLogout(); assert.equal(ctx.reloaded, true);
});
test('session restore resolves existing users, not roles supplied by sessionStorage', () => {
  const start = html.indexOf('        async function loadFromDb(db)');
  const end = html.indexOf('        function ', start);
  const source = html.slice(start, end);
  const { ctx, elements, sessions } = setup();
  Object.assign(ctx, { applyRemote() {}, authoritativeReads: new WeakSet(), console });
  vm.runInContext(source, ctx);
  sessions.set('appointments_user', JSON.stringify({ user: users[2].user, role: 'admin', pass: 'forged' }));
  return ctx.loadFromDb({}).then(() => {
    assert.equal(ctx.currentUser.role, 'dept'); assert.equal(ctx.currentUser.dept, 'Department A');
    assert.equal(elements['login-overlay'].style.display, 'none');
  });
});
test('no recovery UID, external worker dependency or Firebase-auth bootstrap gate remains', () => {
  assert.doesNotMatch(html, /__AUTH|firebase-auth\.js|auth-config\.json|workers\.dev|legacyLogin|initializeFirebaseLogin|z5zQ6Fs4bBQMyhktGXqQdFqVJMz1/);
  assert.match(html, /window\.__FS = \{ dbFirestore, docRef, itemsCol, doc, getDoc, getDocFromServer, setDoc, onSnapshot, runTransaction, getDocs, getDocsFromServer \}/);
  assert.match(html, /bootstrap\(\);/);
  const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json')));
  assert.equal(config.functions, undefined); assert.equal(config.firestore.rules, 'firestore.rules');
  assert.equal(fs.existsSync(path.join(root, 'auth-config.json')), false);
});
test('rollback preserves both HTML copies and director/sync features', () => {
  assert.equal(html, fs.readFileSync(path.join(root, 'المواعيد - أمانة الرياض.html'), 'utf8'));
  for (const feature of ['runTransaction', 'persistSyncState', 'recordServerSnapshot', 'downloadLocalBackup', 'retrySyncNow', 'فحص اتصال الخادم', 'sync-local-toggle', 'opinion-overlay']) assert.ok(html.includes(feature), feature);
});
