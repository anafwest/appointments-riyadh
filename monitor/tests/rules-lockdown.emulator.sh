#!/usr/bin/env bash
# مصفوفة سماح/منع لقواعد القفل (الربط بـ UID) على محاكي Firestore المحلي.
# التشغيل: firebase emulators:start --only firestore --project demo-lockdown
#          ثم: bash monitor/tests/rules-lockdown.emulator.sh
# المحاكي لا يتحقق من توقيع JWT — نركّب توكنات اختبار بادعاءات sub/email.
# عند الإنشاء الفعلي تُستبدل STAFF_UID_M1..M5 بالـ UIDs الحقيقية في firestore.rules.
set -u
B='http://127.0.0.1:8180/v1/projects/demo-lockdown/databases/(default)/documents'
mkjwt() { # $1=uid $2=email
  python3 - "$1" "$2" <<'PY'
import base64,json,sys
b64=lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).rstrip(b'=').decode()
print(b64({"alg":"none","typ":"JWT"})+"."+b64({"sub":sys.argv[1],"user_id":sys.argv[1],"email":sys.argv[2],"aud":"demo-lockdown","iss":"x"})+".")
PY
}
STAFF=$(mkjwt STAFF_UID_M1 m1@anafwest-appointments.local)
STAFF_OTHER_EMAIL=$(mkjwt STAFF_UID_M1 whatever@else.example)   # الربط بالـ UID لا بالبريد
CLAIMED=$(mkjwt uid-stranger m1@anafwest-appointments.local)     # بريد يشبه موظفًا + UID غير معتمد
STRANGER=$(mkjwt uid-x stranger@example.com)
FAILS=0
t() {
  local code
  if [ -n "$6" ]; then
    code=$(curl -sS -o /dev/null -w '%{http_code}' -X "$3" -H "Content-Type: application/json" ${5:+-H "Authorization: Bearer $5"} -d "$6" "$B$4")
  else
    code=$(curl -sS -o /dev/null -w '%{http_code}' -X "$3" ${5:+-H "Authorization: Bearer $5"} "$B$4")
  fi
  if [ "$code" = "$2" ]; then echo "PASS  $1 ($code)"; else echo "FAIL  $1 (got $code, want $2)"; FAILS=$((FAILS+1)); fi
}
VALID='{"fields":{"id":{"integerValue":"999001"},"date":{"stringValue":"2026-12-12"}}}'
INVALID='{"fields":{"name":{"stringValue":"no-shape"}}}'
VALIDMAIN='{"fields":{"db":{"mapValue":{"fields":{"appointments":{"arrayValue":{"values":[]}},"rev":{"integerValue":"1"}}}}}}'
echo '--- unauthenticated (expect 403) ---'
t 'items list' 403 GET '/appointments_items?pageSize=1' '' ''
t 'main get' 403 GET '/appointments/main' '' ''
t 'item create' 403 PATCH '/appointments_items/x1' '' "$VALID"
t 'item delete' 403 DELETE '/appointments_items/x1' '' ''
echo '--- staff-looking email + unapproved UID (expect 403) — binding is by UID ---'
t 'items list' 403 GET '/appointments_items?pageSize=1' "$CLAIMED" ''
t 'main get' 403 GET '/appointments/main' "$CLAIMED" ''
t 'item create' 403 PATCH '/appointments_items/x1' "$CLAIMED" "$VALID"
t 'item delete' 403 DELETE '/appointments_items/x1' "$CLAIMED" ''
echo '--- authenticated stranger (expect 403) ---'
t 'items list' 403 GET '/appointments_items?pageSize=1' "$STRANGER" ''
t 'main get' 403 GET '/appointments/main' "$STRANGER" ''
echo '--- approved staff UID (expect allow; email irrelevant) ---'
t 'main create' 200 PATCH '/appointments/main' "$STAFF" "$VALIDMAIN"
t 'main get' 200 GET '/appointments/main' "$STAFF" ''
t 'item create' 200 PATCH '/appointments_items/x1' "$STAFF" "$VALID"
t 'item get' 200 GET '/appointments_items/x1' "$STAFF" ''
t 'items list' 200 GET '/appointments_items?pageSize=1' "$STAFF_OTHER_EMAIL" ''
t 'item delete' 200 DELETE '/appointments_items/x1' "$STAFF_OTHER_EMAIL" ''
echo '--- staff shape enforcement (expect 403) ---'
t 'bad item shape' 403 PATCH '/appointments_items/x2' "$STAFF" "$INVALID"
t 'bad main shape' 403 PATCH '/appointments/main' "$STAFF" "$INVALID"
echo '--- staff blocked from backups/unknown paths (expect 403) ---'
t 'backups write' 403 PATCH '/backups/daily-x' "$STAFF" "$VALID"
t 'config write' 403 PATCH '/config/staff' "$STAFF" "$VALID"
echo "failures: $FAILS"; exit $FAILS
