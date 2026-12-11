// Structural policy regression checks, not Firebase Rules Emulator evaluation.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const code = rules.replace(/\/\/[^\n]*/g, '');
test('owner-approved public access is scoped to appointments/main and has no date or auth dependency', () => {
  assert.match(code, /match \/appointments\/main\s*\{/);
  assert.match(code, /allow get: if true;/);
  assert.doesNotMatch(code, /timestamp\.date|request\.time|request\.auth/);
  assert.match(code, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
});
test('policy denies document deletion/listing and checks the current writer envelope', () => {
  assert.match(code, /allow list, delete: if false;/);
  assert.match(code, /allow create, update: if request\.resource\.data\.db is map/);
  assert.match(code, /request\.resource\.data\.db\.appointments is list/);
  assert.match(code, /request\.resource\.data\.db\.rev is int/);
  assert.doesNotMatch(code, /allow (?:read|write|read, write): if true/);
});
test('per-appointment documents keep the same owner-approved public posture with basic shape checks', () => {
  assert.match(code, /match \/appointments_items\/\{itemId\}\s*\{/);
  assert.match(code, /allow get, list: if true;/);
  assert.match(code, /request\.resource\.data\.date is string/);
  assert.match(code, /allow delete: if true;/);
});

test('rules are wired for explicit deployment but never exposed by Hosting or automatically deployed by its workflow', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
  assert.equal(config.firestore.rules, 'firestore.rules');
  assert.ok(config.hosting.ignore.includes('firestore.rules'));
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8');
  assert.doesNotMatch(workflow, /--only firestore/);
});
