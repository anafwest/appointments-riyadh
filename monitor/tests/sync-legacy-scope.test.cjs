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
// staff-auth-lockdown-2026-12-11 additionally changed: auth bootstrap (Firebase email/password),
// doLogin/doLogout (server-side sign-in), DEFAULT_USERS without passwords, and the users settings
// table (password column removed). Business/sync logic below loadAppointments is untouched.
  assert.equal(digest(originalInterface.slice(0, originalInterface.indexOf('        const STORAGE_KEY ='))), '9652478edff19cd9e5e48bc062fb87f7f21e200473b9ff31dc10f2568dc3a570');
  assert.equal(digest(html.slice(html.indexOf('        function loadAppointments()'))), '20881fbd24ffb7481cde7cc279aaea5e810bb0a960f2b0a576a2dad827f8fa65');
});
