import re, sys
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3113'
SHOT = '/home/hatch/workspace/desi-delicious-demo-app/test-screenshots'
fails = []
def check(name, cond):
    print(('PASS' if cond else 'FAIL'), name)
    if not cond: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args=['--no-proxy-server'])
    page = b.new_page(viewport={'width': 390, 'height': 844})
    page.goto(BASE, wait_until='networkidle')
    page.click('#splash')
    page.wait_for_timeout(900)
    # OTP login in demo mode
    page.fill('#loginPhone', '9812345670')
    page.click('#sendOtpBtn')
    page.wait_for_selector('#demoCodeNote:not(.hidden)', timeout=8000)
    code = re.search(r'(\d{6})', page.inner_text('#demoCodeNote')).group(1)
    page.fill('#otpCode', code)
    page.click('#verifyOtpBtn')
    # a returning phone already has its name saved, so the name row
    # only appears on the very first login on a fresh state file
    try:
        page.wait_for_selector('#nameRow:not(.hidden)', timeout=3000)
        page.fill('#loginName', 'Home Tester')
        page.click('#verifyOtpBtn')
    except Exception:
        pass
    page.wait_for_selector('#menuSection:not(.hidden)', timeout=8000)
    page.wait_for_selector('.dish-row', timeout=8000)
    page.wait_for_timeout(600)

    check('topbar visible with title', page.is_visible('.topbar') and 'DELHIOUS' not in page.inner_text('.topbar-title') and 'DELICIOUS' in page.inner_text('.topbar-title'))
    check('My Orders button visible', page.is_visible('#myOrdersBtn'))
    check('avatar shows initial H', page.inner_text('#avatarInitial') == 'H')
    check('search bar visible', page.is_visible('#dishSearch'))
    circles = page.query_selector_all('.cat-circle')
    check('6 category circles (All + 5)', len(circles) == 6)
    check('offer banner shows on home', page.query_selector('#offerBanner') is not None)
    reco_cards = page.query_selector_all('.reco-card')
    check('recommendations strip has cards', len(reco_cards) >= 4)
    first_reco = page.inner_text('.reco-card .reco-name') if reco_cards else ''
    check('first recommendation follows the ranked picks', any(n in first_reco for n in ('Masala Dosa', 'Desi Ghee Thali', 'Gulab Jamun')))
    page.evaluate('window.scrollTo(0, 0)')
    page.wait_for_timeout(500)
    page.screenshot(path=SHOT + '/ui7_home_reference.png')
    page.evaluate("document.getElementById('menuSection').scrollIntoView()")
    page.wait_for_timeout(600)
    page.screenshot(path=SHOT + '/ui8_home_tools.png')

    # reco ADD puts an item in the cart
    page.click('.reco-card [data-add]')
    page.wait_for_timeout(400)
    check('cart bar appears after reco ADD', page.is_visible('#cartBar'))
    check('reco card turns into stepper', page.query_selector('.reco-card .stepper') is not None)

    # tapping a dish opens its detail sheet, the reference pattern:
    # photo, price, what is inside, quantity and add on one sheet
    target = page.evaluate("""() => { const b = document.querySelector('.dish-row .dish-action .btn-add'); if (!b) return null; const row = b.closest('.dish-row'); const name = row.querySelector('.dish-name').textContent.trim(); row.querySelector('.dish-round').click(); return name; }""")
    check('a tappable dish row exists', bool(target))
    page.wait_for_selector('#dishModal:not(.hidden)', timeout=5000)
    check('dish detail sheet opens on tap', target in page.inner_text('#dishSheetBody'))
    check('dish sheet shows what is inside', 'what is inside' in page.inner_text('#dishSheetBody').lower())
    page.click('#dishSheetBody [data-add]')
    page.wait_for_selector('#dishSheetBody .stepper', timeout=5000)
    check('dish sheet add moves to a stepper', True)
    page.click('#dishSheetBody [data-dec]')
    page.wait_for_selector('#dishSheetBody [data-add]', timeout=5000)
    page.click('#dishCloseBtn')
    check('dish sheet closes', page.query_selector('#dishModal.hidden') is not None)

    # search filters the menu
    page.fill('#dishSearch', 'dosa')
    page.wait_for_timeout(500)
    names = [el.inner_text() for el in page.query_selector_all('.dish-row .dish-name')]
    check('search dosa shows dosa dishes only', len(names) >= 1 and all('dosa' in n.lower() for n in names))
    check('reco strip hides while searching', not page.is_visible('#recoWrap'))
    page.fill('#dishSearch', '')
    page.wait_for_timeout(400)

    # circle filter: Drinks only
    page.click('[data-cat="Drinks"]')
    page.wait_for_timeout(500)
    titles = [el.inner_text() for el in page.query_selector_all('.cat-title')]
    check('Drinks circle shows only Drinks section', titles == ['Drinks'])
    page.click('[data-cat="All"]')
    page.wait_for_timeout(400)
    titles = [el.inner_text() for el in page.query_selector_all('.cat-title')]
    check('All circle restores sections', len(titles) >= 3)
    page.screenshot(path=SHOT + '/ui7_home_scrolled.png')

    # menu rows follow the Demo presentation: round photo, green ADD,
    # and locked dishes carry the Opens later tag
    check('menu rows are Demo style rows', page.query_selector('.dish-row .dish-round') is not None)
    locked = page.query_selector_all('.dish-row.locked')
    check('locked rows show Opens later tag', len(locked) >= 1 and 'Opens later' in page.inner_text('.dish-row.locked .dish-action'))
    page.evaluate("document.querySelector('.dish-list').scrollIntoView()")
    page.wait_for_timeout(500)
    page.screenshot(path=SHOT + '/ui10_menu_demo_rows.png')

    # the manual track form is gone: no order or phone inputs, and the
    # tracking view stays hidden until a track opens
    check('track form removed', page.query_selector('#tOrder') is None and page.query_selector('#tPhone') is None)
    check('track view hidden on load', page.evaluate("document.querySelector('#trackModal').classList.contains('hidden')"))
    check('separate track option on the home screen', page.is_visible('#trackOpenBtn'))

    # no delivery details card and no menu intro block on the home page
    check('details card removed', page.query_selector('#detailsSaved') is None)
    check('login card hidden after login', page.evaluate("document.querySelector('#detailsCard').classList.contains('hidden')"))
    check('menu intro removed', page.query_selector('.menu-heading') is None)

    # location lives behind the top bar location line, as an
    # address book: Select a location starts with an empty saved
    # list, Add Address leads to Set on map, the pin is confirmed,
    # the delivery details are filled and saved, and tapping the
    # saved card selects it as the delivery location
    page.click('#topLocBtn')
    page.wait_for_selector('#locModal:not(.hidden)')
    check('saved addresses start empty', 'No saved addresses yet' in page.inner_text('#savedAddrList'))
    page.click('#locAddBtn')
    page.wait_for_selector('#locViewAdd:not(.hidden)')
    page.click('#addSetOnMapBtn')
    page.wait_for_selector('#mapPicker:not(.hidden)')
    page.wait_for_function("document.querySelectorAll('#mapTiles img').length >= 4")
    page.wait_for_function("Array.from(document.querySelectorAll('#mapTiles img')).some(i => i.complete && i.naturalWidth > 0)", timeout=20000)
    check('map picker opens with real tiles', True)
    box = page.locator('#mapStage').bounding_box()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] / 2 - 70, box['y'] + box['height'] / 2 - 40, steps=8)
    page.mouse.up()
    page.wait_for_timeout(900)
    page.screenshot(path=SHOT + '/ui11_map_picker.png')
    page.click('#mapSaveBtn')
    page.wait_for_function("document.querySelector('#detLocStatus').textContent.includes('saved from the map')")
    saved = page.evaluate("JSON.parse(localStorage.getItem('desiCustomer'))")
    check('map save stores a location point', isinstance(saved.get('lat'), (int, float)) and isinstance(saved.get('lng'), (int, float)))
    page.wait_for_function("document.querySelector('#detPlaceName').textContent.trim() !== 'Set your point on the map'", timeout=15000)
    page.fill('#detDetails', 'Room 9, Second Floor')
    page.click('#contactOtherBtn')
    page.fill('#recvName', 'Ravi Kumar')
    page.fill('#recvPhone', '9812345671')
    page.click('#addrSaveBtn')
    # saving returns to the saved list and selects the new address
    # at once, so the card is read from the list in the DOM and the
    # tap to select path is then walked the way a returning
    # customer would walk it
    page.wait_for_selector('#savedAddrList .addr-card', state='attached', timeout=8000)
    card_text = page.inner_text('#savedAddrList .addr-card')
    check('saved list shows a Home card', 'Home' in card_text)
    check('saved card shows the receiver name', 'Ravi Kumar' in card_text)
    if page.is_visible('#locModal'):
        page.click('#locCloseBtn')
        page.wait_for_timeout(300)
    page.click('#topLocBtn')
    page.wait_for_selector('#savedAddrList .addr-card', timeout=8000)
    page.click('#savedAddrList .addr-card')
    page.wait_for_selector('#locModal.hidden', state='attached', timeout=8000)
    check('tapping the saved card selects it and closes the modal', True)
    check('topbar shows the saved area', page.inner_text('#topLoc') == page.evaluate("JSON.parse(localStorage.getItem('desiCustomer')).area"))

    # My Orders opens with the empty state (no paid order on this phone)
    page.click('#myOrdersBtn')
    page.wait_for_selector('#ordersModal:not(.hidden)', timeout=5000)
    check('My Orders empty state shows', 'No orders yet' in page.inner_text('#myOrdersList'))
    page.click('#closeOrdersBtn')
    page.wait_for_timeout(300)
    check('My Orders closes', not page.is_visible('#ordersModal'))

    # add an all day packable dish, so the per item packing choice
    # can be tested whatever the time of day
    page.fill('#dishSearch', 'Dal Tadka')
    page.wait_for_timeout(500)
    page.click('.dish-row [data-add]')
    page.wait_for_timeout(400)
    page.fill('#dishSearch', '')
    page.wait_for_timeout(400)

    # checkout opens with the items as rows (no thali visual), and
    # the delivery address can be chosen from the saved addresses
    page.click('#viewCartBtn')
    page.wait_for_selector('#checkoutModal:not(.hidden)', timeout=5000)
    page.wait_for_timeout(700)
    check('checkout has no thali visual', page.query_selector('.thali') is None and 'Your thali' not in page.inner_text('#checkoutModal'))
    check('checkout lists the saved address to choose from', page.query_selector('#coAddrList .co-addr-card') is not None)
    check('the current address is marked Deliver here', page.query_selector('#coAddrList .co-addr-card.selected') is not None and 'Deliver here' in page.inner_text('#coAddrList'))
    # Add new address from checkout opens the address book, and
    # closing it lands back on the checkout
    page.click('#coAddAddrBtn')
    page.wait_for_selector('#locModal:not(.hidden)', timeout=6000)
    check('Add new address opens the address book from checkout', True)
    page.click('#locCloseBtn')
    page.wait_for_selector('#checkoutModal:not(.hidden)', timeout=6000)
    check('closing the address book returns to checkout', True)
    rows = page.query_selector_all('#checkoutLines .co-row')
    first_count = len(rows)
    check('checkout holds a row for each cart dish', first_count >= 1)
    page.click('#recoBox [data-reco]')
    page.wait_for_timeout(700)
    rows = page.query_selector_all('#checkoutLines .co-row')
    check('adding a dish adds a row to the checkout', len(rows) == first_count + 1)
    # packing is asked per item: choosing Plates for the Dal Tadka
    # adds a plates line for that one item to the bill
    check('bill has no plates line before a choice', 'Plates packing' not in page.inner_text('#billBox'))
    page.locator('.co-row', has_text='Dal Tadka').locator('[data-pack="plates"]').click()
    page.wait_for_timeout(400)
    bill = page.inner_text('#billBox')
    check('plates packing line appears for the chosen item', 'Plates packing (1 item)' in bill and 'Rs 20' in bill)
    page.screenshot(path=SHOT + '/ui12_checkout.png')
    # checkout also offers the manual map option, not only GPS
    check('checkout offers Set on map', page.query_selector('#coMapBtn') is not None)
    page.click('#coMapBtn')
    page.wait_for_selector('#mapPicker:not(.hidden)', timeout=6000)
    check('Set on map opens the map picker from checkout', True)
    page.click('#mapSaveBtn')
    page.wait_for_timeout(400)
    page.click('#locCloseBtn')
    page.wait_for_timeout(400)
    check('map point saved from checkout', 'saved from the map' in page.inner_text('#coLocStatus'))
    # an item can be removed at checkout: the row and its plates
    # line both go away
    page.locator('.co-row', has_text='Dal Tadka').locator('[data-remove]').click()
    page.wait_for_timeout(500)
    check('removed item leaves the checkout rows', page.locator('.co-row', has_text='Dal Tadka').count() == 0)
    check('plates line leaves the bill with the item', 'Plates packing' not in page.inner_text('#billBox'))
    page.click('#closeCheckoutBtn')

    # one tap on the pay button completes the demo payment, and the
    # order lands in My Orders as a card with the stage banner
    page.click('#viewCartBtn')
    page.wait_for_selector('#checkoutModal:not(.hidden)', timeout=5000)
    page.click('#placeOrderBtn')
    page.wait_for_selector('#successModal:not(.hidden)', timeout=10000)
    check('one tap pay completes the order', 'Order placed' in page.inner_text('#successText'))
    page.click('#successDoneBtn')
    page.wait_for_function("(() => { const b = document.querySelector('#ordersBadge'); return b && !b.classList.contains('hidden') && b.textContent === '1'; })()", timeout=8000)
    check('notification badge shows on My Orders for the active order', True)
    page.click('#myOrdersBtn')
    page.wait_for_selector('.my-order-card .stage-banner', timeout=8000)
    check('My Orders card shows Order placed banner', 'Order placed' in page.inner_text('.my-order-card .stage-title'))
    check('My Orders pill says Received', 'Received' in page.inner_text('.my-order-card .moc-pill'))
    check('one segment filled at placed', page.evaluate("document.querySelectorAll('.my-order-card .seg.on').length") == 1)
    page.screenshot(path=SHOT + '/ui13_my_orders_card.png')
    page.click('.my-order-card [data-track-order]')
    page.wait_for_selector('#trackResult .stage-banner', timeout=8000)
    check('track opens as its own view', page.evaluate("!document.querySelector('#trackModal').classList.contains('hidden')"))
    check('track view shows the same banner', 'Order placed' in page.inner_text('#trackResult .stage-title'))

    # the kitchen takes the same order through its stages, and the
    # customer banner follows: accepting starts the cooking at once,
    # there is no start cooking step for the kitchen to mark
    ctx3 = b.new_context(viewport={'width': 390, 'height': 844}, geolocation={'latitude': 31.2550, 'longitude': 75.7050}, permissions=['geolocation'])
    page3 = ctx3.new_page()
    page3.goto(BASE + '/kitchen')
    page3.fill('#pinInput', '2345')
    page3.click('#loginBtn')
    page3.wait_for_selector('.order-card', timeout=8000)
    check('kitchen shows the paid order with Accept button', 'Accept' in page3.inner_text('.order-card') and 'Decline' in page3.inner_text('.order-card'))
    page3.click('.order-card [data-advance]')
    page3.wait_for_function("document.querySelector('#liveList .order-card [data-advance]') && document.querySelector('#liveList .order-card [data-advance]').textContent.includes('Mark ready')", timeout=8000)
    check('accepting moves the order to Live Orders with Mark ready', True)
    check('no start cooking option in the kitchen', 'Start cooking' not in page3.inner_text('body'))
    check('kitchen card says the kitchen is cooking', 'Kitchen is cooking' in page3.inner_text('#liveList'))
    page.click('#trackRefreshBtn')
    page.wait_for_function("document.querySelector('#trackResult .stage-title').textContent.includes('Cooking')", timeout=8000)
    check('track banner follows the kitchen: Cooking', True)
    check('three segments filled once cooking', page.evaluate("document.querySelectorAll('#trackResult .seg.on').length") == 3)
    check('track shows the cooking pot while it cooks', page.query_selector('#trackResult .cook-pot') is not None)
    page.screenshot(path=SHOT + '/ui14_track_cooking.png')
    # ready: the food ready stage shows before pickup, and the
    # kitchen card says it is ready for the delivery partner
    page3.click('.order-card [data-advance]')
    page3.wait_for_function("document.querySelector('.order-card [data-advance]').textContent.includes('Mark picked up')", timeout=8000)
    check('kitchen card says ready for delivery partner to pick', 'Ready for delivery partner to pick' in page3.inner_text('#liveList'))
    page.click('#trackRefreshBtn')
    page.wait_for_function("document.querySelector('#trackResult .stage-title').textContent.includes('Food ready')", timeout=8000)
    check('track shows Food ready before pickup', page.evaluate("document.querySelectorAll('#trackResult .seg.on').length") == 4)
    # picked: the picked up card shows until live location starts
    page3.click('.order-card [data-advance]')
    page3.wait_for_selector('[data-share-start]', timeout=8000)
    page.click('#trackRefreshBtn')
    page.wait_for_function("document.querySelector('#trackResult .stage-title').textContent.includes('Picked up')", timeout=8000)
    check('track shows the Picked up card', 'Picked up' in page.inner_text('#trackResult .rider-sheet'))
    check('track shows the pickup to delivery progress', page.query_selector('#trackResult .trip-progress') is not None)
    # on the way: the rider shares from the staff phone and the
    # customer gets the live map, the way line and the scooty
    page3.click('[data-share-start]')
    page3.wait_for_timeout(1800)
    page.click('#trackRefreshBtn')
    page.wait_for_selector('#trackResult .track-map', timeout=10000)
    check('customer track shows the live map', page.query_selector('#trackResult .track-map') is not None)
    check('delivery partner rides the map as the bike artwork', page.evaluate("(() => { const i = document.querySelector('#trackResult .track-map .rider-pin img.rider-bike-img'); return !!i && i.getAttribute('src').includes('rider-bike.png') && i.complete && i.naturalWidth > 0; })()"))
    check('the way between rider and customer is drawn', page.query_selector('#trackResult .track-route polyline') is not None)
    sheet = page.inner_text('#trackResult .rider-sheet')
    check('floating sheet shows Order on the way', 'Order on the way' in sheet)
    check('sheet shows the time left from the distance', ('min' in sheet and 'left' in sheet) or 'Arriving now' in sheet)
    page.screenshot(path=SHOT + '/ui15_track_live_map.png')
    # the kitchen side has the add option on the inventory tab
    page3.click('#tabsNav .tab[data-tab="inventory"]')
    page3.wait_for_selector('[data-addstock]', timeout=8000)
    check('kitchen inventory shows the Add stock option', page3.query_selector('[data-addstock]') is not None)
    page3.close()

    # after ordering once, home offers the same dishes again
    page.goto(BASE, wait_until='networkidle')
    page.wait_for_selector('#againWrap:not(.hidden)', timeout=9000)
    check('Order again strip appears after the first order', len(page.query_selector_all('#againStrip .reco-card')) >= 1)

    # the opening splash hands over on its own at about 3 seconds
    page2 = b.new_page(viewport={'width': 390, 'height': 844})
    page2.goto(BASE)
    page2.wait_for_selector('#splash.splash-done', timeout=7000)
    elapsed = page2.evaluate("performance.now()")
    check('splash hands over at about 3 seconds', 2200 <= elapsed <= 5600)
    page2.close()
    b.close()

print('RESULT:', 'ALL PASS' if not fails else 'FAILURES: ' + ', '.join(fails))
sys.exit(1 if fails else 0)
