'use strict';
/* Desi And Delicious delivery partner screen. The partner signs
 * in with the mobile number the owner saved in the delivery team.
 * He sees orders that are ready to be picked with only the order
 * number, items and area; the customer number appears on his own
 * picked orders and leaves his view for good once he marks the
 * order delivered. The list refreshes itself every 10 seconds
 * and repaints only when something actually changed, so the
 * screen never flickers under his thumb. */
let partnerToken = '';
let partnerInfo = null;
try { partnerToken = localStorage.getItem('desiPartnerToken') || ''; } catch (e) { partnerToken = ''; }
const $ = id => document.getElementById(id);
const rs = n => 'Rs ' + n;
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
async function papi(path, opts) {
  const res = await fetch(path, { ...(opts || {}), headers: { 'x-desi-partner': partnerToken, 'Content-Type': 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function showBoard() {
  $('partnerLoginCard').classList.add('hidden');
  $('partnerMain').classList.remove('hidden');
  if (partnerInfo) {
    $('partnerBadge').textContent = partnerInfo.name || 'Partner';
    $('partnerBadge').classList.remove('hidden');
  }
}
async function tryRestore() {
  if (!partnerToken) return;
  try {
    const data = await papi('/api/partner/me');
    partnerInfo = data.partner;
    showBoard();
    loadPartnerOrders();
  } catch (e) {
    partnerToken = '';
    try { localStorage.removeItem('desiPartnerToken'); } catch (err) {}
  }
}
$('partnerLoginBtn').addEventListener('click', async () => {
  const phone = $('partnerPhone').value.replace(/\D/g, '').slice(-10);
  $('partnerLoginError').textContent = '';
  if (phone.length !== 10) { $('partnerLoginError').textContent = 'Please add a valid 10 digit mobile number.'; return; }
  try {
    const res = await fetch('/api/partner/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
    const data = await res.json();
    if (!res.ok) { $('partnerLoginError').textContent = data.error || 'Could not sign in.'; return; }
    partnerToken = data.token;
    partnerInfo = data.partner;
    try { localStorage.setItem('desiPartnerToken', partnerToken); } catch (e) {}
    showBoard();
    loadPartnerOrders();
  } catch (e) {
    $('partnerLoginError').textContent = 'Could not reach the outlet. Please try again.';
  }
});
$('partnerOutBtn').addEventListener('click', () => {
  partnerToken = '';
  partnerInfo = null;
  try { localStorage.removeItem('desiPartnerToken'); } catch (e) {}
  location.reload();
});
$('partnerRefreshBtn').addEventListener('click', () => loadPartnerOrders().catch(err => alert(err.message)));

let lastSignature = '';
function itemsHtml(o) {
  return o.items.map(i => '<div><span>' + escapeHtml(i.name) + ' × ' + i.qty + '</span><span>' + rs(i.lineTotal) + '</span></div>').join('');
}
function readyCard(o) {
  const el = document.createElement('div');
  el.className = 'order-card partner-card';
  el.innerHTML =
    '<div class="partner-oid">Order ' + o.id + '</div>' +
    '<div class="order-meta">Area: ' + escapeHtml(o.area || '') + '</div>' +
    '<div class="order-items">' + itemsHtml(o) + '</div>' +
    '<div class="order-meta">Packing: ' + escapeHtml(o.packingLabel || '') + '</div>' +
    '<div class="order-total"><span>' + escapeHtml(o.stage) + '</span>' +
    '<button class="btn-accept" type="button" data-pick="' + o.id + '">Picked</button></div>';
  return el;
}
function mineCard(o) {
  const el = document.createElement('div');
  el.className = 'order-card live partner-card';
  const maps = o.point ? '<a class="btn-ghost partner-map" href="https://www.google.com/maps?q=' + o.point.lat + ',' + o.point.lng + '" target="_blank" rel="noopener">Open location</a>' : '';
  el.innerHTML =
    '<div class="partner-oid">Order ' + o.id + '</div>' +
    '<div class="order-customer"><strong>' + escapeHtml(o.customerName || '') + '</strong> &#8226; ' + escapeHtml(o.customerPhone || '') +
    '<br>' + escapeHtml(o.area || '') + '<br>' + escapeHtml(o.address || '') + '</div>' +
    '<div class="order-items">' + itemsHtml(o) + '</div>' +
    '<div class="order-meta">Packing: ' + escapeHtml(o.packingLabel || '') + '</div>' +
    '<div class="order-total"><span>' + escapeHtml(o.stage) + '</span>' +
    '<span class="accept-actions"><a class="btn-ghost" href="tel:+91' + escapeHtml(String(o.customerPhone || '').replace(/\D/g, '')) + '">Call customer</a>' +
    '<button class="btn-gold" type="button" data-delivered="' + o.id + '">Delivered</button></span></div>' +
    (maps ? '<div class="order-actions">' + maps + '</div>' : '');
  return el;
}
async function loadPartnerOrders() {
  if (!partnerToken) return;
  const data = await papi('/api/partner/orders');
  partnerInfo = data.partner || partnerInfo;
  const signature = JSON.stringify((data.orders || []).map(o => [o.id, o.stage, o.customerPhone || '']));
  if (signature === lastSignature) return;
  lastSignature = signature;
  const mine = data.orders.filter(o => o.stage === 'Picked');
  const ready = data.orders.filter(o => o.stage === 'Ready to be picked');
  $('mineCount').textContent = mine.length ? '(' + mine.length + ')' : '';
  $('readyCount').textContent = ready.length ? '(' + ready.length + ')' : '';
  const mineHost = $('mineList');
  mineHost.innerHTML = '';
  if (!mine.length) mineHost.innerHTML = '<p class="empty-note">You have not picked any order yet.</p>';
  for (const o of mine) mineHost.appendChild(mineCard(o));
  const readyHost = $('readyList');
  readyHost.innerHTML = '';
  if (!ready.length) readyHost.innerHTML = '<p class="empty-note">No order is waiting to be picked right now.</p>';
  for (const o of ready) readyHost.appendChild(readyCard(o));
}
document.addEventListener('click', async e => {
  const pick = e.target.closest('[data-pick]');
  if (pick) {
    try {
      await papi('/api/partner/orders/' + pick.dataset.pick + '/pick', { method: 'POST', body: '{}' });
      lastSignature = '';
      loadPartnerOrders();
    } catch (err) { alert(err.message); }
    return;
  }
  const done = e.target.closest('[data-delivered]');
  if (done) {
    try {
      await papi('/api/partner/orders/' + done.dataset.delivered + '/delivered', { method: 'POST', body: '{}' });
      lastSignature = '';
      loadPartnerOrders();
    } catch (err) { alert(err.message); }
  }
});
setInterval(() => { if (partnerToken && !$('partnerMain').classList.contains('hidden')) loadPartnerOrders().catch(() => {}); }, 10000);
tryRestore();
