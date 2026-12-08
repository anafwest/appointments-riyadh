"""Clone the current Hosting version, modify only its root index sorting, then release."""
import gzip
import hashlib
import json
import os
import re
import time
import urllib.parse
import urllib.request
from google.oauth2 import service_account
import google.auth.transport.requests

API = 'https://firebasehosting.googleapis.com/v1beta1/'
SITE = 'sites/anafwest-appointments'
URL = 'https://anafwest-appointments.web.app/'
creds = service_account.Credentials.from_service_account_info(json.loads(os.environ['SA_JSON']), scopes=['https://www.googleapis.com/auth/firebase.hosting'])
creds.refresh(google.auth.transport.requests.Request())

def call(method, path, data=None):
    payload = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(API + path, data=payload, headers={'Authorization':'Bearer '+creds.token, 'Content-Type':'application/json'}, method=method)
    with urllib.request.urlopen(req, timeout=60) as r: return json.load(r)

def latest():
    releases=call('GET', SITE+'/channels/live/releases?pageSize=1').get('releases', [])
    if not releases: raise ValueError('No live Hosting release')
    return releases[0]['version']['name']

def htmlget():
    with urllib.request.urlopen(urllib.request.Request(URL, headers={'Cache-Control':'no-cache'}), timeout=30) as r: return r.read()

def once(text, old, new):
    pattern = re.escape(old).replace('\\\n', r'\r?\n')
    matches = list(re.finditer(pattern, text))
    if len(matches) != 1: raise ValueError('Live interface differs from expected; no release')
    match = matches[0]
    newline = '\r\n' if '\r\n' in match.group(0) else '\n'
    return text[:match.start()] + new.replace('\n', newline) + text[match.end():]

def patch(live):
    s=live
    current=open('index.html',encoding='utf8').read()
    a=current.index('        // Display order only:')
    b=current.index('        function getFiltered()',a)
    helper=current[a:b]
    if 'function appointmentDateTime(' in s: raise ValueError('Ordering is already installed or interface changed')
    s=once(s, '        function getFiltered() {',helper+'        function getFiltered() {')
    start=s.index('        function getFiltered() {')
    end=s.index('        function render()',start)
    block=s[start:end]
    block=once(block,'return scoped().filter(a => {','return sortAppointmentsNewestFirst(scoped().filter(a => {')
    block=once(block,'                return matchQ;\n            });','                return matchQ;\n            }));')
    s=s[:start]+block+s[end:]
    old="""            return list.filter(a => !isDone(a)).sort(function (x, y) {
                const dx = (x.date || '') + 'T' + (x.time || '');
                const dy = (y.date || '') + 'T' + (y.time || '');
                return dx < dy ? -1 : (dx > dy ? 1 : 0);
            });"""
    s=once(s,old,'            return sortAppointmentsNewestFirst(list.filter(a => !isDone(a)));')
    old="""            const list = roleAll().slice();
            list.sort(function (x, y) {
                const dx = (x.date || '') + 'T' + (x.time || '');
                const dy = (y.date || '') + 'T' + (y.time || '');
                return dx < dy ? -1 : (dx > dy ? 1 : 0);
            });
            return list;"""
    s=once(s,old,'            return sortAppointmentsNewestFirst(roleAll());')
    s=once(s,"' — ترتيب المواعيد حسب التاريخ';", "' — ترتيب الطلبات من الأحدث إلى الأقدم';")
    return s

def files(version):
    found={}; token=''
    while True:
        p=version+'/files?pageSize=1000'+('&pageToken='+urllib.parse.quote(token) if token else '')
        result=call('GET',p)
        for f in result.get('files',[]): found[f['path']]=f['hash']
        token=result.get('nextPageToken','')
        if not token: return found

def main():
    source=latest(); original=htmlget(); live=original.decode('utf8'); modified=patch(live).encode('utf8')
    original_files=files(source)
    if '/index.html' not in original_files: raise ValueError('No index in live version')
    if source!=latest() or original!=htmlget(): raise ValueError('Site changed during preparation')
    op=call('POST',SITE+'/versions:clone',{'sourceVersion':source,'finalize':False,'exclude':{'regexes':['^/index[.]html$']}})
    if not op.get('done'):
        for i in range(60):
            time.sleep(2); op=call('GET',op['name'])
            if op.get('done'): break
    if not op.get('done') or 'error' in op: raise ValueError('Clone did not complete')
    version=op['response']['name']
    clone_files=files(version)
    expected={k:v for k,v in original_files.items() if k!='/index.html'}
    if clone_files != expected: raise ValueError('Cloned file set differs from source')
    compressed=gzip.compress(modified,mtime=0); digest=hashlib.sha256(compressed).hexdigest()
    result=call('POST',version+':populateFiles',{'files':{'/index.html':digest}})
    if digest in result.get('uploadRequiredHashes',[]):
        req=urllib.request.Request(result['uploadUrl']+'/'+digest, data=compressed, method='POST', headers={'Authorization':'Bearer '+creds.token,'Content-Type':'application/octet-stream'})
        with urllib.request.urlopen(req,timeout=60) as r: r.read()
    after=files(version)
    if after != dict(expected,**{'/index.html':digest}): raise ValueError('Unexpected file change; no release')
    old_config=call('GET',source).get('config',{})
    new_config=call('GET',version).get('config',{})
    if old_config != new_config: raise ValueError('Hosting configuration differs; no release')
    call('PATCH',version+'?updateMask=status',{'status':'FINALIZED'})
    if source!=latest() or original!=htmlget(): raise ValueError('Site changed before release; no release')
    call('POST',SITE+'/channels/live/releases?versionName='+urllib.parse.quote(version,safe=''),{'message':'ترتيب المواعيد حسب تاريخ الموعد فقط'})
    served=htmlget()
    if served!=modified: raise ValueError('Release completed but live verification did not match')
    print('::notice title=تم النشر::تحديث ترتيب العرض فقط؛ احتفظنا بباقي ملفات وإعدادات الاستضافة دون تغيير')
    print('::notice title=التحقق::واجهة الموقع المباشر مطابقة للإصدار الجديد')

if __name__=='__main__':
    try: main()
    except Exception as e:
        print('::error::'+type(e).__name__+': '+str(e))
        raise
