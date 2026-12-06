// Frozen non-sync regions from 75342647: UI, credentials, roles and business features.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
// Only the merge review controls are newly allowed outside the synchronization script.
const originalInterface = html.replace(/        <!-- merge-review:start -->[\s\S]*?        <!-- merge-review:end -->\r\n/, '').replace('id="sync-backup-input" type="file" multiple accept=', 'id="sync-backup-input" type="file" accept=');
const digest = text => createHash('sha256').update(text).digest('hex');
// The downstream baseline now includes the approved newest-first display ordering.
test('interface and downstream business/login code match the current approved baseline', () => {
  assert.equal(digest(originalInterface.slice(0, originalInterface.indexOf('        const STORAGE_KEY ='))), '61461f8b9a3ee67581a096b0c1a3c4ed98fe73af24131477abaac7a26d6d34b8');
  assert.equal(digest(html.slice(html.indexOf('        function loadAppointments()'))), '9b9d563a8b7d75ba13c40a80b9342ce7de2bc7176c7e5cd320e7a8d3bc5dd663');
});
