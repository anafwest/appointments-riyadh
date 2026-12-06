// Checks the workflow credential gate locally. Never calls Firebase/GitHub or uses real secrets.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
const start = workflow.indexOf('        run: |');
const stop = workflow.indexOf('\n      - name:', start);
const script = workflow.slice(start + '        run: |\n'.length, stop).split('\n').map(line => line.replace(/^          /, '')).join('\n');
function gate(values = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'appointments-deploy-test-'));
  try {
    const output = path.join(folder, 'output');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...values } });
    return { ...result, mode: fs.existsSync(output) ? fs.readFileSync(output, 'utf8').trim() : '' };
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}
test('missing Firebase deployment credentials fail instead of producing a green skipped deployment', () => {
  const result = gate();
  assert.equal(result.status, 1); assert.equal(result.mode, '');
  assert.match(result.stdout, /::error::/); assert.match(result.stdout, /anafwest-appointments.web.app/);
  assert.doesNotMatch(workflow, /mode=none|::warning::/);
});
test('service account deployment selects sa without disclosing secret contents', () => {
  const result = gate({ SA_JSON: 'synthetic-service-account-fixture' });
  assert.equal(result.status, 0); assert.equal(result.mode, 'mode=sa');
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-service-account-fixture/);
});
test('existing CI-token path remains supported without disclosing its token', () => {
  const result = gate({ CI_TOKEN: 'synthetic-token-fixture' });
  assert.equal(result.status, 0); assert.equal(result.mode, 'mode=token');
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-token-fixture/);
});
test('service account takes precedence when both existing methods are configured', () => {
  assert.equal(gate({ SA_JSON: 'fixture-sa', CI_TOKEN: 'fixture-token' }).mode, 'mode=sa');
  assert.match(workflow, /firebase deploy --only hosting/);
  assert.doesNotMatch(workflow, /--only firestore|--only functions/);
});

test('public Firestore rules deployment is manual only and requires explicit confirmation and credentials', () => {
  const ruleWorkflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/firestore-rules.yml'), 'utf8');
  assert.match(ruleWorkflow, /workflow_dispatch:/);
  assert.doesNotMatch(ruleWorkflow, /\n  push:|\n  pull_request:/);
  assert.match(ruleWorkflow, /default: false/);
  const start = ruleWorkflow.indexOf('        run: |');
  const stop = ruleWorkflow.indexOf('\n      - ', start);
  const script = ruleWorkflow.slice(start + '        run: |\n'.length, stop).split('\n').map(line => line.replace(/^          /, '')).join('\n');
  for (const [approved, sa, token, status] of [['false', 'fixture', '', 1], ['true', '', '', 1], ['true', 'fixture', '', 0], ['true', '', 'fixture', 0]]) {
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, APPROVED: approved, SA_JSON: sa, CI_TOKEN: token } });
    assert.equal(result.status, status); assert.doesNotMatch(result.stdout + result.stderr, /fixture/);
  }
  assert.match(ruleWorkflow, /--only firestore:rules --project anafwest-appointments/);
  assert.match(ruleWorkflow, /umask 077/);
  assert.match(ruleWorkflow, /if: always\(\)/);
});
