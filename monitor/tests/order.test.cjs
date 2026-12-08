const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('index.html', 'utf8');
function section(start, end) { return html.slice(html.indexOf(start), html.indexOf(end)); }
const source = section('        function appointmentDateTime(', '        function render()') +
  section('        function activeAppts(', '        function alertGroups()') +
  section('        function registerRows(', '        function openRegister()');
function harness(rows) {
  const context = { appointments: rows, currentUser: {role:'admin'}, currentTab: 'active',
    adminDeptFilter:null, adminThreadFilter:false, adminStatusFilter:false,
    pendingOnly:false, searchInput:{value:''},
    normStr:x=>String(x || '').trim(), isDone:x=>!!x.status, isLocalRequest:x=>!!x.local,
    scoped() { return context.appointments.filter(a => context.currentTab === 'done' ? !!a.status : !a.status); },
    roleAll() { return context.currentUser.role === 'dept' ? context.appointments.filter(a=>a.department===context.currentUser.dept) : context.appointments; }
  };
  vm.runInNewContext(source, context);
  return context;
}
const ids = a => Array.from(a, v => v.id);
test('newest appointment date first, regardless of creation and edit times; no mutations', () => {
  const rows = [
    {id:1792044800737, date:'2027-12-31', updatedAt:9999999999999},
    {id:1793500000000, createdAt:'2026-11-01T10:00:00Z', date:'2026-01-01'},
    {id:1792500000000, date:'2026-02-01'},
    {id:'unknown', date:'not a date'}
  ];
  const original = JSON.stringify(rows), c = harness(rows);
  assert.deepEqual(ids(c.getFiltered()), [1792044800737,1792500000000,1793500000000,'unknown']);
  assert.equal(JSON.stringify(rows),original);
  assert.deepEqual(ids(rows), [1792044800737,1793500000000,1792500000000,'unknown']);
});
test('all views, search, department, completed, local, register and alerts use the same order', () => {
  const rows = [
    {id:1700000000001, department:'A', status:'', local:true, name:'one', date:'2026-12-01'},
    {id:1700000000003, department:'A', status:'done', local:true, name:'two', date:'2026-12-03'},
    {id:1700000000002, department:'B', status:'', local:true, name:'three', date:'2026-12-02'},
    {id:1700000000004, department:'A', status:'', local:true, name:'four', date:'2026-12-04'}
  ];
  const c = harness(rows);
  assert.deepEqual(ids(c.getFiltered()), [1700000000004,1700000000002,1700000000001]);
  c.currentTab = 'done'; assert.deepEqual(ids(c.getFiltered()), [1700000000003]);
  c.pendingOnly = true; assert.deepEqual(ids(c.getFiltered()), [1700000000004,1700000000003,1700000000002,1700000000001]);
  c.searchInput.value='o'; assert.deepEqual(ids(c.getFiltered()), [1700000000004,1700000000003,1700000000001]);
  c.currentUser = {role:'dept', dept:'A'}; c.searchInput.value='';
  assert.deepEqual(ids(c.getFiltered()), [1700000000004,1700000000003,1700000000001]);
  assert.deepEqual(ids(c.registerRows()), [1700000000004,1700000000003,1700000000001]);
  assert.deepEqual(ids(c.activeAppts(c.roleAll())), [1700000000004,1700000000001]);
});
test('ties and invalid or missing appointment dates are handled stably without modifying source', () => {
  const rows = [{id:1,createdAt:'bad',date:'2026-01-01'}, {id:2,date:'2026-01-01'}, {id:3}, {id:4}];
  const c = harness(rows); assert.deepEqual(ids(c.sortAppointmentsNewestFirst(rows)), [1,2,3,4]);
  assert.deepEqual(ids(c.sortAppointmentsNewestFirst(rows.slice().reverse())), [2,1,4,3]);
});
test('same-day later appointments come first; impossible dates go last', () => {
  const rows = [
    {id:1,date:'2026-12-01',time:'09:30'}, {id:2,date:'2026-12-01',time:'15:30'},
    {id:3,date:'2026-02-30',time:'12:00'}, {id:4,date:'2026-12-02'},
    {id:5,date:'2026-12-01',time:'25:00'}
  ];
  const c = harness(rows);
  assert.deepEqual(ids(c.sortAppointmentsNewestFirst(rows)), [4,2,1,5,3]);
});
test('both application entry files remain identical', () => {
  assert.equal(fs.readFileSync('المواعيد - أمانة الرياض.html','utf8'), html);
});
