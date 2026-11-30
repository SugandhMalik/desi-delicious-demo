'use strict';
/* Desi And Delicious guest ordering page.
 * Details are asked once and kept on this phone. The menu, with its
 * live availability, always comes from the server, which judges the
 * dish time windows in IST. */
const CATEGORY_ORDER = ['South Indian', 'Evening Thali', 'All Day', 'Breads', 'Drinks'];
let dishes = [];
const cart = new Map(); // dishId -> qty
let customer = null;
let lastOrderId = null;
/* Packing prices and the delivery numbers come from the outlet
 * settings on the server. These defaults match the seeded settings
 * and are replaced as soon as the settings load. */
let packingPrices = { polythene: 5, platesPerPlate: 20 };
try { customer = JSON.parse(localStorage.getItem('desiCustomer') || 'null'); } catch (e) { customer = null; }

const $ = id => document.getElementById(id);
const rs = n => 'Rs ' + n;

function dishById(id) { return dishes.find(d => d.id === id) || null; }

/* ---------- details ---------- */
/* Optional delivery point for live rider tracking. Captured only
 * when the customer taps the location button; never required. */
let pendingLoc = null;
function hasLoc(c) { return c && typeof c.lat === 'number' && typeof c.lng === 'number'; }
function captureLocation(statusEl, after) {
  if (!navigator.geolocation) { statusEl.textContent = 'This phone cannot share its location.'; return; }
  statusEl.textContent = 'Getting your location, please allow it on the prompt.';
  navigator.geolocation.getCurrentPosition(
    pos => {
      pendingLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      statusEl.textContent = 'Location saved. You can follow your rider live once your order leaves.';
      if (after) after(pendingLoc);
    },
    () => { statusEl.textContent = 'Location was not shared. Your order still works fully without it.'; },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
  );
}
$('locBtn').addEventListener('click', () => captureLocation($('locStatus')));
$('locBtnSaved').addEventListener('click', () => captureLocation($('locStatusSaved'), loc => {
  customer = { ...customer, lat: loc.lat, lng: loc.lng };
  localStorage.setItem('desiCustomer', JSON.stringify(customer));
  showDetailsState();
}));
function showDetailsState() {
  if (customer && customer.name) {
    $('detailsForm').classList.add('hidden');
    $('detailsSaved').classList.remove('hidden');
    $('deliverToText').innerHTML =
      'Delivering to <strong>' + escapeHtml(customer.name) + '</strong>, ' + escapeHtml(customer.area) +
      '<br>' + escapeHtml(customer.address) + '<br>Mobile: ' + escapeHtml(customer.phone) +
      (hasLoc(customer) ? '<br>Live tracking point: saved on this phone' : '<br>Live tracking point: not saved yet');
    $('locStatusSaved').textContent = hasLoc(customer)
      ? 'Your rider can be followed live to this point.'
      : 'Optional. Save your location to follow your rider live.';
  } else {
    $('detailsForm').classList.remove('hidden');
    $('detailsSaved').classList.add('hidden');
  }
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
$('saveDetailsBtn').addEventListener('click', () => {
  const name = $('fName').value.trim();
  const phone = $('fPhone').value.replace(/\D/g, '');
  const area = $('fArea').value.trim();
  const address = $('fAddress').value.trim();
  if (!name) { $('detailsError').textContent = 'Please add your name.'; return; }
  if (phone.length < 10) { $('detailsError').textContent = 'Please add a valid 10 digit mobile number.'; return; }
  if (!area) { $('detailsError').textContent = 'Please add your PG or area name.'; return; }
  if (!address) { $('detailsError').textContent = 'Please add your full delivery address.'; return; }
  $('detailsError').textContent = '';
  customer = { name, phone, area, address };
  if (pendingLoc) { customer.lat = pendingLoc.lat; customer.lng = pendingLoc.lng; }
  localStorage.setItem('desiCustomer', JSON.stringify(customer));
  showDetailsState();
  document.querySelector('.cat-title')?.scrollIntoView({ behavior: 'smooth' });
});
$('editDetailsBtn').addEventListener('click', () => {
  $('fName').value = customer.name; $('fPhone').value = customer.phone;
  $('fArea').value = customer.area; $('fAddress').value = customer.address;
  pendingLoc = hasLoc(customer) ? { lat: customer.lat, lng: customer.lng } : null;
  if (pendingLoc) $('locStatus').textContent = 'Location saved. You can follow your rider live once your order leaves.';
  $('detailsForm').classList.remove('hidden');
  $('detailsSaved').classList.add('hidden');
});

/* ---------- menu ---------- */
async function loadMenu() {
  const res = await fetch('/api/menu');
  const data = await res.json();
  dishes = data.dishes;
  $('nowTime').textContent = 'Current time: ' + data.nowIST + '.';
  renderMenu();
}
function renderMenu() {
  const host = $('menu');
  host.innerHTML = '';
  for (const cat of CATEGORY_ORDER) {
    const list = dishes.filter(d => d.category === cat);
    if (!list.length) continue;
    const title = document.createElement('h2');
    title.className = 'cat-title';
    title.textContent = cat;
    host.appendChild(title);
    const win = document.createElement('p');
    win.className = 'cat-window';
    win.textContent = 'Served ' + list[0].windowLabel;
    host.appendChild(win);
    const grid = document.createElement('div');
    grid.className = 'dish-grid';
    for (const d of list) grid.appendChild(dishCard(d));
    host.appendChild(grid);
  }
  updateCartBar();
}
function dishCard(d) {
  const card = document.createElement('article');
  card.className = 'dish-card' + (d.available ? '' : ' locked');
  const top = d.img
    ? '<img class="dish-photo" src="/assets/dishes/' + d.img + '" alt="' + escapeHtml(d.name) + '">'
    : '<div class="dish-tile">' + escapeHtml(d.name.charAt(0)) + '</div>';
  const qty = cart.get(d.id) || 0;
  let action;
  if (!d.available) action = '<button class="btn-add" disabled>Opens later</button>';
  else if (qty === 0) action = '<button class="btn-add" data-add="' + d.id + '">Add</button>';
  else action = '<div class="stepper"><button data-dec="' + d.id + '">−</button><span>' + qty + '</span><button data-inc="' + d.id + '">+</button></div>';
  card.innerHTML =
    top +
    '<div class="dish-body">' +
      '<div class="dish-name"><span class="vegdot"><span></span></span>' + escapeHtml(d.name) + '</div>' +
      '<div class="dish-window">' + d.windowLabel + '</div>' +
      '<div class="avail ' + (d.available ? 'open' : 'locked') + '">' + d.availabilityLabel + '</div>' +
      '<div class="dish-foot"><span class="dish-price">' + rs(d.price) + '</span>' + action + '</div>' +
    '</div>';
  return card;
}
document.addEventListener('click', e => {
  const add = e.target.closest('[data-add]');
  const inc = e.target.closest('[data-inc]');
  const dec = e.target.closest('[data-dec]');
  if (add) { cart.set(add.dataset.add, 1); renderMenu(); }
  if (inc) { cart.set(inc.dataset.inc, Math.min(20, (cart.get(inc.dataset.inc) || 0) + 1)); renderMenu(); }
  if (dec) {
    const q = (cart.get(dec.dataset.dec) || 0) - 1;
    if (q <= 0) cart.delete(dec.dataset.dec); else cart.set(dec.dataset.dec, q);
    renderMenu();
  }
});

/* ---------- cart and checkout ---------- */
function cartEntries() {
  const out = [];
  for (const [id, qty] of cart) { const d = dishById(id); if (d) out.push({ dish: d, qty }); }
  return out;
}
function itemsTotal() { return cartEntries().reduce((s, e) => s + e.dish.price * e.qty, 0); }
function updateCartBar() {
  const entries = cartEntries();
  const count = entries.reduce((s, e) => s + e.qty, 0);
  if (!count) { $('cartBar').classList.add('hidden'); return; }
  $('cartBar').classList.remove('hidden');
  $('cartCount').textContent = count + (count === 1 ? ' item' : ' items');
  $('cartTotal').textContent = rs(itemsTotal());
}

let plates = 1;
function packingChoice() {
  const el = document.querySelector('input[name="packing"]:checked');
  return el ? el.value : 'none';
}
function defaultPlates() {
  const thaliQty = cartEntries().filter(e => e.dish.category === 'Evening Thali').reduce((s, e) => s + e.qty, 0);
  return Math.max(1, Math.min(10, thaliQty || 1));
}
function packingCharge() {
  const t = packingChoice();
  if (t === 'polythene') return packingPrices.polythene;
  if (t === 'plates') return packingPrices.platesPerPlate * plates;
  return 0;
}
function renderCheckout() {
  const host = $('checkoutLines');
  host.innerHTML = '';
  for (const e of cartEntries()) {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = '<span>' + escapeHtml(e.dish.name) + ' <small>× ' + e.qty + '</small></span><span>' + rs(e.dish.price * e.qty) + '</span>';
    host.appendChild(row);
  }
  renderBill();
}
function renderBill() {
  const items = itemsTotal();
  const pack = packingCharge();
  const t = packingChoice();
  const packName = t === 'polythene' ? 'Polythene packing' : t === 'plates' ? 'Plates (' + plates + ' × Rs ' + packingPrices.platesPerPlate + ')' : 'No packing needed';
  $('billBox').innerHTML =
    '<div class="line-row"><span>Items total</span><span>' + rs(items) + '</span></div>' +
    '<div class="line-row"><span>' + packName + '</span><span>' + rs(pack) + '</span></div>' +
    '<div class="line-row"><span>Delivery</span><span class="free-tag">Free</span></div>' +
    '<div class="line-row bill-total"><span>Total</span><span>' + rs(items + pack) + '</span></div>';
}
$('viewCartBtn').addEventListener('click', () => {
  if (!customer) {
    $('detailsError').textContent = 'Please save your delivery details first.';
    $('detailsCard').scrollIntoView({ behavior: 'smooth' });
    return;
  }
  plates = defaultPlates();
  $('plateCount').textContent = plates;
  $('orderError').textContent = '';
  renderCheckout();
  $('checkoutModal').classList.remove('hidden');
});
$('closeCheckoutBtn').addEventListener('click', () => $('checkoutModal').classList.add('hidden'));
document.querySelectorAll('input[name="packing"]').forEach(r => r.addEventListener('change', () => {
  $('platesRow').classList.toggle('hidden', packingChoice() !== 'plates');
  if (packingChoice() === 'plates') { plates = defaultPlates(); $('plateCount').textContent = plates; }
  renderBill();
}));
$('plateMinus').addEventListener('click', () => { plates = Math.max(1, plates - 1); $('plateCount').textContent = plates; renderBill(); });
$('platePlus').addEventListener('click', () => { plates = Math.min(10, plates + 1); $('plateCount').textContent = plates; renderBill(); });

$('placeOrderBtn').addEventListener('click', async () => {
  const entries = cartEntries();
  if (!entries.length) { $('orderError').textContent = 'Your cart is empty.'; return; }
  const payload = {
    customer,
    items: entries.map(e => ({ dishId: e.dish.id, qty: e.qty })),
    packing: { type: packingChoice(), plates }
  };
  $('placeOrderBtn').disabled = true;
  try {
    const res = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await res.json();
    if (!res.ok) { $('orderError').textContent = data.error || 'Could not place the order.'; return; }
    cart.clear();
    updateCartBar();
    renderMenu();
    $('checkoutModal').classList.add('hidden');
    lastOrderId = data.order.id;
    $('successText').textContent = 'Order number ' + data.order.id + '. Total ' + rs(data.order.total) + ', payable on delivery. Status: Placed.';
    $('successModal').classList.remove('hidden');
  } catch (e) {
    $('orderError').textContent = 'Could not reach the outlet. Please try again.';
  } finally {
    $('placeOrderBtn').disabled = false;
  }
});
$('successDoneBtn').addEventListener('click', () => $('successModal').classList.add('hidden'));
$('successTrackBtn').addEventListener('click', () => {
  $('successModal').classList.add('hidden');
  if (lastOrderId) $('tOrder').value = lastOrderId;
  if (customer && customer.phone) $('tPhone').value = customer.phone;
  $('trackCard').scrollIntoView({ behavior: 'smooth' });
  trackOrder();
});

/* ---------- outlet settings ---------- */
async function loadSettings() {
  const res = await fetch('/api/settings');
  const data = await res.json();
  const s = data.settings;
  if (!s) return;
  if (s.packing) packingPrices = { polythene: s.packing.polythene, platesPerPlate: s.packing.platesPerPlate };
  if (Array.isArray(s.deliveryPhones) && s.deliveryPhones.length) {
    $('deliveryLine').innerHTML = 'Home delivery ' + s.deliveryPhones.map(p => '<strong>' + escapeHtml(p) + '</strong>').join(' &#8226; ');
  }
  if (s.tagline) document.querySelector('.tagline').textContent = s.tagline;
  if (s.mealsLine) document.querySelector('.brand-meals').textContent = s.mealsLine;
  if (s.locationLine) document.querySelector('.hero-eyebrow').textContent = s.locationLine;
  $('packPolyPrice').textContent = 'Rs ' + packingPrices.polythene + ' per order';
  $('packPlatesPrice').textContent = 'Rs ' + packingPrices.platesPerPlate + ' per plate';
}

/* ---------- track your order ---------- */
const TRACK_FLOW = ['Placed', 'Preparing', 'Out for delivery', 'Delivered'];
async function trackOrder(silent) {
  const id = $('tOrder').value.trim();
  const phone = $('tPhone').value.replace(/\D/g, '');
  if (!silent) {
    $('trackError').textContent = '';
    $('trackResult').classList.add('hidden');
    if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
  }
  if (!id) { if (!silent) $('trackError').textContent = 'Please add your order number.'; return; }
  if (phone.length < 10) { if (!silent) $('trackError').textContent = 'Please add the mobile number used for the order.'; return; }
  try {
    const res = await fetch('/api/track?order=' + encodeURIComponent(id) + '&phone=' + encodeURIComponent(phone));
    const data = await res.json();
    if (!res.ok) { if (!silent) $('trackError').textContent = data.error || 'Order not found.'; return; }
    renderTrack(data.order);
  } catch (e) {
    if (!silent) $('trackError').textContent = 'Could not reach the outlet. Please try again.';
  }
}
/* While the order is out for delivery the track view refreshes
 * itself, so the rider's distance stays live without the customer
 * tapping anything. The timer stops on any other status. */
let trackTimer = null;
function manageTrackTimer(status) {
  if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
  if (status === 'Out for delivery') {
    trackTimer = setInterval(() => { trackOrder(true); }, 12000);
  }
}
function fmtDistance(m) {
  if (m === null || m === undefined) return '';
  if (m < 1000) return 'about ' + Math.max(10, Math.round(m / 10) * 10) + ' m away from you';
  return 'about ' + (m / 1000).toFixed(1) + ' km away from you';
}
function agoLabel(iso) {
  if (!iso) return '';
  const secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 8) return 'just now';
  if (secs < 60) return secs + ' seconds ago';
  return Math.round(secs / 60) + ' min ago';
}
function riderBlock(o) {
  if (o.status !== 'Out for delivery' || !o.rider) return '';
  const r = o.rider;
  if (!r.sharing) {
    return '<div class="rider-box"><div class="rider-title">Rider location</div>' +
      '<p>Your order is out for delivery. The rider has not started live location yet.</p></div>';
  }
  const stageLine = r.stage === 'reached'
    ? 'Your rider has reached your area. Please be ready at your gate.'
    : r.stage === 'nearby' ? 'Your rider is nearby.' : 'Your rider is on the way.';
  const dist = fmtDistance(r.distanceMeters);
  return '<div class="rider-box live"><div class="rider-title">Your rider is live</div>' +
    '<p class="rider-stage">' + stageLine + '</p>' +
    (dist ? '<p class="rider-dist">' + dist + '</p>' : '<p>Live location is on. Distance needs your saved location point.</p>') +
    '<p class="rider-updated">Location updated ' + agoLabel(r.updatedAt) + '. This page refreshes on its own.</p></div>';
}
function renderTrack(o) {
  const idx = TRACK_FLOW.indexOf(o.status);
  const steps = TRACK_FLOW.map((s, i) =>
    '<span class="track-step' + (i < idx ? ' done' : i === idx ? ' current' : '') + '">' + s + '</span>').join('');
  const lines = o.items.map(i =>
    '<div class="line-row"><span>' + escapeHtml(i.name) + ' <small>× ' + i.qty + '</small></span><span>' + rs(i.lineTotal) + '</span></div>').join('');
  $('trackResult').innerHTML =
    '<div class="track-status-line">Order ' + o.id + ' is <strong>' + o.status + '</strong></div>' +
    '<div class="track-steps">' + steps + '</div>' + riderBlock(o) + lines +
    '<div class="line-row"><span>' + escapeHtml(o.packingLabel) + '</span><span>' + rs(o.packingCharge) + '</span></div>' +
    '<div class="line-row bill-total"><span>Total</span><span>' + rs(o.total) + '</span></div>' +
    '<button class="btn-ghost" id="trackRefreshBtn" type="button">Refresh status</button>';
  $('trackResult').classList.remove('hidden');
  $('trackRefreshBtn').addEventListener('click', () => trackOrder());
  manageTrackTimer(o.status);
}
$('trackBtn').addEventListener('click', () => trackOrder());

showDetailsState();
loadSettings().catch(() => {});
loadMenu().catch(() => { $('nowTime').textContent = 'Menu could not load. Please refresh.'; });
setInterval(() => loadMenu().catch(() => {}), 60000);
