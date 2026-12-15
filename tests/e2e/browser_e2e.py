"""Browser end-to-end check (Chromium via Playwright).
The microphone is Chromium's fake device playing a generated WAV, so this is NOT a physical ultrasonic test.
The fake device captures at 44.1 kHz and cannot carry tones much above 21 kHz, so the script creates sessions
until the (random) token is at or below 21 kHz.
Prerequisites: backend running with seeded demo data, frontend dev server running.
  pip install playwright && playwright install chromium
  python tests/e2e/browser_e2e.py https://localhost:5173 [screenshot-dir]
"""
import json, math, os, struct, sys, tempfile, time, wave
from playwright.sync_api import sync_playwright, expect

BASE = sys.argv[1].rstrip('/')
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
PASSWORD = os.environ.get('DEMO_PASSWORD', 'Demo@1234')
results, problems = [], []

def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name, detail, flush=True)

def tone(path, hz, seconds=30, rate=48000):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(b''.join(struct.pack('<h', int(9000 * math.sin(2 * math.pi * hz * i / rate))) for i in range(rate * seconds)))

def context(browser, width=1360, height=900, mobile=False):
    c = browser.new_context(ignore_https_errors=True, viewport={'width': width, 'height': height}, is_mobile=mobile, has_touch=mobile, permissions=['microphone'])
    p = c.new_page()
    p.on('pageerror', lambda e: problems.append(f'pageerror {p.url}: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'fonts.g' not in m.text and 'Failed to load resource' not in m.text and problems.append(f'console {p.url}: {m.text}'))
    p.on('response', lambda r: '/api/' in r.url and r.status >= 400 and problems.append(f'http {r.status} {r.url}'))
    p.route('**/fonts.g*/**', lambda route: route.abort())
    return c, p

def login(p, email):
    p.goto(f'{BASE}/login')
    p.get_by_label('Email').fill(email)
    p.get_by_label('Password').fill(PASSWORD)
    p.get_by_role('button', name='Sign in').click()
    p.locator('.modules').wait_for(timeout=15000)

def shot(p, name):
    if SHOTS:
        p.wait_for_timeout(700)
        p.screenshot(path=f'{SHOTS}/{name}.png', full_page=False)

with sync_playwright() as pw:
    host = pw.chromium.launch()
    _, creator = context(host)
    creator.on('dialog', lambda d: d.accept())
    login(creator, 'creator@college.demo')
    for attempt in range(10):
        creator.goto(f'{BASE}/attendance')
        creator.get_by_label('Title (optional)').fill('Browser check session')
        creator.get_by_placeholder('Class name').fill('CS-3A')
        creator.get_by_label('Subject').first.fill('Data Structures')
        creator.get_by_role('button', name='Create session').click()
        creator.locator('.big-code').wait_for()
        code = creator.locator('.big-code').inner_text().strip()
        creator.get_by_role('button', name='Start attendance').click()
        creator.locator('.freq').wait_for()
        hz = int(''.join(ch for ch in creator.locator('.freq').inner_text() if ch.isdigit()))
        if hz <= 21000:
            break
        print(f'token {hz} Hz is above what the fake microphone carries; creating another session')
        creator.get_by_role('button', name='End session').click()
        creator.get_by_text('This session has ended.').wait_for()
    check('creator creates a session and gets a join code', len(code) == 6, code)
    check('creator name is shown from the account', 'Created by Prof. Asha Rao' in creator.locator('.page-head').inner_text())
    correct = creator.locator('.options .correct b').inner_text()
    check('signal starts with an ultrasonic frequency', 18000 <= hz <= 22000, f'{hz} Hz')
    check('original emitter reports it is transmitting', 'emitting from this device' in creator.locator('.transmitter').inner_text())

    wav = os.path.join(tempfile.mkdtemp(), 'tone.wav')
    tone(wav, hz)
    phone_browser = pw.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', f'--use-file-for-fake-audio-capture={wav}'])
    _, phone = context(phone_browser, 390, 844, mobile=True)
    login(phone, 'participant2@college.demo')
    phone.goto(f'{BASE}/join/{code}')
    phone.get_by_role('button', name='Join session').click()
    phone.get_by_text('Registration:').wait_for()
    check('joining registers without marking attendance', 'not verified' in phone.locator('.notice').inner_text())
    row = creator.locator('tbody tr', has_text='Arjun Nair')
    row.wait_for(timeout=8000)
    check('participant appears on the creator screen without reload', row.count() == 1 and 'not verified' in row.inner_text())
    check('secure context available for the microphone', phone.evaluate('window.isSecureContext'))

    phone.get_by_role('link', name='Go to my sessions').click()
    phone.locator('article', has_text='Browser check session').get_by_role('link', name='Verify attendance').click()
    phone.get_by_role('button', name='Start detection').click()
    try:
        phone.get_by_text('Select the option shown on the board').wait_for(timeout=45000)
    except Exception:
        print('PHONE PAGE AT FAILURE:', phone.locator('.verify').inner_text())
        raise
    detected = phone.get_by_text('Signal detected at').inner_text()
    found = int(''.join(ch for ch in detected.split('at')[1] if ch.isdigit()))
    check('original FFT detector found the transmitted tone', abs(found - hz) <= 100, f'detected {found} Hz vs {hz} Hz')
    shot(phone, 'participant-verify-mobile')
    correct = creator.locator('.options .correct b').inner_text()
    phone.locator('.options button', has=phone.locator(f'b:text-is("{correct}")')).click()
    phone.get_by_role('heading', name='Attendance marked').wait_for(timeout=10000)
    check('server accepts the verification', True)
    expect(row).to_contain_text('present', timeout=8000)
    check('creator sees the participant marked present in real time', True)
    shot(creator, 'session-room')
    overflow = phone.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check('no horizontal overflow on a 390 px screen', overflow <= 1, f'{overflow}px')
    creator.get_by_role('button', name='End session').click()
    creator.get_by_text('This session has ended.').wait_for()
    check('creator ends the session', True)

    _, admin = context(host)
    login(admin, 'admin@college.demo')
    for path, name, expect_text in [('/', 'overview', 'Demo Institute'), ('/devices', 'device-observatory', 'Why this score'), ('/threats', 'threat-center', 'Live event stream'),
                                    ('/incidents', 'incidents', 'Related alerts'), ('/research', 'research-lab', 'Objective'), ('/reports', 'reports', 'present of'), ('/admin', 'administration', 'Organization code')]:
        admin.goto(BASE + path)
        admin.get_by_text(expect_text).first.wait_for(timeout=15000)
        check(f'page loads: {name}', True)
        shot(admin, name)
    admin.goto(f'{BASE}/incidents')
    admin.locator('tbody tr').first.locator('a').click()
    admin.get_by_text('Why these were grouped').wait_for()
    admin.get_by_placeholder('Add a note').fill('Reviewed in browser check')
    admin.get_by_role('button', name='Add note').click()
    admin.locator('.note', has_text='Reviewed in browser check').wait_for()
    check('incident note can be added', True)
    shot(admin, 'incident-investigation')
    admin.goto(f'{BASE}/threats')
    admin.get_by_text('Simulation console').click()
    admin.get_by_role('button', name='Multiple failed sign-ins').click()
    admin.locator('.notice', has_text='events recorded').wait_for(timeout=15000)
    check('simulation button runs the backend pipeline', True)
    admin.goto(f'{BASE}/research?exp=replay')
    admin.get_by_role('button', name='Run experiment').click()
    admin.get_by_text('submissions produced the expected outcome').first.wait_for(timeout=60000)
    check('research experiment runs from the UI', True)
    shot(admin, 'research-results')
    admin.get_by_role('button', name='Search').click()
    admin.get_by_placeholder('Type a page or session name').fill('Incid')
    admin.keyboard.press('Enter')
    admin.wait_for_url('**/incidents')
    check('command search navigates', True)

    _, corp = context(host)
    login(corp, 'creator@company.demo')
    corp.goto(f'{BASE}/attendance')
    corp.get_by_text('New session').wait_for()
    text = corp.locator('main').inner_text()
    check('company terminology (Team, Project)', 'TEAM' in text.upper() and 'PROJECT' in text.upper())
    shot(corp, 'company-attendance')

    _, student = context(host, 390, 844, mobile=True)
    login(student, 'participant@college.demo')
    for path in ['/', '/attendance', '/history', '/privacy', '/join']:
        student.goto(BASE + path)
        student.wait_for_timeout(900)
        over = student.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        check(f'mobile layout fits: {path}', over <= 1, f'{over}px')
    student.goto(f'{BASE}/devices')
    student.wait_for_timeout(600)
    check('participant cannot open security pages', student.url.rstrip('/') == BASE)

print(f'\n{sum(ok for _, ok in results)}/{len(results)} checks passed')
print('Browser problems:', json.dumps(sorted(set(problems)), indent=1) if problems else 'none')
sys.exit(0 if all(ok for _, ok in results) else 1)
