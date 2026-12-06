"""Read-only aggregate comparison. Do not log or persist production records."""
import collections
import json
import sys
import urllib.error
import urllib.request

URL = ('https://firestore.googleapis.com/v1/projects/anafwest-appointments/'
       'databases/(default)/documents/appointments/main?'
       'mask.fieldPaths=db.appointments&mask.fieldPaths=db.deletedAppointments&mask.fieldPaths=db.rev')

def decode(v):
    if 'mapValue' in v: return {k: decode(x) for k, x in v['mapValue'].get('fields', {}).items()}
    if 'arrayValue' in v: return [decode(x) for x in v['arrayValue'].get('values', [])]
    for k in ('stringValue', 'integerValue', 'doubleValue', 'booleanValue', 'nullValue', 'timestampValue'):
        if k in v: return v[k]
    return None

def main():
    try:
        with urllib.request.urlopen(URL, timeout=30) as response:
            raw = json.load(response)
    except urllib.error.HTTPError as e:
        print('Server read denied or failed. HTTP:', e.code)
        return 1
    except Exception as e:
        print('Server read failed:', type(e).__name__)
        return 1
    fields = raw.get('fields', {})
    db = decode(fields.get('db', {}))
    if not isinstance(db, dict) or not isinstance(db.get('appointments'), list):
        print('Unexpected server response; no changes made.')
        return 1
    current = db['appointments']
    with open('db.json', encoding='utf8') as f:
        old = json.load(f)['appointments']
    def done(a): return bool(str(a.get('status') or '').strip())
    def index(rows):
        d = collections.defaultdict(list)
        for row in rows:
            if isinstance(row, dict) and row.get('id') is not None: d[str(row['id'])].append(row)
        return d
    a, b = index(old), index(current)
    deleted = db.get('deletedAppointments') or {}
    if not isinstance(deleted, dict): deleted = {}
    unique = [k for k in a.keys() & b.keys() if len(a[k]) == len(b[k]) == 1 and k not in deleted]
    old_done = [k for k in unique if done(a[k][0])]
    print('::notice title=ملخص المقارنة::' + ' | '.join([
        'server_total=' + str(len(current)),
        'server_status=' + str(sum(done(x) for x in current if isinstance(x, dict))),
        'backup_total=' + str(len(old)),
        'backup_status=' + str(sum(done(x) for x in old if isinstance(x, dict))),
        'matching=' + str(len(old_done)),
        'blank=' + str(sum(not done(b[k][0]) for k in old_done)),
        'same=' + str(sum(a[k][0].get('status') == b[k][0].get('status') for k in old_done)),
        'different=' + str(sum(done(b[k][0]) and a[k][0].get('status') != b[k][0].get('status') for k in old_done)),
        'missing=' + str(sum(k not in b and any(done(x) for x in v) for k, v in a.items())),
        'deleted=' + str(sum(k in deleted for k in a)),
        'duplicates=' + str(sum(len(v) > 1 for v in a.values()) + sum(len(v) > 1 for v in b.values())),
        'blank_old_signed_or_completed=' + str(sum(bool(a[k][0].get('signed') or a[k][0].get('completed')) for k in old_done if not done(b[k][0]))),
        'blank_server_signed_or_completed=' + str(sum(bool(b[k][0].get('signed') or b[k][0].get('completed')) for k in old_done if not done(b[k][0]))),
        'blank_old_new_status=' + str(sum(a[k][0].get('status') == 'جديد' for k in old_done if not done(b[k][0]))),
        'blank_server_referred=' + str(sum(bool(b[k][0].get('toDeptNote')) for k in old_done if not done(b[k][0]))),
        'blank_statement_diff=' + str(sum(a[k][0].get('statement') != b[k][0].get('statement') for k in old_done if not done(b[k][0]))),
        'blank_opinion_diff=' + str(sum(a[k][0].get('directorOpinion') != b[k][0].get('directorOpinion') for k in old_done if not done(b[k][0]))),
        'blank_signed_diff=' + str(sum(a[k][0].get('signed') != b[k][0].get('signed') for k in old_done if not done(b[k][0]))),
        'blank_completed_diff=' + str(sum(a[k][0].get('completed') != b[k][0].get('completed') for k in old_done if not done(b[k][0])))]))
    print('Server total:', len(current))
    print('Server status non-empty:', sum(done(x) for x in current if isinstance(x, dict)))
    print('Backup total:', len(old))
    print('Backup status non-empty:', sum(done(x) for x in old if isinstance(x, dict)))
    print('Unique matching backup status records:', len(old_done))
    print('Matching: server status blank:', sum(not done(b[k][0]) for k in old_done))
    print('Matching: server status same:', sum(a[k][0].get('status') == b[k][0].get('status') for k in old_done))
    print('Matching: server status different and non-blank:', sum(done(b[k][0]) and a[k][0].get('status') != b[k][0].get('status') for k in old_done))
    print('Backup status records missing from server:', sum(k not in b and any(done(x) for x in v) for k, v in a.items()))
    print('Backup IDs marked deleted on server:', sum(k in deleted for k in a))
    print('Ambiguous duplicate IDs:', sum(len(v) > 1 for v in a.values()) + sum(len(v) > 1 for v in b.values()))
    print('No data changed; no records printed or saved.')
    return 0

if __name__ == '__main__': sys.exit(main())
