// Since the 2026-12-11 staff lockdown, sign-in is Firebase Auth (email/password):
// the page never stores or compares passwords, usernames M1-M5 stay on screen, and
// Firestore access is exposed only after a staff session exists.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
test('no passwords are stored, compared, or editable in the page', () => {
    assert.doesNotMatch(html, /x\.pass === p/);
    assert.doesNotMatch(html, /pass: '123'/);
    assert.doesNotMatch(html, /data-f="pass"/);
    assert.doesNotMatch(html, /<th>كلمة المرور<\/th>/);
    const defaults = html.slice(html.indexOf('const DEFAULT_USERS'), html.indexOf('];', html.indexOf('const DEFAULT_USERS')));
    assert.doesNotMatch(defaults, /pass/);
});
test('login goes through Firebase Auth with username-to-email mapping', () => {
    assert.match(html, /firebase-auth\.js/);
    assert.match(html, /signInWithEmailAndPassword/);
    assert.match(html, /staffEmailFromUser\(u\)/);
    assert.match(html, /@anafwest-appointments\.local/);
    assert.match(html, /signOut/);
});
test('Firestore access is exposed only after a staff session exists', () => {
    assert.match(html, /onAuthStateChanged\(auth, function \(user\)/);
    assert.ok(html.indexOf('onAuthStateChanged(auth') > -1);
    assert.ok(html.indexOf('onAuthStateChanged(auth') < html.indexOf('window.__FS = {'), '__FS gated on auth');
    assert.match(html, /completeLogin\(staffUserFromEmail\(user\.email\)\)/);
});
test('no sessionStorage role trust or forged-session restore remains', () => {
    assert.doesNotMatch(html, /sessionStorage\.getItem\('appointments_user'\)/);
    // Old recovery-era artifacts stay gone (window.__AUTH is the new, intentional API).
    assert.doesNotMatch(html, /auth-config\.json|workers\.dev|legacyLogin|initializeFirebaseLogin|z5zQ6Fs4bBQMyhktGXqQdFqVJMz1/);
});
test('username/email mapping and role resolution behave', () => {
    const start = html.indexOf('        function staffEmailFromUser');
    const end = html.indexOf('        async function doLogin');
    const src = html.slice(start, end);
    function makeCtx() {
        const elements = { 'login-error': { textContent: '' }, 'login-overlay': { style: {} } };
        const sessions = new Map();
        const ctx = {
            USERS: [
                { user: 'M1', name: 'المدير العام', role: 'director' },
                { user: 'M3', name: 'إدارة الرخص التجارية والإستثمارية', role: 'dept', dept: 'إدارة الرخص التجارية والإستثمارية' }
            ],
            currentUser: null, currentTab: 'done', applied: 0, rendered: 0,
            document: { getElementById: id => elements[id] },
            sessionStorage: { setItem: (k, v) => sessions.set(k, v), getItem: k => sessions.get(k), removeItem: k => sessions.delete(k) },
            applyUser() { ctx.applied++; }, render() { ctx.rendered++; },
            elements, sessions
        };
        ctx.window = ctx;
        ctx.__AUTH = { auth: {}, signedOut: 0, signOut() { this.signedOut++; return Promise.resolve(); } };
        vm.createContext(ctx); vm.runInContext(src, ctx);
        return ctx;
    }
    const c1 = makeCtx();
    assert.equal(c1.staffEmailFromUser(' M3 '), 'm3@anafwest-appointments.local');
    assert.equal(c1.staffUserFromEmail('m1@anafwest-appointments.local'), 'M1');
    c1.completeLogin('M3');
    assert.equal(c1.currentUser.role, 'dept');
    assert.equal(c1.elements['login-overlay'].style.display, 'none');
    assert.equal(c1.applied, 1); assert.equal(c1.rendered, 1);
    assert.deepEqual(JSON.parse(c1.sessions.get('appointments_user')), { user: 'M3' });
    const c2 = makeCtx();
    c2.completeLogin('M9');
    assert.equal(c2.currentUser, null);
    assert.equal(c2.__AUTH.signedOut, 1);
    assert.match(c2.elements['login-error'].textContent, /غير مسجل/);
});
