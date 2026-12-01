'use strict';
/* API tests for the Desi And Delicious demo.
 * Spawns the server on port 3105 with a throwaway state file,
 * then checks availability maths, order rules, packing charges,
 * inventory deduction, consumption and staff permissions. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const STATE = path.join(APP, 'test-state', 'api-test-state.json');
const BASE = 'http://127.0.0.1:3105';
const { availabilityFor, istMinutesNow, seedState, buildDeliveryMessage, buildWhatsAppLink, defaultSettings } = require(path.join(APP, 'server.js'));

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (extra ? ' :: ' + extra : '')); }
}
async function req(method, p, body, pin) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(pin ? { 'x-desi-pin': pin } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = {};
  try { data = await res.json(); } catch (e) {}
  return { status: res.status, data };
}
const CUSTOMER = { name: 'Test Student', phone: '9876543210', area: 'Sunrise PG, Law Gate', address: 'Room 12, Sunrise PG, Law Gate' };

async function main() {
  /* ---- unit tests: availability at fixed IST minutes ---- */
  const seed = seedState();
  const dosa = seed.dishes.find(d => d.id === 'masala-dosa');
  const thali = seed.dishes.find(d => d.id === 'desi-ghee-thali');
  const biryani = seed.dishes.find(d => d.id === 'veg-biryani');
  let av = availabilityFor(dosa, 600);
  check('unit: dosa available at 10:00 AM', av.available === true && av.label === 'Available till 4:00 PM', JSON.stringify(av));
  av = availabilityFor(dosa, 1020);
  check('unit: dosa locked at 5:00 PM with after label', av.available === false && av.label === 'Available after 8:00 AM', JSON.stringify(av));
  av = availabilityFor(dosa, 479);
  check('unit: dosa locked at 7:59 AM', av.available === false && av.label === 'Available after 8:00 AM', JSON.stringify(av));
  av = availabilityFor(thali, 1100);
  check('unit: thali available at 6:20 PM', av.available === true && av.label === 'Available till 10:00 PM', JSON.stringify(av));
  av = availabilityFor(thali, 600);
  check('unit: thali locked at 10:00 AM with after label', av.available === false && av.label === 'Available after 5:00 PM', JSON.stringify(av));
  av = availabilityFor(biryani, 0);
  check('unit: biryani available at midnight', av.available === true && av.label === 'Available all day', JSON.stringify(av));
  av = availabilityFor(biryani, 1439);
  check('unit: biryani available at 11:59 PM', av.available === true, JSON.stringify(av));
  av = availabilityFor({ ...biryani, on: false }, 600);
  check('unit: switched off dish unavailable', av.available === false && av.label === 'Not available today', JSON.stringify(av));

  /* ---- unit tests: whatsapp delivery message builder ---- */
  const sampleOrder = {
    id: 1001, customer: CUSTOMER,
    items: [{ name: 'Masala Dosa', qty: 2, lineTotal: 240 }],
    packingLabel: 'Polythene packing', packingCharge: 5, total: 245
  };
  const msg = buildDeliveryMessage(sampleOrder, 'Desi And Delicious');
  check('unit: whatsapp message carries the order number', msg.includes('New delivery order 1001'), msg);
  check('unit: whatsapp message carries customer name and mobile', msg.includes('Customer: Test Student') && msg.includes('Mobile: 9876543210'), msg);
  check('unit: whatsapp message carries area and full address', msg.includes('PG or area: Sunrise PG, Law Gate') && msg.includes('Address: Room 12, Sunrise PG, Law Gate'), msg);
  check('unit: whatsapp message carries no items, packing or total', !msg.includes('Masala Dosa') && !msg.includes('Packing:') && !msg.includes('Total:'), msg);
  check('unit: whatsapp message without a point has no location line', !msg.includes('Location:'), msg);
  const pointedOrder = { ...sampleOrder, customer: { ...CUSTOMER, lat: 31.2524, lng: 75.6957 } };
  const msgPoint = buildDeliveryMessage(pointedOrder, 'Desi And Delicious');
  check('unit: whatsapp message with a point carries the google maps link', msgPoint.includes('Location: https://www.google.com/maps?q=31.2524,75.6957'), msgPoint);
  check('unit: whatsapp message has no dash character', !msg.includes('-') && !msgPoint.includes('-'), msg);
  check('unit: no saved number gives the generic wa.me link', buildWhatsAppLink(sampleOrder, defaultSettings()).startsWith('https://wa.me/?text='));
  const withNum = defaultSettings();
  withNum.deliveryPerson = { name: 'Test Rider', whatsapp: '9876543210' };
  check('unit: saved number gives the direct wa.me link', buildWhatsAppLink(sampleOrder, withNum).startsWith('https://wa.me/919876543210?text='));

  /* ---- spawn server ---- */
  try { fs.unlinkSync(STATE); } catch (e) {}
  const child = spawn('node', ['server.js'], {
    cwd: APP, env: { ...process.env, PORT: '3105', DESI_STATE_FILE: STATE }, stdio: 'pipe'
  });
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      try { const r = await fetch(BASE + '/api/menu'); up = r.ok; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
    if (!up) throw new Error('server did not come up');

    /* ---- menu endpoint consistency ---- */
    const menuRes = await req('GET', '/api/menu');
    const menu = menuRes.data.dishes;

    /* ---- customer session for demo payments (orders now start unpaid) ---- */
    const otpRes = await req('POST', '/api/auth/request-otp', { phone: CUSTOMER.phone });
    const verRes = await req('POST', '/api/auth/verify-otp', { phone: CUSTOMER.phone, code: otpRes.data.demoCode, name: CUSTOMER.name });
    const custToken = verRes.data.token;
    check('auth: customer session issued for demo payments', !!custToken, JSON.stringify(verRes.data).slice(0, 120));
    async function payDemo(id) {
      const res = await fetch(BASE + '/api/orders/' + id + '/pay/demo', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-desi-token': custToken }, body: '{}'
      });
      let data = {}; try { data = await res.json(); } catch (e) {}
      return { status: res.status, data };
    }
    check('menu: 15 dishes served', menu.length === 15, 'got ' + menu.length);
    const thaliDish = menu.find(d => d.id === 'desi-ghee-thali');
    check('menu: dishes carry what is inside from their recipe', !!thaliDish && Array.isArray(thaliDish.inside) && thaliDish.inside.includes('Ghee') && thaliDish.inside.includes('Rice'), thaliDish ? JSON.stringify(thaliDish.inside) : 'no thali');
    const tea = menu.find(d => d.id === 'tea');
    const coffee = menu.find(d => d.id === 'coffee');
    check('menu: Tea Rs 25 and Coffee Rs 30 present', tea && tea.price === 25 && coffee && coffee.price === 30);
    const now = istMinutesNow();
    const seedById = Object.fromEntries(seed.dishes.map(d => [d.id, d]));
    const consistent = menu.every(d => {
      const exp = availabilityFor(seedById[d.id], now);
      return d.available === exp.available && d.availabilityLabel === exp.label;
    });
    check('menu: availability flags match server time in IST', consistent);

    /* ---- saved addresses (Zomato style address book) ---- */
    async function reqA(method, p, body, token) {
      const res = await fetch(BASE + p, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { 'x-desi-token': token } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
      let data = {}; try { data = await res.json(); } catch (e) {}
      return { status: res.status, data };
    }
    const listNoAuth = await reqA('GET', '/api/auth/addresses');
    check('addresses: unauthenticated list is rejected', listNoAuth.status === 401, String(listNoAuth.status));
    const addOther = await reqA('POST', '/api/auth/addresses', {
      label: 'Home', area: 'Sunrise PG, Law Gate', address: 'Sunrise PG, Law Gate, Phagwara, Room 12',
      lat: 31.2524, lng: 75.6957, contact: 'other', receiverName: 'Ravi Kumar', receiverPhone: '9812345671'
    }, custToken);
    check('addresses: add with someone else as contact is created',
      addOther.status === 201 && !!addOther.data.address && addOther.data.address.label === 'Home' && addOther.data.address.receiverName === 'Ravi Kumar',
      JSON.stringify(addOther));
    const addrId = addOther.data.address && addOther.data.address.id;
    const list1 = await reqA('GET', '/api/auth/addresses', null, custToken);
    check('addresses: list shows the saved address',
      list1.status === 200 && Array.isArray(list1.data.addresses) && list1.data.addresses.length === 1 && list1.data.addresses[0].id === addrId,
      JSON.stringify(list1.data));
    const sel = await reqA('POST', '/api/auth/addresses/' + addrId + '/select', null, custToken);
    check('addresses: select returns the profile with the saved area',
      sel.status === 200 && !!sel.data.customer && sel.data.customer.area === 'Sunrise PG, Law Gate', JSON.stringify(sel.data));
    const meAfter = await reqA('GET', '/api/auth/me', null, custToken);
    check('addresses: profile area matches after select and me carries the list',
      meAfter.status === 200 && meAfter.data.customer.area === 'Sunrise PG, Law Gate' &&
      Array.isArray(meAfter.data.customer.addresses) && meAfter.data.customer.addresses.length === 1,
      JSON.stringify(meAfter.data.customer || {}));
    const addSelf = await reqA('POST', '/api/auth/addresses', {
      label: 'Work', area: 'LPU Campus', address: 'LPU Campus, Phagwara', contact: 'self'
    }, custToken);
    check('addresses: add with myself as contact is created',
      addSelf.status === 201 && !!addSelf.data.address && addSelf.data.address.contact === 'self', JSON.stringify(addSelf));
    const list2 = await reqA('GET', '/api/auth/addresses', null, custToken);
    check('addresses: list grows to two', list2.status === 200 && list2.data.addresses.length === 2, JSON.stringify(list2.data));
    const del = await reqA('DELETE', '/api/auth/addresses/' + addrId, null, custToken);
    check('addresses: delete answers ok', del.status === 200 && del.data.ok === true, JSON.stringify(del));
    const list3 = await reqA('GET', '/api/auth/addresses', null, custToken);
    check('addresses: list shrinks after delete', list3.status === 200 && list3.data.addresses.length === 1, JSON.stringify(list3.data));
    const badPhone = await reqA('POST', '/api/auth/addresses', {
      label: 'Other', area: 'Somewhere', address: 'Somewhere else', contact: 'other', receiverName: 'Ravi Kumar', receiverPhone: '12345'
    }, custToken);
    check('addresses: someone else without a 10 digit phone is refused', badPhone.status === 400, JSON.stringify(badPhone));
    const noArea = await reqA('POST', '/api/auth/addresses', { label: 'Home', address: 'No area on this one', contact: 'self' }, custToken);
    check('addresses: a missing area is refused', noArea.status === 400, JSON.stringify(noArea));
    const places = await reqA('GET', '/api/places/search?q=' + encodeURIComponent('Law Gate Phagwara'));
    check('places: search answers with a results array',
      places.status === 200 && Array.isArray(places.data.results), JSON.stringify(places.data).slice(0, 160));

    /* ---- locked dish order refused ---- */
    const locked = menu.find(d => !d.available);
    check('menu: at least one dish is locked right now', !!locked, 'now=' + now);
    if (locked) {
      const r = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: locked.id, qty: 1 }], packing: { type: 'none' } });
      check('order: locked dish refused with 400', r.status === 400 && String(r.data.error || '').includes(locked.name), JSON.stringify(r));
    }

    /* ---- valid order, polythene packing, inventory deduction ---- */
    const invBefore = (await req('GET', '/api/staff/inventory', null, '2345')).data.ingredients;
    const stockBefore = Object.fromEntries(invBefore.map(i => [i.id, i.stock]));
    const openDish = menu.find(d => d.available && seedById[d.id].recipe.length >= 3);
    check('setup: an orderable dish with a recipe exists', !!openDish);
    const r1 = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 2 }], packing: { type: 'polythene' } });
    check('order: valid order accepted', r1.status === 201, JSON.stringify(r1));
    const o1 = r1.data.order;
    const pay1 = await payDemo(o1.id);
    check('order: demo payment settles the order', pay1.status === 200 && pay1.data.order.paymentStatus === 'paid' && pay1.data.order.status === 'Placed', JSON.stringify(pay1));
    check('order: polythene packing is Rs 5 flat', o1 && o1.packingCharge === 5, o1 && String(o1.packingCharge));
    check('order: total equals items plus packing, delivery free',
      o1 && o1.total === o1.itemsTotal + 5 && o1.deliveryCharge === 0 && o1.itemsTotal === openDish.price * 2,
      o1 && JSON.stringify({ total: o1.total, items: o1.itemsTotal }));
    const invAfter = (await req('GET', '/api/staff/inventory', null, '2345')).data.ingredients;
    const stockAfter = Object.fromEntries(invAfter.map(i => [i.id, i.stock]));
    const recipe = seedById[openDish.id].recipe;
    const deducted = recipe.every(r => stockAfter[r.ing] === stockBefore[r.ing] - r.qty * 2);
    check('inventory: stock deducted exactly per recipe times qty', deducted,
      JSON.stringify(recipe.map(r => ({ ing: r.ing, before: stockBefore[r.ing], after: stockAfter[r.ing], want: r.qty * 2 }))));

    /* ---- plates packing maths ---- */
    const r2 = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'plates', plates: 3 } });
    const o2 = r2.data.order;
    check('order: plates packing is Rs 20 times plate count', r2.status === 201 && o2.packingCharge === 60 && o2.total === openDish.price + 60, JSON.stringify(r2.data));
    await payDemo(o2.id);
    const rBad = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'plates', plates: 11 } });
    check('order: plates above 10 refused', rBad.status === 400, JSON.stringify(rBad));

    /* ---- consumption today per dish ---- */
    const inv = (await req('GET', '/api/staff/inventory', null, '1234')).data;
    const cons = inv.consumptionToday.find(c => c.dishId === openDish.id);
    check('inventory: consumption today records the dish qty', !!cons && cons.qty === 3, JSON.stringify(inv.consumptionToday));
    check('inventory: consumption usage matches recipe times 3',
      !!cons && recipe.every(r => { const u = cons.usage.find(x => x.ingredient === r.ing); return u && u.qty === r.qty * 3; }),
      cons && JSON.stringify(cons.usage));

    /* ---- per-item packing ---- */
    const r4 = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'peritem', platesItems: [openDish.id] } });
    const o4 = r4.data.order;
    check('order: per-item plates packing is Rs 10 normal plus Rs 20 for the item', r4.status === 201 && o4.packingCharge === 30 && o4.total === openDish.price + 30, JSON.stringify(r4.data));
    check('order: per-item packing marks the item for plates', !!(o4.items && o4.items[0] && o4.items[0].packing === 'plates'), JSON.stringify(o4.items));
    await payDemo(o4.id);
    const r5 = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'peritem', platesItems: [] } });
    const o5 = r5.data.order;
    check('order: per-item packing with no plates items is just the normal Rs 10', r5.status === 201 && o5.packingCharge === 10 && o5.total === openDish.price + 10, JSON.stringify(r5.data));
    await payDemo(o5.id);

    /* ---- staff auth and permissions ---- */
    const noPin = await req('GET', '/api/staff/orders');
    check('staff: no PIN gives 401', noPin.status === 401, String(noPin.status));
    const kitchenEdit = await req('PATCH', '/api/staff/dishes/' + openDish.id, { start: '00:00', end: '23:59' }, '2345');
    check('staff: kitchen PIN cannot edit menu timings', kitchenEdit.status === 403, String(kitchenEdit.status));

    /* ---- status flow ---- */
    const acc = await req('PATCH', '/api/staff/orders/' + o1.id, { status: 'Accepted' }, '2345');
    check('staff: order advances Placed to Accepted', acc.status === 200 && acc.data.order.status === 'Accepted', JSON.stringify(acc));
    const adv = await req('PATCH', '/api/staff/orders/' + o1.id, { status: 'Preparing' }, '2345');
    check('staff: order advances Accepted to Preparing', adv.status === 200 && adv.data.order.status === 'Preparing', JSON.stringify(adv));
    const skip = await req('PATCH', '/api/staff/orders/' + o1.id, { status: 'Delivered' }, '2345');
    check('staff: skipping a status step is refused', skip.status === 400, JSON.stringify(skip));

    /* ---- owner edits a dish window, guest menu follows ---- */
    const target = menu.find(d => d.id !== openDish.id) || openDish;
    const orig = seedById[target.id];
    const edit = await req('PATCH', '/api/staff/dishes/' + target.id, { start: '00:00', end: '23:59', on: orig.on }, '1234');
    check('staff: owner can edit dish timings', edit.status === 200 && edit.data.dish.start === 0 && edit.data.dish.end === 1439, JSON.stringify(edit));
    const menu2 = (await req('GET', '/api/menu')).data.dishes;
    const changed = menu2.find(d => d.id === target.id);
    check('menu: edited dish now shows all day window', changed && changed.windowLabel === '12:00 AM to 11:59 PM' && changed.available === true, changed && changed.windowLabel);
    const restore = await req('PATCH', '/api/staff/dishes/' + target.id,
      { start: String(Math.floor(orig.start / 60)).padStart(2, '0') + ':' + String(orig.start % 60).padStart(2, '0'),
        end: String(Math.floor(orig.end / 60)).padStart(2, '0') + ':' + String(orig.end % 60).padStart(2, '0'), on: orig.on }, '1234');
    check('staff: owner restores the original window', restore.status === 200 && restore.data.dish.start === orig.start && restore.data.dish.end === orig.end, JSON.stringify(restore.data));

    /* ---- add stock: kitchen and owner both, the kitchen side
     * has the add option too ---- */
    const ingId = recipe[0].ing;
    const before2 = (await req('GET', '/api/staff/inventory', null, '2345')).data.ingredients.find(i => i.id === ingId).stock;
    const addKitchen = await req('POST', '/api/staff/inventory/' + ingId + '/add', { qty: 500 }, '2345');
    check('inventory: kitchen PIN can add stock', addKitchen.status === 200 && addKitchen.data.ingredient.stock === before2 + 500, JSON.stringify(addKitchen.data));
    const addRes = await req('POST', '/api/staff/inventory/' + ingId + '/add', { qty: 500 }, '1234');
    check('inventory: owner add stock increases the balance', addRes.status === 200 && addRes.data.ingredient.stock === before2 + 1000, JSON.stringify(addRes.data));

    /* ---- low stock threshold: owner only ---- */
    const thrKitchen = await req('PATCH', '/api/staff/inventory/' + ingId + '/threshold', { lowAt: 5 }, '2345');
    check('inventory: kitchen PIN cannot change stock levels', thrKitchen.status === 403, String(thrKitchen.status));
    const thr = await req('PATCH', '/api/staff/inventory/' + ingId + '/threshold', { lowAt: 99999 }, '1234');
    check('inventory: owner sets a low stock level', thr.status === 200 && thr.data.ingredient.lowAt === 99999 && thr.data.ingredient.lowStock === true, JSON.stringify(thr.data));

    /* ---- settings: public read, kitchen refused, owner saves ---- */
    const pubSettings = await req('GET', '/api/settings');
    check('settings: public read shows seeded packing prices', pubSettings.status === 200 && pubSettings.data.settings.packing.polythene === 5 && pubSettings.data.settings.packing.platesPerPlate === 20, JSON.stringify(pubSettings.data));
    check('settings: public read keeps the delivery number private', !JSON.stringify(pubSettings.data).includes('deliveryPerson'));
    const kitchenSettingsGet = await req('GET', '/api/staff/settings', null, '2345');
    check('settings: kitchen PIN cannot read settings', kitchenSettingsGet.status === 403, String(kitchenSettingsGet.status));
    const kitchenSettings = await req('PUT', '/api/staff/settings', { outletName: 'Nope' }, '2345');
    check('settings: kitchen PIN cannot save settings', kitchenSettings.status === 403, String(kitchenSettings.status));
    const badNum = await req('PUT', '/api/staff/settings', { deliveryPerson: { name: 'Test Rider', whatsapp: '12345' } }, '1234');
    check('settings: a short WhatsApp number is refused', badNum.status === 400, JSON.stringify(badNum));
    const saveSettings = await req('PUT', '/api/staff/settings',
      { deliveryPerson: { name: 'Test Rider', whatsapp: '9876543210' }, packing: { polythene: 9, platesPerPlate: 20 } }, '1234');
    check('settings: owner saves delivery person and packing price',
      saveSettings.status === 200 && saveSettings.data.settings.deliveryPerson.whatsapp === '9876543210' && saveSettings.data.settings.packing.polythene === 9,
      JSON.stringify(saveSettings.data));
    check('settings: a single saved delivery person becomes a one person team',
      Array.isArray(saveSettings.data.settings.deliveryTeam) && saveSettings.data.settings.deliveryTeam.length === 1 && saveSettings.data.settings.deliveryTeam[0].whatsapp === '9876543210',
      JSON.stringify(saveSettings.data.settings.deliveryTeam));

    /* ---- whatsapp link on staff order cards follows the settings ---- */
    const ordersNow = (await req('GET', '/api/staff/orders', null, '2345')).data;
    const firstOrder = ordersNow.orders[0];
    check('whatsapp: order link points at the saved delivery number',
      !!firstOrder && firstOrder.whatsappUrl.startsWith('https://wa.me/919876543210?text='), firstOrder && firstOrder.whatsappUrl.slice(0, 70));
    const decoded = decodeURIComponent((firstOrder.whatsappUrl.split('?text=')[1] || ''));
    check('whatsapp: link message carries only order, customer, mobile, area and address',
      decoded.includes('New delivery order ' + firstOrder.id) && decoded.includes('Customer: ' + firstOrder.customer.name) &&
      decoded.includes('Mobile: ' + firstOrder.customer.phone) && decoded.includes('PG or area: ' + firstOrder.customer.area) &&
      decoded.includes('Address: ' + firstOrder.customer.address) &&
      !decoded.includes('Packing:') && !decoded.includes('Total:') && !decoded.includes(firstOrder.items[0].name),
      decoded.slice(0, 220));

    /* ---- edited packing price lands on a new bill ---- */
    const r3 = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'polythene' } });
    check('settings: edited polythene price is charged on a new order', r3.status === 201 && r3.data.order.packingCharge === 9, JSON.stringify(r3.data));
    await payDemo(r3.data.order.id);
    const restoreSettings = await req('PUT', '/api/staff/settings', { packing: { polythene: 5, platesPerPlate: 20 } }, '1234');
    check('settings: owner restores the packing prices', restoreSettings.status === 200 && restoreSettings.data.settings.packing.polythene === 5, JSON.stringify(restoreSettings.data));

    /* ---- customer order tracking ---- */
    const trackOk = await req('GET', '/api/track?order=' + o1.id + '&phone=9876543210');
    check('track: order number plus mobile returns the live status', trackOk.status === 200 && trackOk.data.order.status === 'Preparing', JSON.stringify(trackOk.data));
    const trackBad = await req('GET', '/api/track?order=' + o1.id + '&phone=9000000001');
    check('track: a wrong mobile number is not found', trackBad.status === 404, String(trackBad.status));

    /* ---- rider live location ---- */
    const { haversineMeters } = require(path.join(APP, 'server.js'));
    const oneKm = haversineMeters(31.255, 75.705, 31.264, 75.705);
    check('rider unit: haversine reads about 1 km for 0.009 degrees of latitude', oneKm > 950 && oneKm < 1050, String(oneKm));
    const locEarly = await req('POST', '/api/staff/orders/' + o1.id + '/location', { lat: 31.255, lng: 75.705 }, '2345');
    check('rider: location post is refused before the order goes out', locEarly.status === 400, String(locEarly.status));
    const locNoPin = await req('POST', '/api/staff/orders/' + o1.id + '/location', { lat: 31.255, lng: 75.705 });
    check('rider: location post needs a staff PIN', locNoPin.status === 401, String(locNoPin.status));
    const rLoc = await req('POST', '/api/orders', {
      customer: { ...CUSTOMER, lat: 31.2640, lng: 75.7050 },
      items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'none' }
    });
    check('rider: an order can carry the customer delivery point', rLoc.status === 201 && rLoc.data.order.customer.lat === 31.264, JSON.stringify(rLoc.data).slice(0, 160));
    const oLoc = rLoc.data.order;
    await payDemo(oLoc.id);
    await req('PATCH', '/api/staff/orders/' + oLoc.id, { status: 'Accepted' }, '2345');
    await req('PATCH', '/api/staff/orders/' + oLoc.id, { status: 'Preparing' }, '2345');
    const advReady = await req('PATCH', '/api/staff/orders/' + oLoc.id, { status: 'Ready' }, '2345');
    check('rider: the order passes through Ready before pickup', advReady.status === 200 && advReady.data.order.status === 'Ready', JSON.stringify(advReady.data));
    const trackReady = await req('GET', '/api/track?order=' + oLoc.id + '&phone=9876543210');
    check('rider: track says Ready while the food waits for pickup', trackReady.status === 200 && trackReady.data.order.statusLabel === 'Ready', JSON.stringify(trackReady.data.order || {}));
    await req('PATCH', '/api/staff/orders/' + oLoc.id, { status: 'Out for delivery', deliveryPerson: 'Test Rider' }, '2345');
    const trackWaiting = await req('GET', '/api/track?order=' + oLoc.id + '&phone=9876543210');
    check('rider: track shows waiting before the rider shares',
      trackWaiting.status === 200 && trackWaiting.data.order.rider && trackWaiting.data.order.rider.sharing === false,
      JSON.stringify(trackWaiting.data.order.rider));
    const locBad = await req('POST', '/api/staff/orders/' + oLoc.id + '/location', { lat: 131, lng: 75.705 }, '2345');
    check('rider: an impossible position is refused', locBad.status === 400, String(locBad.status));
    const locOk = await req('POST', '/api/staff/orders/' + oLoc.id + '/location', { lat: 31.2550, lng: 75.7050 }, '2345');
    check('rider: a live position is accepted while out for delivery', locOk.status === 200 && locOk.data.rider.lat === 31.255, JSON.stringify(locOk.data));
    const trackLive = await req('GET', '/api/track?order=' + oLoc.id + '&phone=9876543210');
    const rd = trackLive.data.order.rider;
    check('rider: track shows the rider live with a distance near 1 km and on the way stage',
      trackLive.status === 200 && rd && rd.sharing === true && rd.distanceMeters > 950 && rd.distanceMeters < 1050 && rd.stage === 'on_the_way',
      JSON.stringify(rd));
    check('rider: track carries the rider position and the customer point for the live map',
      rd && rd.lat === 31.255 && rd.lng === 75.705 && trackLive.data.order.point && trackLive.data.order.point.lat === 31.264,
      JSON.stringify(trackLive.data.order));
    const locNear = await req('POST', '/api/staff/orders/' + oLoc.id + '/location', { lat: 31.2636, lng: 75.7050 }, '2345');
    const trackNear = await req('GET', '/api/track?order=' + oLoc.id + '&phone=9876543210');
    check('rider: a close position reads as the reached stage',
      locNear.status === 200 && trackNear.data.order.rider.stage === 'reached' && trackNear.data.order.rider.distanceMeters <= 100,
      JSON.stringify(trackNear.data.order.rider));
    await req('PATCH', '/api/staff/orders/' + oLoc.id, { status: 'Delivered' }, '2345');
    const trackDone = await req('GET', '/api/track?order=' + oLoc.id + '&phone=9876543210');
    check('rider: delivery clears the rider view', trackDone.status === 200 && trackDone.data.order.rider === null, JSON.stringify(trackDone.data.order));
    const locLate = await req('POST', '/api/staff/orders/' + oLoc.id + '/location', { lat: 31.255, lng: 75.705 }, '2345');
    check('rider: location post is refused after delivery', locLate.status === 400, String(locLate.status));

    /* ---- road route for the live track ---- */
    const route = await req('GET', '/api/route?from_lat=31.2550&from_lng=75.7050&to_lat=31.2640&to_lng=75.7050');
    check('route: the road path answers with a drawable way',
      route.status === 200 && route.data && Array.isArray(route.data.points) && route.data.points.length >= 2 &&
      (route.data.fallback === true || (route.data.fallback === false && route.data.points.length > 2 && route.data.durationSeconds > 0 && route.data.distanceMeters > 900)),
      JSON.stringify(route.data).slice(0, 200));
    const routeBad = await req('GET', '/api/route?from_lat=31.2550');
    check('route: a missing point is refused', routeBad.status === 400, String(routeBad.status));

    /* ---- owner dashboard ---- */
    const dashKitchen = await req('GET', '/api/staff/dashboard', null, '2345');
    check('dashboard: kitchen PIN is refused', dashKitchen.status === 403, String(dashKitchen.status));
    const dash = (await req('GET', '/api/staff/dashboard', null, '1234')).data;
    const allOrders = (await req('GET', '/api/staff/orders', null, '1234')).data.orders;
    const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Calcutta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const todays = allOrders.filter(o => o.placedDate === todayKey);
    check('dashboard: order count and sales match today orders',
      dash.ordersToday === todays.length && dash.salesToday === todays.reduce((s, o) => s + o.total, 0),
      JSON.stringify({ dashOrders: dash.ordersToday, n: todays.length, dashSales: dash.salesToday }));
    check('dashboard: status counts add up to today orders',
      Object.values(dash.byStatus).reduce((a, b) => a + b, 0) === todays.length, JSON.stringify(dash.byStatus));
    check('dashboard: low stock list follows the thresholds',
      Array.isArray(dash.lowStock) && dash.lowStock.some(i => i.id === ingId), JSON.stringify(dash.lowStock));
    check('dashboard: period report carries day, week, month and year buckets',
      !!dash.periods && dash.periods.day.length === 24 && dash.periods.week.length === 7 &&
      dash.periods.month.length === 30 && dash.periods.year.length === 12 &&
      dash.periods.week.reduce((s, b) => s + b.sales, 0) >= dash.salesToday,
      JSON.stringify(dash.periods && dash.periods.week));
    check('dashboard: average bill and live orders are sane',
      Number.isInteger(dash.averageBill) && dash.averageBill > 0 && dash.averageBill <= dash.salesToday &&
      Number.isInteger(dash.liveOrders) && dash.liveOrders >= 0,
      JSON.stringify({ averageBill: dash.averageBill, liveOrders: dash.liveOrders }));
    check('dashboard: top dishes and recent orders ride along',
      Array.isArray(dash.topDishes.all) && dash.topDishes.all.length >= 1 && dash.topDishes.all[0].qty >= 1 &&
      Array.isArray(dash.recentOrders) && dash.recentOrders.length >= 1 && dash.recentOrders[0].id === todays[0].id,
      JSON.stringify({ top: dash.topDishes && dash.topDishes.all, recent: dash.recentOrders }));

    /* ---- decline a new order (kitchen cancel) ---- */
    const rC = await req('POST', '/api/orders', { customer: CUSTOMER, items: [{ dishId: openDish.id, qty: 1 }], packing: { type: 'polythene' } });
    const oCancel = rC.data.order;
    await payDemo(oCancel.id);
    const dashBefore = (await req('GET', '/api/staff/dashboard', null, '1234')).data;
    const cxl = await req('POST', '/api/staff/orders/' + oCancel.id + '/cancel', { reason: 'Item finished for today' }, '2345');
    check('cancel: kitchen can decline a new order with a reason',
      cxl.status === 200 && cxl.data.order.status === 'Cancelled' && cxl.data.order.cancelReason === 'Item finished for today',
      JSON.stringify(cxl.data).slice(0, 200));
    const trackC = await req('GET', '/api/track?order=' + oCancel.id + '&phone=9876543210');
    check('cancel: the customer track shows Cancelled with the reason',
      trackC.status === 200 && trackC.data.order.status === 'Cancelled' && trackC.data.order.cancelReason === 'Item finished for today',
      JSON.stringify(trackC.data.order));
    const advC = await req('PATCH', '/api/staff/orders/' + oCancel.id, { status: 'Accepted' }, '2345');
    check('cancel: a cancelled order cannot be advanced', advC.status === 400, String(advC.status));
    const cxlAgain = await req('POST', '/api/staff/orders/' + oCancel.id + '/cancel', {}, '2345');
    check('cancel: a cancelled order cannot be declined twice', cxlAgain.status === 400, String(cxlAgain.status));
    const dashAfter = (await req('GET', '/api/staff/dashboard', null, '1234')).data;
    check('cancel: the declined order stops counting as a sale but stays in today orders',
      dashAfter.salesToday === dashBefore.salesToday - oCancel.total &&
      dashAfter.ordersToday === dashBefore.ordersToday &&
      dashAfter.byStatus['Cancelled'] === (dashBefore.byStatus['Cancelled'] || 0) + 1,
      JSON.stringify({ before: dashBefore.salesToday, after: dashAfter.salesToday, total: oCancel.total }));

    /* ---- persistence snapshot written ---- */
    check('persistence: state file snapshot exists', fs.existsSync(STATE) && JSON.parse(fs.readFileSync(STATE, 'utf8')).orders.length >= 2);
    check('persistence: settings ride along in the snapshot',
      JSON.parse(fs.readFileSync(STATE, 'utf8')).settings.deliveryPerson.whatsapp === '9876543210');
  } finally {
    child.kill('SIGTERM');
  }
  console.log('\nAPI tests: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error('ERROR', e); process.exit(1); });
