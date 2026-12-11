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
test('sync-only change leaves the entire interface and all downstream business/login code unchanged', () => {
  // items-v2-2026-12-11 intentionally changed two frozen-region lines: the Firebase SDK import/export
// list (per-appointment documents) and the sync-status readonly styling (red stale-data banner).
  assert.equal(digest(originalInterface.slice(0, originalInterface.indexOf('        const STORAGE_KEY ='))), '30c021fd8d3f128b54b2a40c25d5b615e46c0c14322d49188ec2be5533886feb');
  assert.equal(digest(html.slice(html.indexOf('        function loadAppointments()'))), '1cedac2286272fe877ca3b6d461b9dcddcabb355e94ca7c1d672b52c46422e66');
});
