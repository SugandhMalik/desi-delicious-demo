'use strict';
/* Desi And Delicious staff screen. Two roles share this page and the
 * PIN decides what shows: Kitchen gets the delivery order board and
 * a view only stock screen. The Owner gets a dashboard, the same
 * orders board, full inventory, menu timings and settings. The PIN
 * rides in the x-desi-pin header on every staff call, and the server
 * checks the role again on every owner only action. */
let pin = sessionStorage.getItem('desiPin') || '';
let role = '';
const $ = id => document.getElementById(id);
const rs = n => 'Rs ' + n;
const FLOW = ['Placed', 'Accepted', 'Preparing', 'Ready', 'Out for delivery', 'Delivered'];
const NEXT_LABEL = { 'Ready': 'Mark ready', 'Out for delivery': 'Mark picked up', 'Delivered': 'Mark delivered' };
/* The stage words on the card are the same five the customer
 * sees: Accepted, Cooking, Ready to be picked, Picked, Delivered.
 * Accepting starts the cooking, so a new order reads Accepted
 * until the kitchen takes it, then Cooking. */
const STATUS_LABEL = { 'Placed': 'Accepted', 'Accepted': 'Cooking', 'Preparing': 'Cooking', 'Ready': 'Ready to be picked', 'Out for delivery': 'Picked', 'Delivered': 'Delivered', 'Cancelled': 'Cancelled' };
const ROLE_TABS = {
  kitchen: [ ['orders', 'Orders'], ['inventory', 'Inventory'], ['support', 'Support'] ],
  owner: [ ['dashboard', 'Dashboard'], ['orders', 'Orders'], ['inventory', 'Inventory'], ['menu', 'Menu timings'], ['support', 'Support'], ['settings', 'Settings'] ]
};
let activeTab = 'orders';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function starsText(n) {
  let s = '';
  for (let i = 1; i <= 5; i++) s += i <= n ? '★' : '☆';
  return s;
}
async function api(path, opts) {
  const res = await fetch(path, { ...(opts || {}), headers: { 'x-desi-pin': pin, 'Content-Type': 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function placedLabel(iso) {
  try {
    return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Calcutta', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
  } catch (e) { return ''; }
}

/* ---------- login and role tabs ---------- */
async function tryLogin() {
  try {
    const data = await api('/api/staff/session');
    role = data.role;
    sessionStorage.setItem('desiPin', pin);
    $('loginCard').classList.add('hidden');
    $('staffMain').classList.remove('hidden');
    $('roleBadge').textContent = role === 'owner' ? 'Owner' : 'Kitchen';
    $('roleBadge').classList.remove('hidden');
    buildTabs();
    if (role === 'owner') loadDashboard();
    loadOrders(); loadInventory(); loadSupport();
    if (role === 'owner') { loadMenu(); loadSettings(); }
  } catch (e) {
    $('loginError').textContent = 'PIN not accepted. Please try again.';
    sessionStorage.removeItem('desiPin');
  }
}
$('loginBtn').addEventListener('click', () => { pin = $('pinInput').value.trim(); tryLogin(); });
$('pinInput').addEventListener('keydown', e => { if (e.key === 'Enter') { pin = $('pinInput').value.trim(); tryLogin(); } });

function buildTabs() {
  const nav = $('tabsNav');
  nav.innerHTML = '';
  const tabs = ROLE_TABS[role] || ROLE_TABS.kitchen;
  activeTab = tabs[0][0];
  for (const [name, label] of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tab' + (name === activeTab ? ' active' : '');
    btn.dataset.tab = name;
    btn.textContent = label;
    btn.addEventListener('click', () => showTab(name));
    nav.appendChild(btn);
  }
  const out = document.createElement('button');
  out.type = 'button';
  out.className = 'tab right';
  out.textContent = 'Sign out';
  out.addEventListener('click', () => { sessionStorage.removeItem('desiPin'); location.reload(); });
  nav.appendChild(out);
  showTab(activeTab);
}
function showTab(name) {
  activeTab = name;
  document.querySelectorAll('#tabsNav .tab[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  for (const n of ['dashboard', 'orders', 'inventory', 'menu', 'settings', 'support']) {
    const sec = $('tab-' + n);
    if (sec) sec.classList.toggle('hidden', n !== name);
  }
}

/* ---------- dashboard (owner) ---------- */
let dashData = null;
let dashPeriod = 'day';
let dashTop = 'all';
async function loadDashboard() {
  dashData = await api('/api/staff/dashboard');
  renderDashboard();
}
function renderDashboard() {
  const data = dashData;
  if (!data) return;
  $('statGrid').innerHTML =
    '<div class="stat-card"><span class="stat-num">' + rs(data.salesToday) + '</span><span class="stat-label">Sales today</span></div>' +
    '<div class="stat-card"><span class="stat-num">' + data.ordersToday + '</span><span class="stat-label">Orders today</span></div>' +
    '<div class="stat-card"><span class="stat-num">' + rs(data.averageBill || 0) + '</span><span class="stat-label">Average bill</span></div>' +
    '<div class="stat-card"><span class="stat-num">' + (data.liveOrders || 0) + '</span><span class="stat-label">Live orders</span></div>';
  document.querySelectorAll('#periodToggle .toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.period === dashPeriod));
  const buckets = (data.periods && data.periods[dashPeriod]) || [];
  const max = Math.max(1, ...buckets.map(b => b.sales));
  const showVal = buckets.length <= 12;
  const labEvery = buckets.length > 24 ? 5 : buckets.length > 12 ? 3 : 1;
  $('periodChart').innerHTML = buckets.map((b, i) =>
    '<div class="bar-wrap">' + (showVal ? '<span class="bar-val">' + (b.sales ? rs(b.sales) : '') + '</span>' : '') +
    '<div class="bar" style="height:' + Math.max(2, Math.round(b.sales / max * 100)) + '%"></div>' +
    '<span class="bar-lab">' + (i % labEvery === 0 ? escapeHtml(b.label) : '') + '</span></div>').join('');
  const pTotal = buckets.reduce((s, b) => s + b.sales, 0);
  const pOrders = buckets.reduce((s, b) => s + b.orders, 0);
  $('periodTotal').textContent = 'Total ' + rs(pTotal) + ' from ' + pOrders + (pOrders === 1 ? ' order' : ' orders');
  document.querySelectorAll('#topToggle .toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.top === dashTop));
  const tops = (data.topDishes && data.topDishes[dashTop]) || [];
  $('topDishes').innerHTML = tops.length ? tops.map((t, i) =>
    '<div class="count-row"><span>' + (i + 1) + '. ' + escapeHtml(t.name) + '</span><span class="count-num">' + t.qty + ' sold</span></div>').join('')
    : '<p class="empty-note">No sales in this period yet.</p>';
  const rec = data.recentOrders || [];
  $('recentOrders').innerHTML = rec.length ? rec.map(o =>
    '<div class="count-row"><span>Order ' + o.id + ' &#8226; ' + escapeHtml(o.customer || '') + '</span>' +
    '<span class="recent-right"><span class="status-pill' + (o.status === 'Delivered' ? ' done' : o.status === 'Cancelled' ? ' cancelled' : '') + '">' + o.status + '</span>' +
    '<span class="count-num">' + rs(o.total) + '</span></span></div>').join('')
    : '<p class="empty-note">No orders yet.</p>';
  /* Guest reviews are real ratings from delivered orders. With
   * none yet, the block honestly says so. */
  const reviews = data.reviews || [];
  $('guestReviews').innerHTML = reviews.length ? reviews.map(r =>
    '<div class="review-row"><span class="review-stars">' + starsText(r.stars) + '</span>' +
    '<span class="review-body"><strong>' + escapeHtml(r.customer || 'Guest') + '</strong> &#8226; Order ' + r.orderId +
    (r.comment ? '<br>' + escapeHtml(r.comment) : '') + '</span></div>').join('')
    : '<p class="empty-note">No guest reviews yet.</p>';
  $('statusCounts').innerHTML = FLOW.concat(['Cancelled']).map(s =>
    '<div class="count-row"><span>' + s + '</span><span class="count-num">' + (data.byStatus[s] || 0) + '</span></div>').join('');
  const host = $('lowStockList');
  if (!data.lowStock.length) { host.innerHTML = '<p class="empty-note">Nothing is low right now.</p>'; return; }
  host.innerHTML = data.lowStock.map(i =>
    '<div class="count-row"><span>' + escapeHtml(i.name) + '</span><span class="low-tag">' + i.stock + ' ' + i.unit + ' left</span></div>').join('');
}
document.addEventListener('click', e => {
  const pb = e.target.closest('[data-period]');
  if (pb) { dashPeriod = pb.dataset.period; renderDashboard(); return; }
  const tb = e.target.closest('[data-top]');
  if (tb) { dashTop = tb.dataset.top; renderDashboard(); }
});
$('refreshDashBtn').addEventListener('click', () => loadDashboard().catch(err => alert(err.message)));

/* ---------- rider live location ----------
 * The delivery person's phone shares its position for one order at
 * a time, only while that order is Out for delivery. Sharing runs
 * on this phone only while this page stays open, and the server
 * clears the stored position when the order is marked Delivered. */
let shareWatch = null;
let shareOrderId = null;
let shareLastSent = 0;
function sharingNow() { return shareWatch !== null && shareOrderId !== null; }
async function sendRiderPos(orderId, lat, lng) {
  try { await api('/api/staff/orders/' + orderId + '/location', { method: 'POST', body: JSON.stringify({ lat, lng }) }); }
  catch (e) { /* next position update retries on its own */ }
}
function startSharing(orderId) {
  if (!navigator.geolocation) { alert('This phone cannot share its location.'); return; }
  stopSharing();
  shareOrderId = orderId;
  shareLastSent = 0;
  shareWatch = navigator.geolocation.watchPosition(
    pos => {
      const now = Date.now();
      if (now - shareLastSent < 8000) return;
      shareLastSent = now;
      sendRiderPos(orderId, pos.coords.latitude, pos.coords.longitude);
    },
    () => { alert('Location sharing stopped. Please allow location on this phone to share it.'); stopSharing(); loadOrders().catch(() => {}); },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
  );
  loadOrders().catch(() => {});
}
function stopSharing() {
  if (shareWatch !== null && navigator.geolocation) navigator.geolocation.clearWatch(shareWatch);
  shareWatch = null;
  shareOrderId = null;
}
function riderPanel(o) {
  if (o.status !== 'Out for delivery') return '';
  if (sharingNow() && shareOrderId === o.id) {
    return '<div class="rider-panel live"><span class="rider-live-dot"></span> Sharing your live location for this order. Keep this page open.' +
      '<button class="btn-ghost" data-share-stop="1" type="button">Stop sharing</button></div>';
  }
  const seen = o.rider && o.rider.at
    ? '<span class="rider-seen">Rider location was shared for this order.</span>' : '';
  return '<div class="rider-panel">' + seen +
    '<button class="btn-gold" data-share-start="' + o.id + '" type="button">Start live location for this delivery</button></div>';
}

/* ---------- orders ---------- */
let deliveryTeamNow = [];
async function loadOrders() {
  const data = await api('/api/staff/orders');
  deliveryTeamNow = Array.isArray(data.deliveryTeam) ? data.deliveryTeam : [];
  $('waNote').classList.toggle('hidden', !!(data.delivery && data.delivery.whatsapp));
  /* If the order being shared has left Out for delivery, sharing ends. */
  if (sharingNow()) {
    const mine = data.orders.find(o => o.id === shareOrderId);
    if (!mine || mine.status !== 'Out for delivery') stopSharing();
  }
  /* The board is split the way the kitchen works: new orders wait
   * in Accept Orders until someone takes them, accepted orders run
   * in Live Orders, and finished orders rest in Completed. */
  const accept = data.orders.filter(o => o.status === 'Placed');
  const live = data.orders.filter(o => ['Accepted', 'Preparing', 'Ready', 'Out for delivery'].includes(o.status));
  const done = data.orders.filter(o => o.status === 'Delivered' || o.status === 'Cancelled').slice(0, 10);
  $('acceptCount').textContent = accept.length ? '(' + accept.length + ')' : '';
  $('liveCount').textContent = live.length ? '(' + live.length + ')' : '';
  $('doneCount').textContent = done.length ? '(' + done.length + ')' : '';
  const fill = (hostId, list, mode, emptyText) => {
    const host = $(hostId);
    host.innerHTML = '';
    if (!list.length) { host.innerHTML = '<p class="empty-note">' + emptyText + '</p>'; return; }
    for (const o of list) host.appendChild(orderCard(o, mode));
  };
  fill('acceptList', accept, 'accept', 'No new orders waiting.');
  fill('liveList', live, 'live', 'No orders in the kitchen right now.');
  fill('doneList', done, 'done', 'Nothing completed yet.');
}
function orderCard(o, mode) {
  mode = mode || 'live';
  const el = document.createElement('div');
  el.className = 'order-card' + (mode === 'live' ? ' live' : '');
  /* Accepting starts the cooking, so an order still carrying the
   * old Accepted state counts as cooking here too. */
  const effStatus = o.status === 'Accepted' ? 'Preparing' : o.status;
  const idx = FLOW.indexOf(effStatus);
  const next = (mode === 'live' && o.paymentStatus !== 'pending') ? FLOW[idx + 1] : null;
  const payLine = o.paymentStatus === 'pending'
    ? '<div class="order-meta">Payment: waiting for the customer to pay online</div>'
    : o.paymentStatus === 'paid' ? '<div class="order-meta">Payment: paid online</div>' : '';
  const items = o.items.map(i =>
    '<div><span>' + escapeHtml(i.name) + ' × ' + i.qty + (i.packing === 'plates' ? '<span class="pack-tag">Plates packing</span>' : '') + '</span><span>' + rs(i.lineTotal) + '</span></div>').join('');
  const waBtn = (mode !== 'done' && o.status !== 'Delivered')
    ? '<a class="btn-whatsapp" href="' + escapeHtml(o.whatsappUrl || '#') + '" target="_blank" rel="noopener">Send delivery details on WhatsApp</a>'
    : '';
  let waitTag = '';
  if (mode === 'accept') {
    const mins = Math.max(0, Math.round((Date.now() - new Date(o.placedAt).getTime()) / 60000));
    waitTag = '<span class="wait-tag' + (mins >= 15 ? ' late' : '') + '">Waiting ' + mins + ' min</span>';
  }
  let actions = '<span></span>';
  if (mode === 'accept' && o.paymentStatus !== 'pending') {
    actions = '<span class="accept-actions"><button class="btn-accept" type="button" data-advance="' + o.id + '" data-next="Accepted">Accept</button>' +
      '<button class="btn-decline" type="button" data-decline="' + o.id + '">Decline</button></span>';
  } else if (next) {
    actions = '<button class="btn-gold" data-advance="' + o.id + '" data-next="' + next + '">' + (NEXT_LABEL[next] || ('Advance to ' + next)) + '</button>';
  }
  el.innerHTML =
    '<div class="order-top"><span class="order-id">Order ' + o.id + '</span>' + waitTag +
    '<span class="status-pill' + (o.status === 'Delivered' ? ' done' : o.status === 'Cancelled' ? ' cancelled' : '') + '">' + (STATUS_LABEL[o.status] || o.status) + '</span></div>' +
    '<div class="order-meta">Placed at ' + placedLabel(o.placedAt) + '</div>' +
    '<div class="order-customer"><strong>' + escapeHtml(o.customer.name) + '</strong> &#8226; ' + escapeHtml(o.customer.phone) +
    '<br>' + escapeHtml(o.customer.area) + '<br>' + escapeHtml(o.customer.address) + '</div>' +
    (o.deliveryPerson && o.deliveryPerson.name ? '<div class="order-meta">Delivery: ' + escapeHtml(o.deliveryPerson.name) + '</div>' : '') +
    '<div class="order-items">' + items + '</div>' +
    '<div class="order-meta">Packing: ' + escapeHtml(o.packingLabel) + ' (' + rs(o.packingCharge) + ')</div>' + payLine +
    (o.tip ? '<div class="order-meta">Tip for the delivery partner: ' + rs(o.tip) + '</div>' : '') +
    (o.status === 'Cancelled' && o.cancelReason ? '<div class="order-meta">Reason: ' + escapeHtml(o.cancelReason) + '</div>' : '') +
    '<div class="order-total"><span>Total ' + rs(o.total) + '</span>' + actions + '</div>' +
    (mode === 'live' ? riderPanel(o) : '') +
    (waBtn ? '<div class="order-actions">' + waBtn + '</div>' : '');
  return el;
}
async function doAdvance(id, next, personName) {
  const body = { status: next };
  if (personName) body.deliveryPerson = personName;
  await api('/api/staff/orders/' + id, { method: 'PATCH', body: JSON.stringify(body) });
  loadOrders();
  if (role === 'owner') loadDashboard().catch(() => {});
}
document.addEventListener('click', async e => {
  const start = e.target.closest('[data-share-start]');
  if (start) { startSharing(Number(start.dataset.shareStart)); return; }
  const stop = e.target.closest('[data-share-stop]');
  if (stop) { stopSharing(); loadOrders().catch(() => {}); return; }
  const rm = e.target.closest('[data-team-remove]');
  if (rm) { teamDraft.splice(Number(rm.dataset.teamRemove), 1); renderTeamDraft(); return; }
  const pick = e.target.closest('[data-pickup]');
  if (pick) {
    try { await doAdvance(pick.dataset.pickup, 'Out for delivery', pick.dataset.person); }
    catch (err) { alert(err.message); }
    return;
  }
  const pickCancel = e.target.closest('[data-pickup-cancel]');
  if (pickCancel) { const row = pickCancel.closest('.pick-row'); if (row) row.remove(); return; }
  const dec = e.target.closest('[data-decline]');
  if (dec) {
    if (!confirm('Decline this order? The customer will see it as cancelled.')) return;
    try {
      await api('/api/staff/orders/' + dec.dataset.decline + '/cancel', { method: 'POST', body: JSON.stringify({}) });
      loadOrders();
      if (role === 'owner') loadDashboard().catch(() => {});
    } catch (err) { alert(err.message); }
    return;
  }
  const adv = e.target.closest('[data-advance]');
  if (adv) {
    const id = adv.dataset.advance, next = adv.dataset.next;
    try {
      if (next === 'Out for delivery' && deliveryTeamNow.length > 1) {
        /* Ask who is carrying this order before it moves. */
        const card = adv.closest('.order-card');
        const old = card && card.querySelector('.pick-row');
        if (old) old.remove();
        if (card) {
          const row = document.createElement('div');
          row.className = 'pick-row';
          row.innerHTML = '<span class="pick-label">Who is picking up?</span>' +
            deliveryTeamNow.map(p => '<button class="btn-gold" type="button" data-pickup="' + id + '" data-person="' + escapeHtml(p.name) + '">' + escapeHtml(p.name) + '</button>').join('') +
            '<button class="btn-ghost" type="button" data-pickup-cancel="1">Cancel</button>';
          card.appendChild(row);
        }
        return;
      }
      if (next === 'Out for delivery' && deliveryTeamNow.length === 1) {
        await doAdvance(id, next, deliveryTeamNow[0].name);
        return;
      }
      await doAdvance(id, next, null);
    } catch (err) { alert(err.message); }
  }
});
$('refreshOrdersBtn').addEventListener('click', () => loadOrders().catch(err => alert(err.message)));

/* ---------- inventory ---------- */
async function loadInventory() {
  const data = await api('/api/staff/inventory');
  const owner = role === 'owner';
  const host = $('stockList');
  host.innerHTML = '';
  for (const ing of data.ingredients) {
    const row = document.createElement('div');
    row.className = 'stock-row' + (ing.lowStock ? ' low' : '');
    row.innerHTML =
      '<span class="stock-name">' + escapeHtml(ing.name) + '</span>' +
      '<span class="stock-qty">' + ing.stock + ' ' + ing.unit + '</span>' +
      (ing.lowStock ? '<span class="low-tag">Low stock</span>' : '') +
      '<span class="stock-add"><input type="number" min="1" placeholder="Add qty" id="add-' + ing.id + '">' +
      '<button class="btn-ghost" data-addstock="' + ing.id + '">Add stock</button>' +
      (owner
        ? '<input type="number" min="0" placeholder="Low at" id="low-' + ing.id + '" value="' + ing.lowAt + '" title="Low stock level">' +
          '<button class="btn-ghost" data-setlow="' + ing.id + '">Set level</button>'
        : '') + '</span>';
    host.appendChild(row);
  }
  const chost = $('consumptionList');
  chost.innerHTML = '';
  if (!data.consumptionToday.length) { chost.innerHTML = '<p class="empty-note">Nothing used yet today.</p>'; return; }
  for (const c of data.consumptionToday) {
    const card = document.createElement('div');
    card.className = 'consumption-card';
    card.innerHTML = '<div class="dish-line"><span>' + escapeHtml(c.dishName) + '</span><span>' + c.qty + ' sold</span></div>' +
      c.usage.map(u => '<div><span>' + escapeHtml(u.name) + '</span><span>' + u.qty + ' ' + u.unit + '</span></div>').join('');
    chost.appendChild(card);
  }
}
document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-addstock]');
  if (btn) {
    const input = $('add-' + btn.dataset.addstock);
    const qty = parseInt(input.value, 10);
    if (!qty || qty <= 0) { alert('Please enter a quantity to add.'); return; }
    try { await api('/api/staff/inventory/' + btn.dataset.addstock + '/add', { method: 'POST', body: JSON.stringify({ qty }) }); loadInventory(); }
    catch (err) { alert(err.message); }
  }
  const low = e.target.closest('[data-setlow]');
  if (low) {
    const input = $('low-' + low.dataset.setlow);
    const lowAt = parseInt(input.value, 10);
    if (!Number.isInteger(lowAt) || lowAt < 0) { alert('Please enter a low stock level of zero or more.'); return; }
    try { await api('/api/staff/inventory/' + low.dataset.setlow + '/threshold', { method: 'PATCH', body: JSON.stringify({ lowAt }) }); loadInventory(); }
    catch (err) { alert(err.message); }
  }
});
$('refreshInvBtn').addEventListener('click', () => loadInventory().catch(err => alert(err.message)));

/* ---------- menu timings (owner) ---------- */
async function loadMenu() {
  const data = await api('/api/staff/menu');
  $('menuEditNote').textContent = 'Adjust serving hours and choose which dishes appear on the menu.';
  const host = $('menuList');
  host.innerHTML = '';
  for (const d of data.dishes) {
    const row = document.createElement('div');
    row.className = 'menu-row';
    row.innerHTML =
      '<span class="menu-name">' + escapeHtml(d.name) + '</span>' +
      '<span class="dim">' + escapeHtml(d.category) + ' &#8226; ' + rs(d.price) + '</span>' +
      '<label>From <input type="time" id="start-' + d.id + '" value="' + d.startHHMM + '"></label>' +
      '<label>To <input type="time" id="end-' + d.id + '" value="' + d.endHHMM + '"></label>' +
      '<label class="switch"><input type="checkbox" id="on-' + d.id + '"' + (d.on ? ' checked' : '') + '> On menu</label>' +
      '<button class="btn-ghost" data-savedish="' + d.id + '">Save</button>';
    host.appendChild(row);
  }
}
document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-savedish]');
  if (btn) {
    const id = btn.dataset.savedish;
    try {
      await api('/api/staff/dishes/' + id, {
        method: 'PATCH',
        body: JSON.stringify({ start: $('start-' + id).value, end: $('end-' + id).value, on: $('on-' + id).checked })
      });
      btn.textContent = 'Saved';
      setTimeout(() => { btn.textContent = 'Save'; }, 1400);
    } catch (err) { alert(err.message); }
  }
});
$('refreshMenuBtn').addEventListener('click', () => loadMenu().catch(err => alert(err.message)));

/* ---------- support: cases, order chat, coupons ---------- */
let supportData = null;
async function loadSupport() {
  supportData = await api('/api/staff/support');
  renderSupport();
}
function chatThreadHtml(messages) {
  if (!messages || !messages.length) return '<p class="empty-note">No chat messages on this order yet.</p>';
  return '<div class="chat-thread">' + messages.map(m =>
    '<div class="chat-msg ' + (m.from === 'kitchen' ? 'kitchen' : 'customer') + '">' +
    (m.text ? '<span class="chat-text">' + escapeHtml(m.text) + '</span>' : '') +
    (m.photo ? '<img class="chat-photo" src="' + m.photo + '" alt="Photo sent by the customer">' : '') +
    '<span class="chat-who">' + (m.from === 'kitchen' ? 'Kitchen' : 'Customer') + '</span></div>').join('') + '</div>';
}
function caseCard(k) {
  const el = document.createElement('div');
  el.className = 'order-card support-card';
  const when = placedLabel(k.createdAt);
  el.innerHTML =
    '<div class="order-top"><span class="order-id">Order ' + k.orderId + ' &#8226; ' + (k.type === 'refund' ? 'Refund request' : 'Complaint') + '</span>' +
    '<span class="status-pill' + (k.status === 'resolved' ? ' done' : '') + '">' + (k.status === 'resolved' ? 'Resolved' : 'Open') + '</span></div>' +
    '<div class="order-customer"><strong>' + escapeHtml(k.customerName || '') + '</strong> &#8226; ' + escapeHtml(k.phone || '') + '</div>' +
    '<div class="order-meta">Raised at ' + when + ' &#8226; Order total ' + rs(k.orderTotal || 0) + ' &#8226; Stage ' + escapeHtml(k.orderStatus || '') + '</div>' +
    '<p class="case-message">' + escapeHtml(k.message) + '</p>' +
    '<h4 class="case-sub">Chat with the customer</h4>' + chatThreadHtml(k.chat) +
    '<div class="reply-row"><input type="text" id="reply-' + k.id + '" placeholder="Reply to the customer">' +
    '<button class="btn-gold" type="button" data-reply-case="' + k.id + '">Reply</button></div>' +
    '<h4 class="case-sub">Give a coupon</h4>' +
    '<div class="coupon-form">' +
    '<select id="ckind-' + k.id + '"><option value="flat">Flat Rs off</option><option value="percent">Percent off</option></select>' +
    '<input type="number" id="cvalue-' + k.id + '" min="1" placeholder="Amount or percent">' +
    '<input type="number" id="ccap-' + k.id + '" min="0" placeholder="Max saving (optional)">' +
    '<button class="btn-ghost" type="button" data-issue-case="' + k.id + '">Give coupon</button></div>' +
    '<p class="dim">The coupon goes to this customer number, works once, and stays valid for 30 days.</p>' +
    '<p class="error" id="caseError-' + k.id + '"></p>' +
    (k.status !== 'resolved' ? '<div class="order-actions"><button class="btn-ghost" type="button" data-resolve-case="' + k.id + '">Mark resolved</button></div>' : '');
  return el;
}
function renderSupport() {
  const data = supportData;
  if (!data) return;
  const host = $('supportList');
  host.innerHTML = '';
  if (!data.cases.length) host.innerHTML = '<p class="empty-note">No support cases yet.</p>';
  for (const k of data.cases) host.appendChild(caseCard(k));
  const chost = $('couponList');
  if (!data.coupons.length) { chost.innerHTML = '<p class="empty-note">No coupons given yet.</p>'; return; }
  chost.innerHTML = data.coupons.map(c =>
    '<div class="count-row"><span><strong>' + escapeHtml(c.code) + '</strong> &#8226; ' + escapeHtml(c.phone) + '</span>' +
    '<span>' + (c.kind === 'percent' ? c.value + '% off' + (c.cap ? ' up to ' + rs(c.cap) : '') : rs(c.value) + ' off') + '</span>' +
    '<span class="case-state ' + c.state + '">' + (c.state === 'active' ? 'Active' : c.state === 'used' ? 'Used' : 'Expired') + '</span></div>').join('');
}
document.addEventListener('click', async e => {
  const reply = e.target.closest('[data-reply-case]');
  if (reply) {
    const id = reply.dataset.replyCase;
    const input = $('reply-' + id);
    const text = input ? input.value.trim() : '';
    if (!text) { alert('Please write a reply first.'); return; }
    try { await api('/api/staff/support/' + id + '/reply', { method: 'POST', body: JSON.stringify({ text }) }); loadSupport(); }
    catch (err) { alert(err.message); }
    return;
  }
  const issue = e.target.closest('[data-issue-case]');
  if (issue) {
    const id = issue.dataset.issueCase;
    const errEl = $('caseError-' + id);
    if (errEl) errEl.textContent = '';
    const kind = ($('ckind-' + id) || {}).value || 'flat';
    const value = parseInt(($('cvalue-' + id) || {}).value, 10);
    const capRaw = ($('ccap-' + id) || {}).value;
    if (!Number.isInteger(value) || value <= 0) { if (errEl) errEl.textContent = 'Please add the amount or percent first.'; return; }
    try {
      const body = { kind, value };
      if (kind === 'percent' && capRaw !== '' && capRaw !== undefined) body.cap = parseInt(capRaw, 10);
      const data = await api('/api/staff/support/' + id + '/coupon', { method: 'POST', body: JSON.stringify(body) });
      loadSupport();
      alert('Coupon ' + data.coupon.code + ' given to the customer. It stays valid for 30 days.');
    } catch (err) { if (errEl) errEl.textContent = err.message; }
    return;
  }
  const resolve = e.target.closest('[data-resolve-case]');
  if (resolve) {
    try { await api('/api/staff/support/' + resolve.dataset.resolveCase + '/resolve', { method: 'POST', body: '{}' }); loadSupport(); }
    catch (err) { alert(err.message); }
  }
});
$('refreshSupportBtn').addEventListener('click', () => loadSupport().catch(err => alert(err.message)));

/* ---------- settings (owner) ---------- */
async function loadSettings() {
  const data = await api('/api/staff/settings');
  const s = data.settings;
  $('sOutletName').value = s.outletName || '';
  $('sTagline').value = s.tagline || '';
  $('sMealsLine').value = s.mealsLine || '';
  $('sLocationLine').value = s.locationLine || '';
  $('sReviewLink').value = s.googleReviewLink || '';
  $('sPhone1').value = (s.deliveryPhones || [])[0] || '';
  $('sPhone2').value = (s.deliveryPhones || [])[1] || '';
  $('sPackPoly').value = s.packing.polythene;
  $('sPackPlates').value = s.packing.platesPerPlate;
  teamDraft = Array.isArray(s.deliveryTeam) && s.deliveryTeam.length
    ? s.deliveryTeam.map(p => ({ name: p.name || '', whatsapp: p.whatsapp || '' }))
    : (s.deliveryPerson && s.deliveryPerson.whatsapp)
      ? [{ name: s.deliveryPerson.name || '', whatsapp: s.deliveryPerson.whatsapp }]
      : [];
  renderTeamDraft();
}
/* The delivery team editor: rows live in teamDraft until Save. */
let teamDraft = [];
function renderTeamDraft() {
  const host = $('sTeamList');
  if (!host) return;
  if (!teamDraft.length) {
    host.innerHTML = '<p class="dim">No delivery person added yet.</p>';
    return;
  }
  host.innerHTML = teamDraft.map((p, i) =>
    '<div class="team-row"><span class="team-who"><strong>' + escapeHtml(p.name) + '</strong> &#8226; ' + escapeHtml(p.whatsapp) + '</span>' +
    '<button class="btn-ghost" type="button" data-team-remove="' + i + '">Remove</button></div>').join('');
}
$('refreshSettingsBtn').addEventListener('click', () => loadSettings().catch(err => alert(err.message)));
$('sTeamAdd').addEventListener('click', () => {
  const name = $('sTeamName').value.trim();
  const num = $('sTeamPhone').value.replace(/\D/g, '');
  $('settingsError').textContent = '';
  if (!name) { $('settingsError').textContent = 'Give the delivery person a name first.'; return; }
  if (num.length !== 10) { $('settingsError').textContent = 'WhatsApp number must be 10 digits.'; return; }
  if (teamDraft.some(p => p.whatsapp === num)) { $('settingsError').textContent = 'That number is already in the list.'; return; }
  teamDraft.push({ name, whatsapp: num });
  $('sTeamName').value = '';
  $('sTeamPhone').value = '';
  renderTeamDraft();
});
$('saveSettingsBtn').addEventListener('click', async () => {
  $('settingsError').textContent = '';
  $('settingsSaved').classList.add('hidden');
  const phones = [$('sPhone1').value.trim(), $('sPhone2').value.trim()].filter(Boolean);
  const payload = {
    outletName: $('sOutletName').value.trim(),
    tagline: $('sTagline').value.trim(),
    mealsLine: $('sMealsLine').value.trim(),
    locationLine: $('sLocationLine').value.trim(),
    googleReviewLink: $('sReviewLink').value.trim(),
    deliveryPhones: phones,
    packing: { polythene: parseInt($('sPackPoly').value, 10), platesPerPlate: parseInt($('sPackPlates').value, 10) },
    deliveryTeam: teamDraft
  };
  try {
    await api('/api/staff/settings', { method: 'PUT', body: JSON.stringify(payload) });
    $('settingsSaved').classList.remove('hidden');
    loadOrders().catch(() => {});
  } catch (err) {
    $('settingsError').textContent = err.message;
  }
});

if (pin) { $('pinInput').value = pin; tryLogin(); }
setInterval(() => { if (pin && !$('staffMain').classList.contains('hidden')) loadOrders().catch(() => {}); }, 15000);
