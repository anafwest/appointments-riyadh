// Structural policy regression checks, not Firebase Rules Emulator evaluation.
// The 2026-12-11 staff lockdown: appointments/main and appointments_items are
// staff-gated via Firebase Auth email allowlist; nothing is public any more.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const code = rules.replace(/\/\/[^\n]*/g, '');
test('staff gate binds to five admin-provisioned UIDs, never emails, no public if-true', () => {
    assert.match(code, /function isStaff\(\)/);
    assert.match(code, /request\.auth\.uid in \[/);
    for (const m of ['M1', 'M2', 'M3', 'M4', 'M5']) assert.ok(code.includes(`'STAFF_UID_${m}'`), m);
    const gate = code.slice(code.indexOf('function isStaff'), code.indexOf('match /appointments/main'));
    assert.doesNotMatch(gate, /email/);
    assert.doesNotMatch(code, /if true/);
});
test('appointments/main is staff-only and keeps the writer envelope and no-delete posture', () => {
    const mainBlock = code.slice(code.indexOf('match /appointments/main'), code.indexOf('match /appointments_items'));
    assert.match(mainBlock, /allow get: if isStaff\(\);/);
    assert.match(mainBlock, /allow create, update: if isStaff\(\)/);
    assert.match(mainBlock, /request\.resource\.data\.db is map/);
    assert.match(mainBlock, /request\.resource\.data\.db\.appointments is list/);
    assert.match(mainBlock, /request\.resource\.data\.db\.rev is int/);
    assert.match(mainBlock, /allow list, delete: if false;/);
});
test('per-appointment documents are staff-only with shape checks', () => {
    const itemsBlock = code.slice(code.indexOf('match /appointments_items'), code.indexOf('match /{document=**}'));
    assert.match(itemsBlock, /allow get, list: if isStaff\(\);/);
    assert.match(itemsBlock, /allow create, update: if isStaff\(\)/);
    assert.match(itemsBlock, /request\.resource\.data\.date is string/);
    assert.match(itemsBlock, /allow delete: if isStaff\(\);/);
});
test('catch-all denies everything else, including backups and any staff-list document', () => {
    assert.match(code, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
});
test('rules are wired for explicit deployment but never exposed by Hosting or automatically deployed by its workflow', () => {
    const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    assert.equal(config.firestore.rules, 'firestore.rules');
    assert.ok(config.hosting.ignore.includes('firestore.rules'));
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8');
    assert.doesNotMatch(workflow, /--only firestore/);
});
