// Run: node --test monitor/tests/director-opinion.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
function section(start, end) { return html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start))); }
function setup(overrides = {}) {
  const elements = {
    'op-text': { value: '  الرأي والتوجيه  ', focus() { this.focused = true; } },
    'opinion-overlay': { style: { display: 'flex' } },
    'op-unsign': { hidden: true }
  };
  const ctx = {
    appointments: [{ id: 1, signed: false, statementSent: true }],
    currentUser: { role: 'director', name: 'مدير' }, META: { directorSignature: 'signature' },
    document: { getElementById: id => elements[id] },
    writes: 0, renders: 0, notifications: [], alerts: [], signatureOpened: false,
    saveAppointments() { ctx.writes++; }, render() { ctx.renders++; },
    waNotify(type) { ctx.notifications.push(type); },
    alert(message) { ctx.alerts.push(message); }, confirm() { return true; },
    openSignature() { ctx.signatureOpened = true; },
    ...overrides
  };
  vm.createContext(ctx);
  vm.runInContext(section('        let opEditingId = null;', '        let threadEditingId = null;') +
    section('        function saveOpinion(', '        let filesEditingId = null;') +
    section('        function directorActionIcon(', '        function roleAll()') +
    section('        function signAppointment(', '        function toggleDiscussion(') +
    '\nopEditingId = 1;', ctx);
  return { ctx, elements, appointment: ctx.appointments[0] };
}
test('both entry pages remain identical', () => {
  assert.equal(html, fs.readFileSync(path.join(__dirname, '../../المواعيد - أمانة الرياض.html'), 'utf8'));
});
test('all classic inline scripts parse', () => {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (!match[1].includes('type="module"')) new vm.Script(match[2]);
  }
});
test('sign saves opinion and completes appointment in one write', () => {
  const { ctx, appointment: a } = setup();
  a.forDiscussion = true;
  ctx.saveOpinion('sign');
  assert.equal(a.directorOpinion, 'الرأي والتوجيه');
  assert.equal(a.signed, true); assert.equal(a.completed, true);
  assert.equal(a.forDiscussion, false); assert.equal(a.signedBy, 'مدير');
  assert.equal(ctx.writes, 1); assert.deepEqual(ctx.notifications, ['done']);
});
for (const action of ['return', 'discuss']) {
  test(`${action} saves opinion, clears signature and returns to in-progress`, () => {
    const { ctx, appointment: a } = setup();
    Object.assign(a, { signed: true, signedBy: 'old', signedAt: 'old', status: 'منجز', completed: true, forDiscussion: true });
    ctx.saveOpinion(action);
    assert.equal(a.directorOpinion, 'الرأي والتوجيه');
    assert.equal(a.signed, false); assert.equal(a.completed, false);
    assert.equal(a.statementSent, false); assert.equal(a.status, '');
    assert.equal(a.signedBy, undefined); assert.equal(a.signedAt, undefined);
    assert.equal(a.forDiscussion, action === 'discuss');
    assert.equal(ctx.writes, 1);
  });
  test(`cancel ${action} leaves data and draft unchanged`, () => {
    const { ctx, appointment: a, elements } = setup({ confirm: () => false });
    const before = JSON.stringify(a); ctx.saveOpinion(action);
    assert.equal(JSON.stringify(a), before); assert.equal(ctx.writes, 0);
    assert.equal(elements['opinion-overlay'].style.display, 'flex');
  });
}
test('missing signature keeps draft open without saving or completing', () => {
  const { ctx, appointment: a, elements } = setup({ META: {} });
  ctx.saveOpinion('sign');
  assert.equal(ctx.signatureOpened, true); assert.equal(ctx.writes, 0);
  assert.equal(a.signed, false); assert.equal(elements['opinion-overlay'].style.display, 'flex');
  assert.equal(elements['op-text'].value, '  الرأي والتوجيه  ');
});
test('blank opinion blocks all three workflow actions', () => {
  for (const action of ['sign', 'return', 'discuss']) {
    const { ctx, elements } = setup(); elements['op-text'].value = '  ';
    ctx.saveOpinion(action); assert.equal(ctx.writes, 0); assert.equal(elements['op-text'].focused, true);
  }
});
test('save-only and unknown actions cannot save opinion', () => {
  const { ctx, appointment: a } = setup();
  for (const action of [undefined, 'save', 'unknown']) ctx.saveOpinion(action);
  assert.equal(a.directorOpinion, undefined); assert.equal(ctx.writes, 0);
});
for (const action of ['sign', 'return', 'discuss']) {
  test(`${action} closes opinion dialog after successful save`, () => {
    const { ctx, elements } = setup();
    ctx.saveOpinion(action);
    assert.equal(ctx.writes, 1);
    assert.equal(elements['opinion-overlay'].style.display, 'none');
    ctx.saveOpinion(action); // Closed dialog cannot submit twice.
    assert.equal(ctx.writes, 1);
  });
}
test('non-director cannot save or open opinion', () => {
  const { ctx, elements } = setup({ currentUser: { role: 'dept' } });
  elements['opinion-overlay'].style.display = 'none';
  ctx.openOpinion(1); ctx.saveOpinion('sign');
  assert.equal(ctx.writes, 0); assert.equal(elements['opinion-overlay'].style.display, 'none');
});
test('director row retains original order without separate workflow actions', () => {
  const { ctx, appointment: a } = setup();
  for (const signed of [true, false]) {
    a.signed = signed;
    const buttons = ctx.actionButtons(a);
    assert.ok(buttons.indexOf('openTemplate(') < buttons.indexOf('openOpinion('));
    assert.ok(buttons.indexOf('openOpinion(') < buttons.indexOf('openFiles('));
    assert.doesNotMatch(buttons, /signAppointment|returnToStatement|toggleDiscussion/);
    assert.equal(buttons.includes('openStatement('), signed);
  }
});
test('modal offers three decisions immediately after opinion', () => {
  const modal = section('        <div id="opinion-overlay"', '        <div id="thread-overlay"');
  assert.doesNotMatch(modal, /حفظ الرأي فقط|saveOpinion\(\)/);
  assert.match(modal, /<\/textarea>\s*<div class="op-decisions"/);
  assert.equal((modal.match(/class="op-decision(?: op-primary)?"/g) || []).length, 3);
  assert.ok(modal.indexOf("saveOpinion('sign')") < modal.indexOf("saveOpinion('return')"));
  assert.ok(modal.indexOf("saveOpinion('return')") < modal.indexOf("saveOpinion('discuss')"));
});
test('signature cancellation remains available inside opinion without losing draft', () => {
  const { ctx, appointment: a, elements } = setup();
  Object.assign(a, { signed: true, signedBy: 'مدير', signedAt: 'old' });
  ctx.cancelOpinionSignature();
  assert.equal(a.signed, false); assert.equal(a.signedBy, undefined);
  assert.equal(elements['op-unsign'].hidden, true);
  assert.equal(elements['op-text'].value, '  الرأي والتوجيه  ');
  assert.equal(elements['opinion-overlay'].style.display, 'flex');
  assert.equal(ctx.writes, 1);
});
test('opening another appointment resets signature controls and draft', () => {
  const { ctx, appointment: a, elements } = setup();
  a.signed = true; a.directorOpinion = 'رأي محفوظ';
  ctx.openOpinion(1); assert.equal(elements['op-unsign'].hidden, false);
  assert.equal(elements['op-text'].value, 'رأي محفوظ');
  ctx.appointments.push({ id: 2, signed: false });
  ctx.openOpinion(2); assert.equal(elements['op-unsign'].hidden, true);
  assert.equal(elements['op-text'].value, '');
});
