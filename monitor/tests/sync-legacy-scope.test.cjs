// Frozen non-sync regions from 75342647: UI, credentials, roles and business features.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
test('sync-only change leaves the entire interface and all downstream business/login code unchanged', () => {
  assert.equal(digest(html.slice(0, html.indexOf('        const STORAGE_KEY ='))), '61461f8b9a3ee67581a096b0c1a3c4ed98fe73af24131477abaac7a26d6d34b8');
  assert.equal(digest(html.slice(html.indexOf('        function loadAppointments()'))), '1cedac2286272fe877ca3b6d461b9dcddcabb355e94ca7c1d672b52c46422e66');
});
