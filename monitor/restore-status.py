"""One-off status-only recovery. Never print or upload appointment details."""
import collections
import copy
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = 'https://firestore.googleapis.com/v1/projects/anafwest-appointments/databases/(default)/documents/appointments/main'
READ = BASE + '?mask.fieldPaths=db.appointments&mask.fieldPaths=db.deletedAppointments&mask.fieldPaths=db.rev'
BACKUP = os.path.join(os.environ['RUNNER_TEMP'], 'status-rollback.json')

def read():
    with urllib.request.urlopen(READ, timeout=30) as r:
        doc = json.load(r)
    fields = doc['fields']['db']['mapValue']['fields']
    rows = fields['appointments']['arrayValue'].get('values', [])
    deleted = fields.get('deletedAppointments', {}).get('mapValue', {}).get('fields', {})
    return doc, fields, rows, deleted

def identifier(fields):
    v = fields.get('id', {})
    return str(v.get('integerValue', v.get('stringValue', '')))

def text(v):
    return v.get('stringValue', '').strip() if isinstance(v, dict) else ''

def build(doc, rows, deleted):
    with open('db.json', encoding='utf-8') as f: old = json.load(f)['appointments']
    counts = collections.Counter(str(a.get('id')) for a in old if a.get('id') is not None)
    source = {str(a['id']): a for a in old if a.get('id') is not None}
    srv = collections.Counter(identifier(x.get('mapValue', {}).get('fields', {})) for x in rows)
    if len(rows) != 112 or any(v > 1 for k, v in srv.items() if k) or any(v > 1 for v in counts.values()):
        raise ValueError('Server totals or duplicate identifiers changed; nothing written')
    plan = []
    already = 0
    for row in rows:
        fields = row.get('mapValue', {}).get('fields', {})
        key = identifier(fields)
        oldrow = source.get(key)
        if not oldrow or key in deleted or not str(oldrow.get('status') or '').strip(): continue
        value = oldrow['status']
        if text(fields.get('status')):
            if fields['status'].get('stringValue') != value:
                raise ValueError('Existing status differs; nothing written')
            already += 1
        else:
            if oldrow.get('completed') is not True and oldrow.get('signed') is not True:
                raise ValueError('Old status was not marked completed; nothing written')
            plan.append({'id':key, 'hadStatus':'status' in fields, 'status':copy.deepcopy(fields.get('status'))})
    if len(plan) != 50 or already != 49:
        raise ValueError('Server no longer matches the reviewed comparison; nothing written')
    return {'updateTime':doc['updateTime'], 'entries':plan}

def prepare():
    doc, fields, rows, deleted = read()
    plan = build(doc, rows, deleted)
    with open(BACKUP, 'w', encoding='utf8') as f: json.dump(plan, f, ensure_ascii=False)
    print('::notice title=نسخة التراجع::تم حفظ حالات ما قبل الاستعادة لـ 50 طلبًا دون بيانات شخصية أخرى.')

def apply():
    with open(BACKUP, encoding='utf8') as f: prior = json.load(f)
    doc, fields, rows, deleted = read()
    plan = build(doc, rows, deleted)
    if plan != prior:
        raise ValueError('Server changed since backup; nothing written')
    with open('db.json', encoding='utf8') as f: old = json.load(f)['appointments']
    source = {str(a['id']): a for a in old if a.get('id') is not None}
    ids = {x['id'] for x in plan['entries']}
    changed = 0
    for row in rows:
        f = row.get('mapValue', {}).get('fields', {})
        key = identifier(f)
        if key in ids:
            f['status'] = {'stringValue':source[key]['status']}
            changed += 1
    if changed != len(ids): raise ValueError('Unexpected plan; nothing written')
    body = json.dumps({'fields':{'db':{'mapValue':{'fields':{'appointments':fields['appointments']}}}}}, ensure_ascii=False).encode('utf8')
    query = urllib.parse.urlencode([('updateMask.fieldPaths','db.appointments'), ('currentDocument.updateTime',prior['updateTime']), ('mask.fieldPaths','db.rev')])
    req = urllib.request.Request(BASE + '?' + query, data=body, headers={'Content-Type':'application/json'}, method='PATCH')
    with urllib.request.urlopen(req, timeout=30) as r: json.load(r)
    print('::notice title=تأكيد الخادم::تم حفظ الحالات الخمسين فقط دون حذف أو إضافة طلبات.')
    doc2, fields2, rows2, deleted2 = read()
    n = sum(bool(text(x.get('mapValue', {}).get('fields', {}).get('status'))) for x in rows2)
    print('::notice title=التحقق بعد الحفظ::الإجمالي=' + str(len(rows2)) + ' والحالات المسجلة=' + str(n))
    if len(rows2) != 112 or n != 99: raise ValueError('Post-write verification differs; further review required')

if __name__ == '__main__':
    try:
        {'prepare':prepare, 'apply':apply}[sys.argv[1]]()
    except urllib.error.HTTPError as e:
        print('::error::فشل طلب الخادم، HTTP ' + str(e.code) + '. لم يُؤكد الحفظ.'); sys.exit(1)
    except Exception as e:
        print('::error::' + str(e) + '. لا تعد المحاولة دون قراءة الخادم.'); sys.exit(1)
