"""Protocol check for the phone's WebDAV server. Usage: python scripts/check-webdav.py http://<phone>:39480 <password>"""
import base64, json, sys, uuid, urllib.request
from concurrent.futures import ThreadPoolExecutor

base, password = sys.argv[1].rstrip('/'), sys.argv[2]
url = f'{base}/check-{uuid.uuid4().hex}/backup.proto'

def call(method, body=None, headers={}, to=url, secret=password):
    auth = 'Basic ' + base64.b64encode(f'opendock:{secret}'.encode()).decode()
    request = urllib.request.Request(to, data=body, method=method, headers={'Authorization': auth, **headers})
    try:
        with urllib.request.urlopen(request, timeout=15) as r:
            return r.status, r.headers.get('ETag'), r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get('ETag'), e.read()

bad = 0
def check(name, ok):
    global bad
    bad += not ok
    print('ok  ' if ok else 'FAIL', name)

check('wrong password is refused', call('GET', secret='nope')[0] == 401)
check('wrong password cannot upload', call('PUT', b'x', secret='nope')[0] == 401)
check('MKCOL answers 201', call('MKCOL', to=url.rsplit('/', 1)[0])[0] == 201)
check('404 before first upload', call('GET')[0] == 404)
status, etag, _ = call('PUT', b'one')
check('first PUT gives a strong ETag', status == 201 and etag and etag.startswith('"'))
check('GET returns the bytes and ETag', call('GET') == (200, etag, b'one'))
check('HEAD returns the same ETag', call('HEAD')[:2] == (200, etag))
check('304 on If-None-Match', call('GET', headers={'If-None-Match': etag})[0] == 304)
check('412 on stale If-Match', call('PUT', b'no', {'If-Match': '"stale"'})[0] == 412)
check('a refused PUT changes nothing', call('GET')[2] == b'one')
status, etag2, _ = call('PUT', b'two', {'If-Match': etag.strip('"')})
check('If-Match without quotes is accepted', status == 201 and etag2 != etag)
big = bytes(5_000_000)
def race(i):
    return call('PUT', big + bytes([i]), {'If-Match': etag2})[0]
with ThreadPoolExecutor(6) as pool:
    codes = sorted(pool.map(race, range(6)))
check(f'six PUTs with one If-Match: one winner {codes}', codes == [201] + [412] * 5)
check('the winner is stored whole', len(call('GET')[2]) == len(big) + 1)
check('a path with .. stays a plain name', call('GET', to=f'{base}/../../shared_prefs/opendock-webdav.xml')[0] == 404)
log = json.loads(call('GET', to=f'{base}/.opendock/log')[2])
check('the log shows uploads', any(e['method'] == 'PUT' and e['status'] == 201 for e in log))
check('the log shows refused sign-ins', any(e['status'] == 401 for e in log))
check('the log needs the password', call('GET', to=f'{base}/.opendock/log', secret='nope')[0] == 401)
sys.exit(bool(bad))
