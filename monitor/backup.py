#!/usr/bin/env python3
# نسخ احتياطي يومي لقاعدة بيانات المواعيد إلى مجموعة backups الخاصة.
# يعمل في GitHub Actions بحساب الخدمة (FIREBASE_SERVICE_ACCOUNT عبر gcloud).
# قواعد Firestore تمنع أي وصول عام إلى backups/** — حساب الخدمة وحده يقرأها ويكتبها.
# خطوات الاستعادة: docs/firestore-items-v2.md
import datetime
import json
import subprocess
import sys
import urllib.request

PROJECT = 'anafwest-appointments'
BASE = 'https://firestore.googleapis.com/v1/projects/%s/databases/(default)/documents' % PROJECT


def access_token():
    return subprocess.run(['gcloud', 'auth', 'print-access-token'], check=True,
                          capture_output=True, text=True).stdout.strip()


def call(method, path, token, body=None):
    req = urllib.request.Request(
        BASE + path, method=method,
        data=json.dumps(body).encode('utf-8') if body is not None else None,
        headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else {}


def list_collection(path, token):
    docs = []
    page = ''
    while True:
        url = path + '?pageSize=300' + ('&pageToken=' + page if page else '')
        out = call('GET', url, token)
        docs.extend(out.get('documents', []))
        page = out.get('nextPageToken')
        if not page:
            return docs


def main():
    token = access_token()
    now = datetime.datetime.now(datetime.timezone.utc)
    stamp = (now + datetime.timedelta(hours=3)).strftime('%Y-%m-%d')  # تاريخ الرياض

    main_doc = call('GET', '/appointments/main', token)
    main_fields = main_doc.get('fields', {}).get('db', {}).get('mapValue', {}).get('fields', {})
    main_fields = {k: v for k, v in main_fields.items() if k != 'appointments'}

    items = list_collection('/appointments_items', token)
    print('قراءة: %d مستند طلب + مستند الإعدادات' % len(items))

    backup_fields = {
        'exportedAt': {'stringValue': now.isoformat()},
        'itemCount': {'integerValue': str(len(items))},
        'main': {'mapValue': {'fields': main_fields}},
    }
    call('PATCH', '/backups/daily-%s' % stamp, token, {'fields': backup_fields})
    for doc in items:
        name = doc['name'].rsplit('/', 1)[-1]
        call('PATCH', '/backups/daily-%s/items/%s' % (stamp, name), token,
             {'fields': doc.get('fields', {})})

    check = list_collection('/backups/daily-%s/items' % stamp, token)
    if len(check) != len(items):
        print('[FAIL] تحقق النسخ: كُتب %d من %d' % (len(check), len(items)))
        sys.exit(1)
    print('[PASS] daily-%s: نُسخ %d مستند طلب + الإعدادات' % (stamp, len(items)))


main()
