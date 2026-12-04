const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const uid = 'z5zQ6Fs4bBQMyhktGXqQdFqVJMz1';
const login = html.slice(html.indexOf('        let firebaseLoginObserved'), html.indexOf('        function applyUser()'));
function setup() {
  const ids = ['login-overlay', 'login-error', 'login-user', 'login-pass', 'user-box', 'stats-grid'];
  const elements = Object.fromEntries(ids.map(id => [id, { value: '', style: {}, innerHTML: '', textContent: '' }]));
  const removed = []; const ctx = {
    document: { getElementById: id => elements[id] }, window: {},
    sessionStorage: { removeItem: key => removed.push(key) },
    tableBody: { innerHTML: 'cached rows' }, currentUser: null,
    firestoreUnsubscribe: null, serverSnapshotFresh: true, currentTab: 'done',
    hasPendingChanges: () => false, persistSyncState: () => true, syncing: false,
    bootstrap() { ctx.boots++; }, applyUser() { ctx.applied++; }, render() {}, startFirestoreListener() {}, retrySyncNow() {},
    alert() {}, location: { reload() { ctx.reloaded = true; } }, boots: 0, applied: 0
  };
  vm.createContext(ctx); vm.runInContext(login, ctx);
  let observer;
  ctx.window.__AUTH = { allowedUid: uid, auth: { currentUser: null }, observe(cb) { observer = cb; }, async login(email, password) { ctx.sent = { email, password }; }, async logout() { ctx.signedOut = true; } };
  ctx.initializeFirebaseLogin();
  return { ctx, elements, removed, notify: user => { ctx.window.__AUTH.auth.currentUser = user; observer(user); } };
}
test('no auth or unapproved UID cannot bootstrap or display cached records', () => {
  const s = setup(); s.notify(null); assert.equal(s.ctx.boots, 0); assert.equal(s.ctx.tableBody.innerHTML, '');
  s.notify({ uid: 'another-account' }); assert.equal(s.ctx.boots, 0); assert.equal(s.ctx.currentUser, null);
});
test('approved Firebase session bootstraps once; local credentials do not assign roles', () => {
  const s = setup(); s.notify({ uid }); s.notify({ uid });
  assert.equal(s.ctx.boots, 1); assert.equal(s.ctx.currentUser.role, 'admin'); assert.equal(s.ctx.currentUser.firebaseUid, uid);
  assert.deepEqual(s.removed, ['appointments_user', 'appointments_user']);
});
test('password is sent only to auth API, preserved exactly, then removed from the field', async () => {
  const s = setup(); s.elements['login-user'].value = ' user@example.test '; s.elements['login-pass'].value = ' password with spaces ';
  await s.ctx.doLogin(); assert.deepEqual(s.ctx.sent, { email: 'user@example.test', password: ' password with spaces ' });
  assert.equal(s.elements['login-pass'].value, ''); assert.equal(s.ctx.currentUser, null);
});
test('failed authentication does not fall back to legacy USERS lookup', async () => {
  const s = setup(); s.elements['login-user'].value = 'M2'; s.elements['login-pass'].value = '123';
  s.ctx.window.__AUTH.login = async () => { throw { code: 'auth/invalid-credential' }; };
  await s.ctx.doLogin(); assert.equal(s.ctx.currentUser, null); assert.equal(s.ctx.boots, 0); assert.match(s.elements['login-error'].textContent, /Firebase/);
});
test('session expiry unsubscribes listener and hides cached UI without erasing local backups', () => {
  const s = setup(); let stopped = false; s.notify({ uid }); s.ctx.firestoreUnsubscribe = () => { stopped = true; };
  s.notify(null); assert.equal(stopped, true); assert.equal(s.ctx.currentUser, null); assert.equal(s.elements['login-overlay'].style.display, 'flex');
});
test('sign-out preserves pending local data and aborts if storage is unsafe', async () => {
  const s = setup(); s.ctx.hasPendingChanges = () => true; s.ctx.persistSyncState = () => false;
  await s.ctx.doLogout(); assert.equal(s.ctx.signedOut, undefined);
  s.ctx.persistSyncState = () => true; await s.ctx.doLogout(); assert.equal(s.ctx.signedOut, true); assert.equal(s.ctx.reloaded, true);
});
test('Firestore rules narrowly scope the recovery account, reject other documents and document deletion', () => {
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.ok(rules.includes(`request.auth.uid == '${uid}'`));
  assert.match(rules, /match \/appointments\/main/); assert.match(rules, /allow delete: if false/);
  assert.match(rules, /allow read, write: if false/); assert.doesNotMatch(rules, /timestamp\.date|if true/);
});
test('production SDK gates reads, listener and transactions; bootstrap waits for Firebase login', () => {
  for (const pattern of [/getDocFromServer\(ref\) \{ requireAccess\(\)/, /runTransaction\(db, callback\) \{ requireAccess\(\)/, /onSnapshot\(\.\.\.args\) \{ requireAccess\(\)/]) assert.match(html, pattern);
  assert.doesNotMatch(login, /USERS\.find|JSON\.stringify\(.*pass/);
  assert.match(html, /initializeFirebaseLogin\(\);\s*<\/script>/);
});
