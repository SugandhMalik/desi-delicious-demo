import json, urllib.request
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3114'
SHOT = '/home/hatch/workspace/desi-delicious-demo-app/test-screenshots'
fails = []
def check(name, cond):
    print(('PASS' if cond else 'FAIL'), name)
    if not cond: fails.append(name)

def req(method, path, body=None, pin=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header('Content-Type', 'application/json')
    if pin: r.add_header('x-desi-pin', pin)
    if token: r.add_header('x-desi-token', token)
    try:
        with urllib.request.urlopen(r) as resp:
            return resp.status, json.loads(resp.read().decode() or '{}')
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or '{}')

CUST = {'name': 'Staff Check', 'phone': '9812345671', 'area': 'Sunrise PG, Law Gate', 'address': 'Room 9, Sunrise PG, Law Gate'}

# seed a customer session for demo payments
_, otp = req('POST', '/api/auth/request-otp', {'phone': CUST['phone']})
_, ver = req('POST', '/api/auth/verify-otp', {'phone': CUST['phone'], 'code': otp['demoCode'], 'name': CUST['name']})
token = ver['token']

def make_order(qty):
    _, d = req('POST', '/api/orders', {'customer': CUST, 'items': [{'dishId': 'veg-biryani', 'qty': qty}], 'packing': {'type': 'none'}})
    oid = d['order']['id']
    req('POST', '/api/orders/%d/pay/demo' % oid, {}, token=token)
    return oid

def advance(oid, status):
    s, d = req('PATCH', '/api/staff/orders/%d' % oid, {'status': status}, pin='2345')
    assert s == 200, (s, d)

o_accept1 = make_order(2)
o_accept2 = make_order(1)
o_live = make_order(1)
advance(o_live, 'Accepted'); advance(o_live, 'Ready')
o_cook = make_order(1)
advance(o_cook, 'Accepted')
o_done = make_order(1)
for st in ['Accepted', 'Ready', 'Out for delivery', 'Delivered']:
    advance(o_done, st)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args=['--no-proxy-server'])
    page = b.new_page(viewport={'width': 420, 'height': 920})
    page.on('dialog', lambda d: d.accept())
    page.goto(BASE + '/kitchen', wait_until='networkidle')
    page.fill('#pinInput', '1234')
    page.click('#loginBtn')
    page.wait_for_selector('#tab-dashboard:not(.hidden)', timeout=8000)
    page.wait_for_function("document.querySelectorAll('#periodChart .bar-wrap').length === 24", timeout=8000)
    check('dashboard shows four stat cards', page.evaluate("document.querySelectorAll('#statGrid .stat-card').length") == 4)
    stats = page.inner_text('#statGrid')
    check('dashboard stats carry sales, orders, average bill, live orders',
          'SALES TODAY' in stats and 'ORDERS TODAY' in stats and 'AVERAGE BILL' in stats and 'LIVE ORDERS' in stats)
    check('dashboard period chart draws the day bars', page.evaluate("document.querySelectorAll('#periodChart .bar').length") == 24)
    check('dashboard top dishes list the seeded dish', 'Veg Biryani' in page.inner_text('#topDishes'))
    check('dashboard recent orders show the newest order first', ('Order %d' % o_done) in page.inner_text('#recentOrders'))
    page.screenshot(path=SHOT + '/ui20_kitchen_dashboard.png')
    page.click('#periodToggle [data-period="week"]')
    page.wait_for_function("document.querySelectorAll('#periodChart .bar-wrap').length === 7", timeout=8000)
    check('dashboard week toggle redraws seven bars', True)
    page.screenshot(path=SHOT + '/ui21_kitchen_dashboard_week.png')

    page.click('#tabsNav [data-tab="orders"]')
    page.wait_for_selector('#tab-orders:not(.hidden)', timeout=8000)
    page.wait_for_function("document.querySelectorAll('#acceptList .order-card').length === 2", timeout=8000)
    check('orders split: two new orders wait in Accept Orders', True)
    check('orders split: the cooking and ready orders sit in Live Orders',
          page.evaluate("document.querySelectorAll('#liveList .order-card').length") == 2)
    live_text = page.inner_text('#liveList')
    check('live card says the kitchen is cooking once accepted', 'Kitchen is cooking' in live_text)
    check('live card says ready for delivery partner to pick', 'Ready for delivery partner to pick' in live_text)
    check('no start cooking option anywhere in the kitchen', 'Start cooking' not in page.inner_text('body'))
    check('orders split: the delivered order rests in Completed',
          page.evaluate("document.querySelectorAll('#doneList .order-card').length") == 1)
    accept_text = page.inner_text('#acceptList')
    check('accept cards carry Accept and Decline buttons', 'Accept' in accept_text and 'Decline' in accept_text)
    check('accept cards show the waiting time', 'Waiting' in accept_text and 'min' in accept_text)
    page.screenshot(path=SHOT + '/ui22_kitchen_orders_split.png', full_page=True)

    page.click('#acceptList .order-card [data-decline]')
    page.wait_for_function("document.querySelectorAll('#doneList .order-card').length === 2", timeout=8000)
    done_text = page.inner_text('#doneList')
    check('decline moves the order to Completed as Cancelled', 'Cancelled' in done_text)
    check('declined order keeps its reason on the board', 'The kitchen could not take this order' in done_text)
    page.screenshot(path=SHOT + '/ui23_kitchen_orders_declined.png', full_page=True)
    b.close()

print('RESULT:', 'ALL PASS' if not fails else 'FAILURES: ' + ', '.join(fails))
