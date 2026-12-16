"""Protocol check for the phone's WebDAV server. Usage: python scripts/check-webdav.py http://<phone>:39480 <password>"""
import base64, json, sys, uuid, urllib.request
from concurrent.futures import ThreadPoolExecutor

base, password = sys.argv[1].rstrip('/'), sys.argv[2]
url = f'{base}/check-{uuid.uuid4().hex}/backup.proto'

def call(method, body=None, headers={}, to=url, secret=password, user='opendock'):
    auth = 'Basic ' + base64.b64encode(f'{user}:{secret}'.encode()).decode()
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
# Everything below manages the server, which it only allows from the phone itself (or through `adb forward`).
def admin(method, path, **kw):
    status, _, body = call(method, b'' if method == 'POST' else None, to=f'{base}/.opendock/{path}', **kw)
    return status, (json.loads(body) if status == 200 and body else None)

path = url[len(base):]
def versions():
    return [v for v in (admin('GET', 'state')[1] or {}).get('versions', []) if v['path'] == path]

call('PUT', b'good library')
call('PUT', b'wiped')
kept = versions()
check('an overwrite keeps the previous version', bool(kept) and kept[0]['size'] == len(b'good library'))
if kept:
    check('restore answers 200', admin('POST', f"restore?id={kept[0]['id']}")[0] == 200)
    check('restore brings the bytes back', call('GET')[2] == b'good library')
    check('what was replaced is kept too', versions()[0]['size'] == len(b'wiped'))
for i in range(14):
    call('PUT', f'revision {i}'.encode())
check('only the last 10 versions are kept', len(versions()) == 10)
check('a bad version id is refused', admin('POST', 'restore?id=../../x')[0] == 404)
check('storage used is reported', (admin('GET', 'state')[1] or {}).get('bytes', 0) > 0)

name = 'check' + uuid.uuid4().hex[:6]
status, made = admin('POST', f'accounts?name={name}')
check('an app login can be added', status == 200 and len((made or {}).get('password', '')) == 16)
if made:
    mine = dict(user=name, secret=made['password'])
    check('the app login cannot see the main files', call('GET', **mine)[0] == 404)
    check('the app login stores its own file', call('PUT', b'app data', **mine)[0] == 201 and call('GET', **mine)[2] == b'app data')
    check('which leaves the main file alone', call('GET')[2] == b'revision 13')
    check('the app login cannot manage the server', admin('GET', 'state', **mine)[0] == 403)
    check('the app login cannot read the log', admin('GET', 'log', **mine)[0] == 403)
    check('the app login is listed', name in [a['name'] for a in admin('GET', 'state')[1]['accounts']])
    check('removing it locks it out', admin('POST', f'accounts/remove?name={name}')[0] == 200 and call('GET', **mine)[0] == 401)
check('a login cannot be called opendock', admin('POST', 'accounts?name=opendock')[0] == 400)
check('a login name cannot contain a colon', admin('POST', 'accounts?name=a:b')[0] == 400)

status, fresh = admin('POST', 'password')
check('the password can be changed', status == 200 and fresh and fresh['password'] != password)
if fresh:
    check('the old password stops working', call('GET')[0] == 401)
    check('the new password works', call('GET', secret=fresh['password'])[0] == 200)
    print('new password:', fresh['password'])
sys.exit(bool(bad))
