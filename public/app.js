'use strict';
/* Desi And Delicious guest ordering page.
 * The app opens with the logo splash, then asks for a one time code
 * login. There is no logout: the phone keeps its login token and
 * the customer is recognised on every visit. The menu, with its
 * live availability, always comes from the server, which judges
 * the dish time windows in IST. */
const CATEGORY_ORDER = ['South Indian', 'Evening Thali', 'All Day', 'Breads', 'Drinks'];
let dishes = [];
let activeCategory = 'All';
let searchQuery = '';
const cart = new Map(); // dishId -> qty
let customer = null;
let authToken = null;
let lastOrderId = null;
/* Packing prices come from the outlet settings on the server.
 * These defaults match the seeded settings and are replaced as
 * soon as the settings load. Both options include delivery. */
let packingPrices = { normalDelivery: 10, platesDelivery: 20, platesPerItem: 20 };
/* Packing is chosen per item at checkout: dishId -> 'plates'.
 * Anything not listed here takes normal packing. */
let itemPacking = {};
try { customer = JSON.parse(localStorage.getItem('desiCustomer') || 'null'); } catch (e) { customer = null; }
try { authToken = localStorage.getItem('desiToken') || null; } catch (e) { authToken = null; }

const $ = id => document.getElementById(id);
const rs = n => 'Rs ' + n;
function dishById(id) { return dishes.find(d => d.id === id) || null; }
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/* ---------- splash ----------
 * The outlet's own animated logo, slowed down, plays on open.
 * It hands over to the login after three seconds, or sooner
 * when the guest taps, so nobody is kept waiting. */
function hideSplash() {
  const sp = $('splash');
  if (!sp || sp.classList.contains('splash-done')) return;
  sp.classList.add('splash-done');
  setTimeout(() => { sp.style.display = 'none'; }, 650);
}
const splashVideo = $('splashVideo');
if (splashVideo) {
  splashVideo.addEventListener('ended', hideSplash);
  /* Some phones block the video from playing on its own (low battery
   * mode, data saver, browser setting) and stamp their own play button
   * on it. When that happens, swap the video for the still emblem so
   * the play sign never shows; the handover timer below still applies. */
  const swapToPoster = () => {
    if (splashVideo.style.display === 'none') return;
    splashVideo.style.display = 'none';
    const img = $('splashPoster');
    if (img) img.classList.remove('hidden');
  };
  splashVideo.addEventListener('error', swapToPoster, true);
  try {
    const playAttempt = splashVideo.play();
    if (playAttempt && playAttempt.catch) playAttempt.catch(swapToPoster);
  } catch (e) { swapToPoster(); }
  setTimeout(() => { if (splashVideo.paused && !splashVideo.ended) swapToPoster(); }, 1200);
}
$('splash').addEventListener('click', hideSplash);
setTimeout(hideSplash, 3000);

/* ---------- login by OTP, no logout ---------- */
function saveSession() {
  try {
    if (authToken) localStorage.setItem('desiToken', authToken);
    if (customer) localStorage.setItem('desiCustomer', JSON.stringify(customer));
  } catch (e) { /* private mode: session lasts for this visit */ }
}
function paintLocBtn() {
  $('topLoc').textContent = (customer && customer.area) || 'Law Gate';
  $('topAddr').textContent = (customer && customer.address) || 'Set your delivery location';
}
function showLoggedIn() {
  $('detailsCard').classList.add('hidden');
  $('menuSection').classList.remove('hidden');
  paintLocBtn();
  $('avatarInitial').textContent = customer && customer.name ? customer.name.trim().charAt(0).toUpperCase() : '';
  refreshOrdersBadge().catch(() => {});
}
function showLogin() {
  $('detailsCard').classList.remove('hidden');
  $('loginBox').classList.remove('hidden');
  $('menuSection').classList.add('hidden');
  $('topLoc').textContent = 'Law Gate';
  $('topAddr').textContent = 'Set your delivery location';
  $('avatarInitial').textContent = '';
}
async function initAuth() {
  if (!authToken) { showLogin(); return; }
  try {
    const res = await fetch('/api/auth/me', { headers: { 'x-desi-token': authToken } });
    if (!res.ok) throw new Error('no session');
    const data = await res.json();
    customer = { ...(customer || {}), ...data.customer };
    if (Array.isArray(data.customer.addresses)) savedAddresses = data.customer.addresses;
    saveSession();
    showLoggedIn();
  } catch (e) {
    authToken = null;
    try { localStorage.removeItem('desiToken'); } catch (err) {}
    showLogin();
  }
}
$('sendOtpBtn').addEventListener('click', async () => {
  const phone = $('loginPhone').value.replace(/\D/g, '').slice(-10);
  $('loginError').textContent = '';
  if (phone.length !== 10) { $('loginError').textContent = 'Please add a valid 10 digit mobile number.'; return; }
  $('sendOtpBtn').disabled = true;
  try {
    const res = await fetch('/api/auth/request-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
    const data = await res.json();
    if (!res.ok) { $('loginError').textContent = data.error || 'Could not send the code.'; return; }
    $('otpStep1').classList.add('hidden');
    $('otpStep2').classList.remove('hidden');
    if (data.demoMode && data.demoCode) {
      $('demoCodeNote').textContent = 'Demo mode: your code is ' + data.demoCode + '. On the live app it arrives on WhatsApp.';
      $('demoCodeNote').classList.remove('hidden');
    } else {
      $('demoCodeNote').classList.add('hidden');
    }
  } catch (e) {
    $('loginError').textContent = 'Could not reach the outlet. Please try again.';
  } finally {
    $('sendOtpBtn').disabled = false;
  }
});
$('resendOtpBtn').addEventListener('click', () => {
  $('otpStep2').classList.add('hidden');
  $('otpStep1').classList.remove('hidden');
  $('otpError').textContent = '';
});
$('verifyOtpBtn').addEventListener('click', async () => {
  const phone = $('loginPhone').value.replace(/\D/g, '').slice(-10);
  const code = $('otpCode').value.trim();
  const name = $('loginName').value.trim();
  $('otpError').textContent = '';
  if (!code) { $('otpError').textContent = 'Please add the code from your phone.'; return; }
  $('verifyOtpBtn').disabled = true;
  try {
    const res = await fetch('/api/auth/verify-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, code, name }) });
    const data = await res.json();
    if (!res.ok) { $('otpError').textContent = data.error || 'That code did not work.'; return; }
    if (data.needsName) {
      $('nameRow').classList.remove('hidden');
      $('otpError').textContent = 'First time here. Please add your name, then tap verify once more.';
      return;
    }
    authToken = data.token;
    customer = { ...(customer || {}), ...data.customer };
    if (Array.isArray(data.customer.addresses)) savedAddresses = data.customer.addresses;
    saveSession();
    showLoggedIn();
    document.querySelector('.menu-intro')?.scrollIntoView({ behavior: 'smooth' });
  } catch (e) {
    $('otpError').textContent = 'Could not reach the outlet. Please try again.';
  } finally {
    $('verifyOtpBtn').disabled = false;
  }
});

/* ---------- location, from the top bar ----------
 * The location lives behind the location line at the top, as a
 * Zomato style address book. Select a location shows the saved
 * addresses; Add Address searches places, offers the current
 * location, nearby places and recent places; picking one opens
 * the delivery details: the map pin, the address details, who to
 * contact, a Home, Work or Other label and an optional door
 * photo. Saved addresses live on the server against the login. */
let savedAddresses = [];
let detPlace = null;
let detReturn = 'add';
let addrLabel = 'Home';
let addrContact = 'self';
let addrPhoto = '';

function locView(name) {
  $('locViewMain').classList.toggle('hidden', name !== 'main');
  $('locViewAdd').classList.toggle('hidden', name !== 'add');
  $('locViewDetails').classList.toggle('hidden', name !== 'details');
  $('locTitle').textContent = name === 'main' ? 'Select a location' : name === 'add' ? 'Add Address' : 'Delivery details';
}
async function openLocModal() {
  if (!customer) return;
  $('locName').value = customer.name || '';
  $('locError').textContent = '';
  $('locUseCurrentSub').textContent = 'Tap to detect where you are';
  $('addUseCurrentSub').textContent = 'Use the place you are at now';
  $('mapPicker').classList.add('hidden');
  locView('main');
  renderSavedAddresses();
  $('locModal').classList.remove('hidden');
  loadAddresses();
}
$('topLocBtn').addEventListener('click', openLocModal);
$('avatarBtn').addEventListener('click', openLocModal);
$('locCloseBtn').addEventListener('click', () => {
  $('locModal').classList.add('hidden');
  if (addrReturnToCheckout) {
    addrReturnToCheckout = false;
    fillCheckoutAddress();
    $('checkoutModal').classList.remove('hidden');
  }
});
$('locBackFromAddBtn').addEventListener('click', () => locView('main'));
$('locBackFromDetailsBtn').addEventListener('click', () => locView(detReturn));
/* The name still edits from the main view: it saves on change,
 * the way it used to save with the old Save button. */
$('locName').addEventListener('change', async () => {
  const name = $('locName').value.trim();
  if (!name || !customer || name === customer.name) return;
  try {
    const res = await fetch('/api/auth/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-desi-token': authToken }, body: JSON.stringify({ name }) });
    const data = await res.json();
    if (!res.ok) { $('locError').textContent = data.error || 'Could not save your name.'; return; }
    customer = { ...customer, ...data.customer };
    if (Array.isArray(data.customer.addresses)) savedAddresses = data.customer.addresses;
    saveSession();
    $('avatarInitial').textContent = customer.name.trim().charAt(0).toUpperCase();
    paintReceiverSelf();
  } catch (e) { /* the name saves again on the next change */ }
});

/* ---------- saved addresses ---------- */
async function loadAddresses() {
  if (!authToken) return;
  try {
    const res = await fetch('/api/auth/addresses', { headers: { 'x-desi-token': authToken } });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.addresses)) {
      savedAddresses = data.addresses;
      renderSavedAddresses();
    }
  } catch (e) { /* the list keeps its last render */ }
}
function haversineClient(aLat, aLng, bLat, bLng) {
  const R = 6371000;
  const rad = d => d * Math.PI / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(2 * R * Math.asin(Math.sqrt(s)));
}
function distanceFromOutlet(a) {
  if (typeof a.lat !== 'number' || typeof a.lng !== 'number') return '';
  const m = haversineClient(MAP_DEFAULT.lat, MAP_DEFAULT.lng, a.lat, a.lng);
  if (m < 1000) return Math.max(10, Math.round(m / 10) * 10) + ' m';
  return (m / 1000).toFixed(1) + ' km';
}
function renderSavedAddresses() {
  const host = $('savedAddrList');
  if (!host) return;
  if (!savedAddresses.length) {
    host.innerHTML = '<p class="addr-empty">No saved addresses yet. Add one and it will be here for your next order.</p>';
    return;
  }
  host.innerHTML = savedAddresses.map(a => {
    const recv = a.contact === 'other'
      ? (a.receiverName || '') + ', ' + (a.receiverPhone || '')
      : (customer ? customer.name || '' : '') + ', ' + (customer ? customer.phone || '' : '');
    const dist = distanceFromOutlet(a);
    return '<div class="addr-card" data-addr="' + escapeHtml(a.id) + '">' +
      '<div class="addr-card-top"><span class="addr-label">' + escapeHtml(a.label) + '</span>' +
      (dist ? '<span class="addr-dist">' + dist + '</span>' : '') +
      '<button type="button" class="addr-remove" data-remove-addr="' + escapeHtml(a.id) + '" aria-label="Remove this address">×</button></div>' +
      '<div class="addr-area">' + escapeHtml(a.area) + '</div>' +
      '<div class="addr-full">' + escapeHtml(a.address) + '</div>' +
      '<div class="addr-recv">' + escapeHtml(recv) + '</div>' +
      '</div>';
  }).join('');
  host.querySelectorAll('[data-addr]').forEach(card => card.addEventListener('click', e => {
    if (e.target.closest('[data-remove-addr]')) return;
    selectSavedAddress(card.dataset.addr);
  }));
  host.querySelectorAll('[data-remove-addr]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    deleteAddress(btn.dataset.removeAddr);
  }));
}
async function selectSavedAddress(id) {
  const a = savedAddresses.find(x => x.id === id);
  if (!a) return;
  try {
    const res = await fetch('/api/auth/addresses/' + encodeURIComponent(id) + '/select', { method: 'POST', headers: { 'x-desi-token': authToken } });
    const data = await res.json();
    if (!res.ok) { $('locError').textContent = data.error || 'Could not select that address.'; return; }
    customer = { ...customer, ...data.customer };
    if (Array.isArray(data.customer.addresses)) savedAddresses = data.customer.addresses;
    if (typeof a.lat === 'number' && typeof a.lng === 'number') {
      customer.lat = a.lat;
      customer.lng = a.lng;
      pendingLoc = { lat: a.lat, lng: a.lng };
    } else {
      delete customer.lat;
      delete customer.lng;
      pendingLoc = null;
    }
    saveSession();
    paintLocBtn();
    $('locModal').classList.add('hidden');
    /* When the address book was opened from checkout, the person
     * lands back on their order with the new address filled in. */
    if (addrReturnToCheckout) {
      addrReturnToCheckout = false;
      fillCheckoutAddress();
      $('checkoutModal').classList.remove('hidden');
    }
  } catch (e) {
    $('locError').textContent = 'Could not reach the outlet. Please try again.';
  }
}
async function deleteAddress(id) {
  try {
    const res = await fetch('/api/auth/addresses/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'x-desi-token': authToken } });
    if (!res.ok) return;
    savedAddresses = savedAddresses.filter(a => a.id !== id);
    renderSavedAddresses();
  } catch (e) { /* the card stays if the outlet cannot be reached */ }
}

/* ---------- recent places on this phone ---------- */
function recentPlaces() {
  try { return JSON.parse(localStorage.getItem('desi_recent_places') || '[]'); } catch (e) { return []; }
}
function rememberPlace(place) {
  if (!place || (!place.name && !place.display)) return;
  try {
    const key = (place.name || '') + '|' + (place.display || '');
    const list = recentPlaces().filter(p => ((p.name || '') + '|' + (p.display || '')) !== key);
    list.unshift({
      name: place.name || '', display: place.display || '',
      lat: typeof place.lat === 'number' ? place.lat : null,
      lng: typeof place.lng === 'number' ? place.lng : null
    });
    localStorage.setItem('desi_recent_places', JSON.stringify(list.slice(0, 5)));
  } catch (e) { /* private mode */ }
}
function renderRecent() {
  const list = recentPlaces();
  $('recentWrap').classList.toggle('hidden', !list.length);
  renderPlaceList($('recentList'), list);
}

/* ---------- add address: search, nearby, current ---------- */
function renderPlaceList(host, places) {
  if (!host) return;
  host.innerHTML = places.map((pl, i) =>
    '<button type="button" class="place-row" data-place="' + i + '">' +
    '<span class="place-row-main"><span class="place-row-name">' + escapeHtml(pl.name || (pl.display ? pl.display.split(',')[0].trim() : 'Pinned point')) + '</span>' +
    '<span class="place-row-addr">' + escapeHtml(pl.display || '') + '</span></span>' +
    (typeof pl.distanceM === 'number' ? '<span class="place-row-dist">' + (pl.distanceM < 1000 ? pl.distanceM + ' m' : (pl.distanceM / 1000).toFixed(1) + ' km') + '</span>' : '') +
    '</button>').join('');
  host.querySelectorAll('[data-place]').forEach(btn => btn.addEventListener('click', () => {
    const pl = places[Number(btn.dataset.place)];
    if (pl) startDetails(pl, { from: 'add' });
  }));
}
let placeSearchTimer = null;
$('addrSearch').addEventListener('input', e => {
  const q = e.target.value.trim();
  clearTimeout(placeSearchTimer);
  if (q.length < 3) { $('addrSearchResults').innerHTML = ''; return; }
  placeSearchTimer = setTimeout(async () => {
    try {
      const r = await fetch('/api/places/search?q=' + encodeURIComponent(q));
      const d = await r.json();
      renderPlaceList($('addrSearchResults'), Array.isArray(d.results) ? d.results : []);
    } catch (err) { $('addrSearchResults').innerHTML = ''; }
  }, 350);
});
async function loadNearby(lat, lng) {
  try {
    const r = await fetch('/api/places/nearby?lat=' + lat + '&lng=' + lng);
    const d = await r.json();
    const places = Array.isArray(d.results) ? d.results : [];
    $('nearbyWrap').classList.toggle('hidden', !places.length);
    if (places.length) renderPlaceList($('nearbyList'), places);
  } catch (e) { $('nearbyWrap').classList.add('hidden'); }
}
$('locAddBtn').addEventListener('click', () => {
  $('addrSearch').value = '';
  $('addrSearchResults').innerHTML = '';
  $('addError').textContent = '';
  renderRecent();
  locView('add');
});
$('addSetOnMapBtn').addEventListener('click', () => {
  startDetails({ name: '', display: '', lat: null, lng: null }, { from: 'add', openMapPicker: true });
});

/* Optional delivery point for live rider tracking. Captured only
 * when the customer taps a location button; never required. */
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
/* Use current location: GPS, then the server names the place,
 * then the delivery details open with that place. */
function useCurrentLocation(subEl, from) {
  if (!navigator.geolocation) { subEl.textContent = 'This phone cannot share its location.'; return; }
  subEl.textContent = 'Getting your location, please allow it on the prompt.';
  navigator.geolocation.getCurrentPosition(
    async pos => {
      const lat = pos.coords.latitude, lng = pos.coords.longitude;
      pendingLoc = { lat, lng };
      customer = { ...customer, lat, lng };
      saveSession();
      let place = { name: '', display: '', lat, lng };
      try {
        const r = await fetch('/api/places/reverse?lat=' + lat + '&lng=' + lng);
        const d = await r.json();
        if (d && (d.name || d.display)) place = { name: d.name || '', display: d.display || '', lat, lng };
      } catch (e) { /* the point still carries the place */ }
      subEl.textContent = place.display || 'Location found';
      loadNearby(lat, lng);
      startDetails(place, { from });
    },
    () => { subEl.textContent = 'Location was not shared. You can still set the point on the map.'; },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
  );
}
$('locUseCurrentBtn').addEventListener('click', () => useCurrentLocation($('locUseCurrentSub'), 'main'));
$('addUseCurrentBtn').addEventListener('click', () => useCurrentLocation($('addUseCurrentSub'), 'add'));
$('coLocBtn').addEventListener('click', () => captureLocation($('coLocStatus')));
$('coMapBtn').addEventListener('click', () => {
  if (!customer) return;
  openLocModal();
  startDetails(
    { name: customer.area || '', display: customer.address || '', lat: hasLoc(customer) ? customer.lat : null, lng: hasLoc(customer) ? customer.lng : null },
    { from: 'main', openMapPicker: true }
  );
});

/* ---------- delivery details ---------- */
function startDetails(place, opts) {
  opts = opts || {};
  detPlace = {
    name: place && place.name ? place.name : '',
    display: place && place.display ? place.display : '',
    lat: place && typeof place.lat === 'number' ? place.lat : null,
    lng: place && typeof place.lng === 'number' ? place.lng : null
  };
  detReturn = opts.from || 'add';
  addrContact = 'self';
  addrLabel = 'Home';
  addrPhoto = '';
  $('addrPhotoInput').value = '';
  $('addrPhotoPreview').removeAttribute('src');
  $('addrPhotoPreview').classList.add('hidden');
  $('detDetails').value = '';
  $('recvName').value = '';
  $('recvPhone').value = '';
  $('detError').textContent = '';
  $('detLocStatus').textContent = '';
  if (detPlace.lat !== null && detPlace.lng !== null) pendingLoc = { lat: detPlace.lat, lng: detPlace.lng };
  paintPlaceCard();
  paintContact();
  paintLabelChips();
  paintReceiverSelf();
  locView('details');
  if (opts.openMapPicker) openMap();
  else $('mapPicker').classList.add('hidden');
}
function paintPlaceCard() {
  if (!detPlace) return;
  const name = detPlace.name || (detPlace.display ? detPlace.display.split(',')[0].trim() : '');
  $('detPlaceName').textContent = name || 'Set your point on the map';
  $('detPlaceAddr').textContent = detPlace.display || (detPlace.lat !== null ? 'Point set on the map' : 'Use current location or set the point on the map');
}
function paintReceiverSelf() {
  $('receiverSelf').innerHTML = '<span class="receiver-line">' +
    escapeHtml(customer && customer.name ? customer.name : '') + ', ' +
    escapeHtml(customer && customer.phone ? customer.phone : '') + '</span>';
}
function paintContact() {
  $('contactSelfBtn').classList.toggle('on', addrContact === 'self');
  $('contactOtherBtn').classList.toggle('on', addrContact === 'other');
  $('receiverSelf').classList.toggle('hidden', addrContact !== 'self');
  $('receiverOther').classList.toggle('hidden', addrContact !== 'other');
}
$('contactSelfBtn').addEventListener('click', () => { addrContact = 'self'; paintContact(); });
$('contactOtherBtn').addEventListener('click', () => { addrContact = 'other'; paintContact(); });
function paintLabelChips() {
  document.querySelectorAll('#labelChips .label-chip').forEach(ch => ch.classList.toggle('on', ch.dataset.label === addrLabel));
}
$('labelChips').addEventListener('click', e => {
  const ch = e.target.closest('[data-label]');
  if (!ch) return;
  addrLabel = ch.dataset.label;
  paintLabelChips();
});
$('addrPhotoInput').addEventListener('change', () => {
  const file = $('addrPhotoInput').files && $('addrPhotoInput').files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 720 / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    addrPhoto = canvas.toDataURL('image/jpeg', 0.72);
    URL.revokeObjectURL(url);
    $('addrPhotoPreview').src = addrPhoto;
    $('addrPhotoPreview').classList.remove('hidden');
  };
  img.onerror = () => { URL.revokeObjectURL(url); $('detError').textContent = 'That image could not be read.'; };
  img.src = url;
});
$('detUseCurrentBtn').addEventListener('click', () => {
  captureLocation($('detLocStatus'), loc => {
    if (detPlace) { detPlace.lat = loc.lat; detPlace.lng = loc.lng; }
    mapCenter = { lat: loc.lat, lng: loc.lng };
    if (!$('mapPicker').classList.contains('hidden')) renderMap();
    $('detLocStatus').textContent = 'Point set from your current location.';
    loadNearby(loc.lat, loc.lng);
    fetch('/api/places/reverse?lat=' + loc.lat + '&lng=' + loc.lng)
      .then(r => r.json())
      .then(d => {
        if (d && (d.name || d.display) && detPlace) {
          detPlace.name = d.name || detPlace.name;
          detPlace.display = d.display || detPlace.display;
          paintPlaceCard();
        }
      })
      .catch(() => {});
  });
});
$('detMapBtn').addEventListener('click', openMap);
$('addrSaveBtn').addEventListener('click', async () => {
  $('detError').textContent = '';
  if (!detPlace) { $('detError').textContent = 'Please pick a place first.'; return; }
  let area = (detPlace.name || (detPlace.display ? detPlace.display.split(',')[0].trim() : '')).trim();
  let display = detPlace.display;
  if (!area && detPlace.lat !== null && detPlace.lng !== null) {
    /* The point is set even if its name is still landing from
     * the lookup: the address saves against the pinned point. */
    display = 'Pinned point at ' + detPlace.lat.toFixed(4) + ', ' + detPlace.lng.toFixed(4);
    area = 'Pinned point';
  }
  if (!area) { $('detError').textContent = 'Please pick a place or set your point on the map first.'; return; }
  const details = $('detDetails').value.trim();
  const address = [display, details].filter(Boolean).join(', ');
  const body = {
    label: addrLabel,
    area,
    address,
    lat: detPlace.lat,
    lng: detPlace.lng,
    contact: addrContact,
    receiverName: addrContact === 'other' ? $('recvName').value.trim() : '',
    receiverPhone: addrContact === 'other' ? $('recvPhone').value.replace(/\D/g, '').slice(-10) : '',
    photo: addrPhoto || ''
  };
  if (addrContact === 'other') {
    if (!body.receiverName) { $('detError').textContent = 'Please add the receiver name.'; return; }
    if (body.receiverPhone.length !== 10) { $('detError').textContent = 'Please add a valid 10 digit receiver phone.'; return; }
  }
  $('addrSaveBtn').disabled = true;
  try {
    const res = await fetch('/api/auth/addresses', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-desi-token': authToken }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) { $('detError').textContent = data.error || 'Could not save the address.'; return; }
    savedAddresses = [...savedAddresses, data.address];
    rememberPlace({ name: area, display, lat: detPlace.lat, lng: detPlace.lng });
    renderSavedAddresses();
    locView('main');
    await selectSavedAddress(data.address.id);
  } catch (e) {
    $('detError').textContent = 'Could not reach the outlet. Please try again.';
  } finally {
    $('addrSaveBtn').disabled = false;
  }
});

/* ---------- map pin picker ----------
 * A lightweight OpenStreetMap tile map with the pin fixed at the
 * centre. The customer drags the map under the pin and saves; the
 * point lands in the same lat and lng the live location uses, so
 * rider tracking works from a map point exactly like a GPS point. */
const MAP_DEFAULT = { lat: 31.2550, lng: 75.7050 };
let mapZ = 17;
let mapCenter = null;
let mapDrag = null;
function mapWorld() { return 256 * Math.pow(2, mapZ); }
function lngToX(lng) { return (lng + 180) / 360 * mapWorld(); }
function latToY(lat) {
  const s = Math.sin(lat * Math.PI / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * mapWorld();
}
function xToLng(x) { return x / mapWorld() * 360 - 180; }
function yToLat(y) {
  const n = Math.PI - 2 * Math.PI * y / mapWorld();
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}
function renderMap() {
  if (!mapCenter) return;
  const stage = $('mapStage');
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H) return;
  const cx = lngToX(mapCenter.lng), cy = latToY(mapCenter.lat);
  const tiles = $('mapTiles');
  tiles.style.transform = '';
  let html = '';
  const x0 = Math.floor((cx - W / 2) / 256), x1 = Math.floor((cx + W / 2) / 256);
  const y0 = Math.floor((cy - H / 2) / 256), y1 = Math.floor((cy + H / 2) / 256);
  const maxT = Math.pow(2, mapZ);
  for (let tx = x0; tx <= x1; tx++) {
    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= maxT) continue;
      const wrapped = ((tx % maxT) + maxT) % maxT;
      html += '<img alt="" draggable="false" src="/api/tiles/' + mapZ + '/' + wrapped + '/' + ty + '.png" style="left:' + (tx * 256 - (cx - W / 2)) + 'px; top:' + (ty * 256 - (cy - H / 2)) + 'px">';
    }
  }
  tiles.innerHTML = html;
}
function openMap() {
  mapCenter = (detPlace && typeof detPlace.lat === 'number' && typeof detPlace.lng === 'number') ? { lat: detPlace.lat, lng: detPlace.lng }
    : hasLoc(customer) ? { lat: customer.lat, lng: customer.lng }
    : (pendingLoc ? { lat: pendingLoc.lat, lng: pendingLoc.lng } : { lat: MAP_DEFAULT.lat, lng: MAP_DEFAULT.lng });
  $('mapPicker').classList.remove('hidden');
  requestAnimationFrame(renderMap);
}
$('mapCancelBtn').addEventListener('click', () => $('mapPicker').classList.add('hidden'));
$('mapZoomIn').addEventListener('click', () => { if (mapZ < 19) { mapZ++; renderMap(); } });
$('mapZoomOut').addEventListener('click', () => { if (mapZ > 15) { mapZ--; renderMap(); } });
$('mapSaveBtn').addEventListener('click', () => {
  if (!mapCenter) return;
  pendingLoc = { lat: Math.round(mapCenter.lat * 1e6) / 1e6, lng: Math.round(mapCenter.lng * 1e6) / 1e6 };
  customer = { ...customer, lat: pendingLoc.lat, lng: pendingLoc.lng };
  saveSession();
  $('mapPicker').classList.add('hidden');
  $('coLocStatus').textContent = 'Location point saved from the map. You can follow your rider live once your order leaves.';
  $('mapStatus').textContent = '';
  if (detPlace) {
    detPlace.lat = pendingLoc.lat;
    detPlace.lng = pendingLoc.lng;
    $('detLocStatus').textContent = 'Point saved from the map.';
    if (!detPlace.name && !detPlace.display) {
      fetch('/api/places/reverse?lat=' + pendingLoc.lat + '&lng=' + pendingLoc.lng)
        .then(r => r.json())
        .then(d => {
          if (!detPlace) return;
          if (d && (d.name || d.display)) {
            detPlace.name = d.name || '';
            detPlace.display = d.display || '';
          } else {
            detPlace.display = 'Pinned point at ' + pendingLoc.lat.toFixed(4) + ', ' + pendingLoc.lng.toFixed(4);
          }
          paintPlaceCard();
        })
        .catch(() => {
          if (detPlace && !detPlace.display) {
            detPlace.display = 'Pinned point at ' + pendingLoc.lat.toFixed(4) + ', ' + pendingLoc.lng.toFixed(4);
            paintPlaceCard();
          }
        });
    }
    paintPlaceCard();
  }
});
const mapStageEl = $('mapStage');
mapStageEl.addEventListener('pointerdown', e => {
  mapDrag = { x: e.clientX, y: e.clientY };
  mapStageEl.setPointerCapture(e.pointerId);
});
mapStageEl.addEventListener('pointermove', e => {
  if (!mapDrag) return;
  $('mapTiles').style.transform = 'translate(' + (e.clientX - mapDrag.x) + 'px,' + (e.clientY - mapDrag.y) + 'px)';
});
mapStageEl.addEventListener('pointerup', e => {
  if (!mapDrag || !mapCenter) { mapDrag = null; return; }
  const dx = e.clientX - mapDrag.x, dy = e.clientY - mapDrag.y;
  mapDrag = null;
  mapCenter = { lat: yToLat(latToY(mapCenter.lat) - dy), lng: xToLng(lngToX(mapCenter.lng) - dx) };
  renderMap();
});

/* ---------- menu ---------- */
async function loadMenu() {
  const res = await fetch('/api/menu');
  const data = await res.json();
  dishes = data.dishes;
  renderMenu();
}
function renderMenu() {
  const host = $('menu');
  host.innerHTML = '';
  const searching = searchQuery.length > 0;
  let shown = 0;
  for (const cat of CATEGORY_ORDER) {
    if (!searching && activeCategory !== 'All' && cat !== activeCategory) continue;
    let list = dishes.filter(d => d.category === cat);
    if (searching) list = list.filter(d => d.name.toLowerCase().includes(searchQuery));
    if (!list.length) continue;
    shown += list.length;
    const title = document.createElement('h2');
    title.className = 'cat-title';
    title.textContent = cat;
    host.appendChild(title);
    const win = document.createElement('p');
    win.className = 'cat-window';
    win.textContent = 'Served ' + list[0].windowLabel;
    host.appendChild(win);
    const grid = document.createElement('div');
    grid.className = 'dish-list';
    for (const d of list) grid.appendChild(dishCard(d));
    host.appendChild(grid);
  }
  if (searching && !shown) {
    const none = document.createElement('p');
    none.className = 'cat-window';
    none.textContent = 'No dish matches your search. Try another name.';
    host.appendChild(none);
  }
  renderHomeBits();
  updateCartBar();
}
/* Home tools from Sam's reference layout: category circles and a
 * Recommendations strip above the menu. Circles filter the menu
 * to one category; the strip carries orderable favourites with
 * the same Add and stepper behaviour as the menu cards. */
function renderHomeBits() {
  const circles = $('catCircles');
  if (circles) {
    const cats = ['All', ...CATEGORY_ORDER];
    circles.innerHTML = cats.map(cat => {
      const rep = cat === 'All' ? null : dishes.find(d => d.category === cat && d.img);
      const bg = cat === 'All'
        ? '<img src="/assets/emblem.png" alt="">'
        : rep ? '<img src="/assets/dishes/' + rep.img + '" alt="">' : '<span>' + escapeHtml(cat.charAt(0)) + '</span>';
      const label = cat === 'South Indian' ? 'South Indian' : cat === 'Evening Thali' ? 'Evening Thali' : cat;
      return '<button class="cat-circle' + (!searchQuery && activeCategory === cat ? ' active' : '') + '" data-cat="' + escapeHtml(cat) + '" type="button">' +
        '<span class="cat-circle-img">' + bg + '</span><span class="cat-circle-label">' + escapeHtml(label) + '</span></button>';
    }).join('');
  }
  const wrap = $('recoWrap');
  const strip = $('recoStrip');
  if (wrap && strip) {
    if (searchQuery) { wrap.classList.add('hidden'); return; }
    const rank = d => d.id === 'masala-dosa' ? 0 : d.id === 'desi-ghee-thali' ? 1 : d.id === 'gulab-jamun' ? 2 : 3;
    const picks = dishes.filter(d => d.available).sort((a, b) => rank(a) - rank(b)).slice(0, 8);
    if (!picks.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    strip.innerHTML = '';
    for (const d of picks) strip.appendChild(recoCard(d));
  }
  renderOrderAgain();
}
/* Order again follows the reference home view: the dishes from
 * this phone's own past orders, offered again as cards. History
 * entries saved before dish ids were kept simply show nothing. */
function renderOrderAgain() {
  const wrap = $('againWrap'), strip = $('againStrip');
  if (!wrap || !strip) return;
  const seen = new Set();
  const picks = [];
  for (const o of myOrders()) {
    for (const id of (o.items || [])) {
      if (seen.has(id)) continue;
      seen.add(id);
      const d = dishes.find(x => x.id === id);
      if (d) picks.push(d);
      if (picks.length >= 8) break;
    }
    if (picks.length >= 8) break;
  }
  if (!picks.length) { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  strip.innerHTML = '';
  for (const d of picks) strip.appendChild(recoCard(d));
}
function recoCard(d) {
  const card = document.createElement('article');
  card.className = 'reco-card';
  const top = d.img
    ? '<img class="reco-photo" data-dish="' + d.id + '" src="/assets/dishes/' + d.img + '" alt="' + escapeHtml(d.name) + '">'
    : '<div class="reco-photo reco-tile" data-dish="' + d.id + '">' + escapeHtml(d.name.charAt(0)) + '</div>';
  const qty = cart.get(d.id) || 0;
  const action = qty === 0
    ? '<button class="btn-add small" data-add="' + d.id + '">ADD</button>'
    : '<div class="stepper small"><button data-dec="' + d.id + '">−</button><span>' + qty + '</span><button data-inc="' + d.id + '">+</button></div>';
  card.innerHTML =
    '<div class="reco-media">' + top + '<div class="reco-action">' + action + '</div></div>' +
    '<div class="reco-name" data-dish="' + d.id + '">' + escapeHtml(d.name) + '</div>' +
    '<div class="reco-meta">' + escapeHtml(d.category) + '</div>' +
    '<div class="reco-foot"><span class="dish-price">' + rs(d.price) + '</span></div>';
  return card;
}
/* Dish rows follow the Zomato layout Sam chose: name, serving
 * window and price on the left, a square photo on the right with
 * the ADD or stepper overlapping its bottom edge. A dish outside
 * its hours keeps its photo dimmed and shows when it opens. */
function dishCard(d) {
  const card = document.createElement('article');
  card.className = 'dish-row' + (d.available ? '' : ' locked');
  const top = d.img
    ? '<img class="dish-round" data-dish="' + d.id + '" src="/assets/dishes/' + d.img + '" alt="' + escapeHtml(d.name) + '" loading="lazy">'
    : '<div class="dish-round dish-tile-round" data-dish="' + d.id + '">' + escapeHtml(d.name.charAt(0)) + '</div>';
  const qty = cart.get(d.id) || 0;
  let action;
  if (!d.available) action = '<span class="off-tag">Opens later</span>';
  else if (qty === 0) action = '<button class="btn-add" data-add="' + d.id + '">ADD</button>';
  else action = '<div class="stepper"><button data-dec="' + d.id + '">−</button><span>' + qty + '</span><button data-inc="' + d.id + '">+</button></div>';
  card.innerHTML =
    '<div class="dish-info" data-dish="' + d.id + '">' +
      '<div class="dish-name"><span class="vegdot"><span></span></span>' + escapeHtml(d.name) + '</div>' +
      '<div class="dish-window">' + d.windowLabel + '</div>' +
      '<div class="avail ' + (d.available ? 'open' : 'locked') + '">' + d.availabilityLabel + '</div>' +
      '<div class="dish-price">' + rs(d.price) + '</div>' +
    '</div>' +
    '<div class="dish-media">' + top + '<div class="dish-action">' + action + '</div></div>';
  return card;
}
/* Dish detail sheet. The pattern comes from a reference reel Sam
 * shared: tap a dish and it opens up with its photo, price, serving
 * window and what is inside, with the quantity and add control on
 * the same sheet. Only facts the app already holds are shown. */
let dishSheetId = null;
function openDish(id) {
  const d = dishes.find(x => x.id === id);
  if (!d) return;
  dishSheetId = id;
  renderDishSheet();
  $('dishModal').classList.remove('hidden');
}
function renderDishSheet() {
  if (!dishSheetId) return;
  const d = dishes.find(x => x.id === dishSheetId);
  if (!d) return;
  const qty = cart.get(d.id) || 0;
  let action;
  if (!d.available) action = '<span class="off-tag">Opens later</span>';
  else if (qty === 0) action = '<button class="btn-add" data-add="' + d.id + '">ADD · ' + rs(d.price) + '</button>';
  else action = '<div class="stepper"><button data-dec="' + d.id + '">−</button><span>' + qty + '</span><button data-inc="' + d.id + '">+</button></div><span class="sheet-total">' + rs(d.price * qty) + '</span>';
  const hero = d.img
    ? '<img class="dish-hero" src="/assets/dishes/' + d.img + '" alt="' + escapeHtml(d.name) + '">'
    : '<div class="dish-hero dish-tile-hero">' + escapeHtml(d.name.charAt(0)) + '</div>';
  $('dishSheetBody').innerHTML =
    hero +
    '<div class="dish-name sheet-name"><span class="vegdot"><span></span></span>' + escapeHtml(d.name) + '</div>' +
    '<div class="dish-window">' + escapeHtml(d.category) + ' · ' + d.windowLabel + '</div>' +
    '<div class="avail ' + (d.available ? 'open' : 'locked') + '">' + d.availabilityLabel + '</div>' +
    '<div class="sheet-price">' + rs(d.price) + '</div>' +
    (d.inside && d.inside.length ? '<p class="inside-label">What is inside</p><p class="inside-text">' + d.inside.map(escapeHtml).join(', ') + '</p>' : '') +
    '<div class="sheet-action">' + action + '</div>';
}
function refreshDishSheetIfOpen() {
  if (dishSheetId && !$('dishModal').classList.contains('hidden')) renderDishSheet();
}
function closeDishSheet() {
  $('dishModal').classList.add('hidden');
  dishSheetId = null;
}
$('dishCloseBtn').addEventListener('click', closeDishSheet);
$('dishModal').addEventListener('click', e => { if (e.target === $('dishModal')) closeDishSheet(); });

document.addEventListener('click', e => {
  const add = e.target.closest('[data-add]');
  const inc = e.target.closest('[data-inc]');
  const dec = e.target.closest('[data-dec]');
  const reco = e.target.closest('[data-reco]');
  const catBtn = e.target.closest('[data-cat]');
  const trackBtn = e.target.closest('[data-track-order]');
  const dishTap = e.target.closest('[data-dish]');
  if (add) { cart.set(add.dataset.add, 1); renderMenu(); refreshCheckoutIfOpen(); }
  if (inc) { cart.set(inc.dataset.inc, Math.min(20, (cart.get(inc.dataset.inc) || 0) + 1)); renderMenu(); refreshCheckoutIfOpen(); }
  if (dec) {
    const q = (cart.get(dec.dataset.dec) || 0) - 1;
    if (q <= 0) cart.delete(dec.dataset.dec); else cart.set(dec.dataset.dec, q);
    renderMenu(); refreshCheckoutIfOpen();
  }
  if (add || inc || dec) refreshDishSheetIfOpen();
  if (dishTap && !add && !inc && !dec) openDish(dishTap.dataset.dish);
  if (reco) {
    cart.set(reco.dataset.reco, (cart.get(reco.dataset.reco) || 0) + 1);
    renderMenu();
    renderCheckout();
  }
  if (catBtn) {
    activeCategory = catBtn.dataset.cat;
    searchQuery = '';
    const s = $('dishSearch'); if (s) s.value = '';
    renderMenu();
    $('menu').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (trackBtn) {
    $('ordersModal').classList.add('hidden');
    openTrack(trackBtn.dataset.trackOrder);
  }
});

/* ---------- home tools: search, reco arrows, my orders ---------- */
$('dishSearch').addEventListener('input', e => {
  searchQuery = e.target.value.trim().toLowerCase();
  renderMenu();
});
$('offerCtaBtn').addEventListener('click', () => $('menu').scrollIntoView({ behavior: 'smooth', block: 'start' }));
$('recoPrev').addEventListener('click', () => $('recoStrip').scrollBy({ left: -320, behavior: 'smooth' }));
$('recoNext').addEventListener('click', () => $('recoStrip').scrollBy({ left: 320, behavior: 'smooth' }));
$('avatarBtn').addEventListener('click', () => $('detailsCard').scrollIntoView({ behavior: 'smooth' }));
function myOrders() {
  try { return JSON.parse(localStorage.getItem('desiMyOrders') || '[]'); } catch (e) { return []; }
}
function saveMyOrder(id, total, dishIds) {
  try {
    const list = myOrders().filter(o => String(o.id) !== String(id));
    list.unshift({ id, total, at: Date.now(), items: Array.isArray(dishIds) ? dishIds : [] });
    localStorage.setItem('desiMyOrders', JSON.stringify(list.slice(0, 20)));
  } catch (e) { /* private mode */ }
}
function myOrderCard(o, live) {
  const trackBtn = '<button class="btn-ghost small" data-track-order="' + escapeHtml(String(o.id)) + '" type="button">Track live</button>';
  if (!live) {
    const when = new Date(o.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    return '<div class="my-order-card"><div class="moc-head"><span class="moc-id">Order #' + escapeHtml(String(o.id)) + '</span>' +
      '<span class="moc-when">' + when + '</span></div>' +
      '<div class="moc-foot"><span>Total</span><span class="moc-total">' + rs(o.total) + '</span>' + trackBtn + '</div></div>';
  }
  const m = stageMeta(live.status);
  const items = live.items.map(i =>
    '<div class="moc-item"><span>' + escapeHtml(i.name) + ' × ' + i.qty + '</span><span>' + rs(i.lineTotal) + '</span></div>').join('');
  return '<div class="my-order-card"><div class="moc-head"><span class="moc-id">Order #' + escapeHtml(String(o.id)) + '</span>' +
    '<span class="moc-pill">' + m.pill + '</span></div>' +
    '<div class="moc-items">' + items + '</div>' + stageBanner(live) +
    '<div class="moc-foot"><span>Total</span><span class="moc-total">' + rs(live.total) + '</span>' + trackBtn + '</div></div>';
}
async function openMyOrders() {
  const list = myOrders();
  $('myOrdersList').innerHTML = list.length
    ? list.map(o => myOrderCard(o, null)).join('')
    : '<p class="section-intro">No orders yet on this phone. Your orders will appear here once you place one.</p>';
  $('ordersModal').classList.remove('hidden');
  if (!list.length || !customer || !customer.phone) return;
  const phone = String(customer.phone).replace(/\D/g, '');
  const live = await Promise.all(list.map(async o => {
    try {
      const r = await fetch('/api/track?order=' + encodeURIComponent(o.id) + '&phone=' + encodeURIComponent(phone));
      if (!r.ok) return null;
      const d = await r.json();
      return d.order || null;
    } catch (e) { return null; }
  }));
  if ($('ordersModal').classList.contains('hidden')) return;
  $('myOrdersList').innerHTML = list.map((o, i) => myOrderCard(o, live[i])).join('');
}
$('myOrdersBtn').addEventListener('click', openMyOrders);
$('closeOrdersBtn').addEventListener('click', () => $('ordersModal').classList.add('hidden'));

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
  if (!count) { $('cartBar').classList.add('hidden'); const lp0 = $('livePill'); if (lp0) lp0.classList.remove('above-cart'); return; }
  $('cartBar').classList.remove('hidden');
  const lp1 = $('livePill'); if (lp1) lp1.classList.add('above-cart');
  $('cartCount').textContent = count + (count === 1 ? ' item' : ' items');
  $('cartTotal').textContent = rs(itemsTotal());
}
/* Drinks are served in cups and carried as they are, so packing
 * is only asked for the items that can be packed. */
function isPackable(d) { return d.category !== 'Drinks'; }
function platesItems() {
  return cartEntries().filter(e => isPackable(e.dish) && itemPacking[e.dish.id] === 'plates');
}
function packingCharge() {
  return packingPrices.normalDelivery + packingPrices.platesPerItem * platesItems().length;
}
/* Recommendations: available dishes that go well with the order
 * and are not already in it. Drinks and sweets first, then breads. */
function recommendations() {
  const inCart = new Set(cart.keys());
  const pool = dishes.filter(d => d.available && !inCart.has(d.id));
  const rank = d => d.category === 'Drinks' ? 0 : d.id === 'gulab-jamun' ? 1 : d.category === 'Breads' ? 2 : 3;
  return pool.sort((a, b) => rank(a) - rank(b)).slice(0, 3);
}
function refreshCheckoutIfOpen() {
  if (!$('checkoutModal').classList.contains('hidden')) renderCheckout();
}
function renderCheckout() {
  const host = $('checkoutLines');
  const entries = cartEntries();
  if (!entries.length) {
    $('checkoutModal').classList.add('hidden');
    updateCartBar();
    return;
  }
  let html = '';
  entries.forEach(e => {
    const choice = itemPacking[e.dish.id] === 'plates' ? 'plates' : 'normal';
    html += '<div class="co-row"><div class="co-main"><span class="co-name">' + escapeHtml(e.dish.name) + '</span>' +
      (isPackable(e.dish)
        ? '<span class="pack-toggle" data-id="' + e.dish.id + '"><button type="button" data-pack="normal" class="' + (choice === 'normal' ? 'on' : '') + '">Normal</button><button type="button" data-pack="plates" class="' + (choice === 'plates' ? 'on' : '') + '">Plates ' + rs(packingPrices.platesPerItem) + '</button></span>'
        : '<small class="co-nopack">No packing needed</small>') +
      '</div><div class="co-side"><span class="co-top"><span class="co-price">' + rs(e.dish.price * e.qty) + '</span>' +
      '<button class="co-remove" data-remove="' + e.dish.id + '" type="button" aria-label="Remove ' + escapeHtml(e.dish.name) + '">\u00D7</button></span>' +
      '<div class="stepper small"><button data-dec="' + e.dish.id + '" type="button">\u2212</button><span>' + e.qty + '</span><button data-inc="' + e.dish.id + '" type="button">+</button></div></div></div>';
  });
  host.innerHTML = html;
  host.querySelectorAll('.pack-toggle button').forEach(b => b.addEventListener('click', () => {
    itemPacking[b.parentElement.dataset.id] = b.dataset.pack;
    renderCheckout();
  }));
  host.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => {
    cart.delete(b.dataset.remove);
    delete itemPacking[b.dataset.remove];
    renderMenu();
    renderCheckout();
  }));
  const recos = recommendations();
  if (recos.length) {
    $('recoBox').innerHTML = '<h3 class="packing-title">Goes well with your order</h3>' +
      recos.map(d => '<div class="line-row reco-row"><span>' + escapeHtml(d.name) + ' <small>' + rs(d.price) + '</small></span><button class="btn-ghost small" data-reco="' + d.id + '" type="button">Add</button></div>').join('');
  } else {
    $('recoBox').innerHTML = '';
  }
  renderBill();
}
function renderBill() {
  const items = itemsTotal();
  const pack = packingCharge();
  const plated = platesItems().length;
  $('billBox').innerHTML =
    '<div class="line-row"><span>Items total</span><span>' + rs(items) + '</span></div>' +
    '<div class="line-row"><span>Normal packing and delivery</span><span>' + rs(packingPrices.normalDelivery) + '</span></div>' +
    (plated ? '<div class="line-row"><span>Plates packing (' + plated + (plated === 1 ? ' item' : ' items') + ')</span><span>' + rs(packingPrices.platesPerItem * plated) + '</span></div>' : '') +
    '<div class="line-row bill-total"><span>Total</span><span>' + rs(items + pack) + '</span></div>';
  $('placeOrderBtn').textContent = 'Pay ' + rs(items + pack) + ' and confirm order';
}
/* ---------- checkout address choice ----------
 * At checkout the person picks where this order goes: one of the
 * saved addresses, a new one through the address book, or the
 * fields typed by hand. Picking a saved address fills the fields
 * and the delivery point, and the choice is saved on the profile
 * so it stays the current address. */
let addrReturnToCheckout = false;
function fillCheckoutAddress() {
  $('coArea').value = customer.area || '';
  $('coAddress').value = customer.address || '';
  pendingLoc = hasLoc(customer) ? { lat: customer.lat, lng: customer.lng } : pendingLoc;
  $('coLocStatus').textContent = pendingLoc
    ? 'Location saved. You can follow your rider live once your order leaves.'
    : 'Your location also lets you follow your rider live.';
  renderCoAddresses();
}
function renderCoAddresses() {
  const host = $('coAddrList');
  if (!host) return;
  if (!savedAddresses.length) { host.innerHTML = ''; return; }
  const area = $('coArea').value.trim(), address = $('coAddress').value.trim();
  host.innerHTML = savedAddresses.map(a => {
    const sel = a.area === area && a.address === address;
    const recv = a.contact === 'other'
      ? (a.receiverName || '') + ', ' + (a.receiverPhone || '')
      : (customer ? customer.name || '' : '') + ', ' + (customer ? customer.phone || '' : '');
    return '<div class="addr-card co-addr-card' + (sel ? ' selected' : '') + '" data-co-addr="' + escapeHtml(a.id) + '">' +
      '<div class="addr-card-top"><span class="addr-label">' + escapeHtml(a.label) + '</span>' +
      (sel ? '<span class="co-addr-sel">Deliver here</span>' : '') + '</div>' +
      '<div class="addr-area">' + escapeHtml(a.area) + '</div>' +
      '<div class="addr-full">' + escapeHtml(a.address) + '</div>' +
      '<div class="addr-recv">' + escapeHtml(recv) + '</div>' +
      '</div>';
  }).join('');
  host.querySelectorAll('[data-co-addr]').forEach(card => card.addEventListener('click', () => chooseCoAddress(card.dataset.coAddr)));
}
async function chooseCoAddress(id) {
  const a = savedAddresses.find(x => x.id === id);
  if (!a) return;
  $('coArea').value = a.area || '';
  $('coAddress').value = a.address || '';
  pendingLoc = (typeof a.lat === 'number' && typeof a.lng === 'number') ? { lat: a.lat, lng: a.lng } : null;
  $('coLocStatus').textContent = pendingLoc
    ? 'Location saved. You can follow your rider live once your order leaves.'
    : 'Your location also lets you follow your rider live.';
  $('orderError').textContent = '';
  renderCoAddresses();
  /* The pick also becomes the current address on the profile. */
  try {
    const res = await fetch('/api/auth/addresses/' + encodeURIComponent(id) + '/select', { method: 'POST', headers: { 'x-desi-token': authToken } });
    const data = await res.json();
    if (res.ok && data.customer) {
      customer = { ...customer, ...data.customer };
      if (Array.isArray(data.customer.addresses)) savedAddresses = data.customer.addresses;
      saveSession();
      paintLocBtn();
    }
  } catch (e) { /* the fields above already carry the choice for this order */ }
}
$('coAddAddrBtn').addEventListener('click', () => {
  addrReturnToCheckout = true;
  $('checkoutModal').classList.add('hidden');
  openLocModal();
});
$('coArea').addEventListener('input', renderCoAddresses);
$('coAddress').addEventListener('input', renderCoAddresses);
$('viewCartBtn').addEventListener('click', () => {
  if (!customer || !authToken) {
    showLogin();
    $('loginError').textContent = 'Please login first to place your order.';
    $('detailsCard').scrollIntoView({ behavior: 'smooth' });
    return;
  }
  $('orderError').textContent = '';
  fillCheckoutAddress();
  renderCheckout();
  $('checkoutModal').classList.remove('hidden');
  loadAddresses().then(() => { if (!$('checkoutModal').classList.contains('hidden')) renderCoAddresses(); });
  if (!pendingLoc) captureLocation($('coLocStatus'));
});
$('closeCheckoutBtn').addEventListener('click', () => $('checkoutModal').classList.add('hidden'));

/* Pay to confirm, Razorpay test mode like the Demo. The order is
 * created as Payment pending; it is confirmed only after the
 * payment signature verifies on the server. If the payment sheet
 * is closed or fails, the same pending order is reused on the
 * next tap, as long as the cart has not changed. */
let pendingOrder = null; // { id, signature }
function cartSignature(payload) { return JSON.stringify(payload); }
function loadRazorpay() {
  return new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('checkout load failed'));
    document.head.appendChild(s);
  });
}
function finishPaidOrder(order, paidText) {
  pendingOrder = null;
  saveMyOrder(order.id, order.total, (order.items || []).map(i => i.dishId));
  refreshOrdersBadge().catch(() => {});
  cart.clear();
  updateCartBar();
  renderMenu();
  $('checkoutModal').classList.add('hidden');
  lastOrderId = order.id;
  $('successText').textContent = 'Order number ' + order.id + '. ' + paidText;
  $('successModal').classList.remove('hidden');
}
async function startPayment(order) {
  const cfgRes = await fetch('/api/pay/config');
  const cfg = await cfgRes.json();
  if (!cfg.configured) {
    /* Demo payment: while the outlet has not added its Razorpay
     * keys, one tap on the pay button completes the payment so
     * the full order flow can be tried end to end. */
    const dRes = await fetch('/api/orders/' + order.id + '/pay/demo', { method: 'POST', headers: { 'x-desi-token': authToken } });
    const d = await dRes.json();
    if (!dRes.ok) { $('orderError').textContent = d.error || 'Payment could not be completed.'; return; }
    finishPaidOrder(order, 'Paid ' + rs(order.total) + ' (demo payment). Status: Order placed.');
    return;
  }
  const payRes = await fetch('/api/orders/' + order.id + '/pay', { method: 'POST', headers: { 'x-desi-token': authToken } });
  const pay = await payRes.json();
  if (!payRes.ok) { $('orderError').textContent = pay.error || 'Payment could not start.'; return; }
  await loadRazorpay();
  const rzp = new Razorpay({
    key: pay.keyId,
    amount: pay.amount,
    currency: pay.currency || 'INR',
    order_id: pay.orderId,
    name: 'Desi And Delicious',
    description: 'Order ' + order.id,
    prefill: { name: customer.name, contact: customer.phone },
    theme: { color: '#0C231A' },
    handler: async resp => {
      try {
        const vRes = await fetch('/api/orders/' + order.id + '/pay/verify', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-desi-token': authToken },
          body: JSON.stringify(resp)
        });
        const v = await vRes.json();
        if (!vRes.ok) { $('orderError').textContent = v.error || 'Payment could not be verified.'; return; }
        finishPaidOrder(order, 'Paid ' + rs(order.total) + ' online. Status: Order placed.');
      } catch (e) {
        $('orderError').textContent = 'Payment result could not be checked. Please track your order before paying again.';
      }
    },
    modal: {
      ondismiss: () => {
        $('orderError').textContent = 'Payment was not completed, so your order is not confirmed yet. Tap the pay button to try again.';
      }
    }
  });
  rzp.open();
}
$('placeOrderBtn').addEventListener('click', async () => {
  const entries = cartEntries();
  if (!entries.length) { $('orderError').textContent = 'Your cart is empty.'; return; }
  const area = $('coArea').value.trim();
  const address = $('coAddress').value.trim();
  if (!area && !pendingLoc) { $('orderError').textContent = 'Please add your PG name, or tap Use my location.'; return; }
  if (!address && !pendingLoc) { $('orderError').textContent = 'Please add your delivery address, or tap Use my location.'; return; }
  const orderCustomer = { name: customer.name, phone: customer.phone, area, address };
  if (pendingLoc) { orderCustomer.lat = pendingLoc.lat; orderCustomer.lng = pendingLoc.lng; }
  const payload = {
    customer: orderCustomer,
    items: entries.map(e => ({ dishId: e.dish.id, qty: e.qty })),
    packing: { type: 'peritem', platesItems: platesItems().map(e => e.dish.id) }
  };
  $('placeOrderBtn').disabled = true;
  $('orderError').textContent = '';
  try {
    let order;
    if (pendingOrder && pendingOrder.signature === cartSignature(payload)) {
      order = pendingOrder.order;
    } else {
      const res = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-desi-token': authToken }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) { $('orderError').textContent = data.error || 'Could not place the order.'; return; }
      order = data.order;
      pendingOrder = { order, signature: cartSignature(payload) };
      customer = { ...customer, area: area || customer.area, address: address || customer.address };
      if (pendingLoc) { customer.lat = pendingLoc.lat; customer.lng = pendingLoc.lng; }
      saveSession();
      showLoggedIn();
    }
    await startPayment(order);
  } catch (e) {
    $('orderError').textContent = 'Could not reach the outlet. Please try again.';
  } finally {
    $('placeOrderBtn').disabled = false;
  }
});
$('successDoneBtn').addEventListener('click', () => $('successModal').classList.add('hidden'));
$('successTrackBtn').addEventListener('click', () => {
  $('successModal').classList.add('hidden');
  if (lastOrderId) openTrack(lastOrderId);
});

/* ---------- outlet settings ---------- */
async function loadSettings() {
  const res = await fetch('/api/settings');
  const data = await res.json();
  const s = data.settings;
  if (!s) return;
  if (s.packing) packingPrices = { normalDelivery: s.packing.normalDelivery ?? 10, platesDelivery: s.packing.platesDelivery ?? 20, platesPerItem: s.packing.platesPerPlate ?? 20 };
  if (s.tagline) document.querySelector('.tagline').textContent = s.tagline;
  if (s.mealsLine) document.querySelector('.brand-meals').textContent = s.mealsLine;
  if (s.locationLine) document.querySelector('.hero-eyebrow').textContent = s.locationLine;
}

/* ---------- track your order ---------- */
const TRACK_FLOW = ['Placed', 'Accepted', 'Preparing', 'Out for delivery', 'Delivered'];
const TRACK_LABEL = {
  'Placed': 'Order placed', 'Accepted': 'Food accepted', 'Preparing': 'Cooking',
  'Out for delivery': 'Picked up', 'Delivered': 'Delivered'
};
/* The order stage as the customer sees it, in the PerfectManus
 * Demo card style: a short pill word, a banner title with a line
 * under it, and five progress segments that fill as food moves
 * accepted, cooking, picked and delivered. */
const STAGE_META = {
  'Payment pending': { pill: 'Waiting', title: 'Waiting for payment', sub: 'Pay online to confirm your order', seg: 0 },
  'Placed': { pill: 'Received', title: 'Order placed', sub: 'We have sent it to the kitchen', seg: 1 },
  'Accepted': { pill: 'Accepted', title: 'Food accepted', sub: 'The kitchen has accepted your order', seg: 2 },
  'Preparing': { pill: 'Cooking', title: 'Cooking', sub: 'Your food is being cooked fresh', seg: 3 },
  'Ready': { pill: 'Ready', title: 'Food ready', sub: 'Your food is ready. The delivery partner will pick it up shortly', seg: 4 },
  'Out for delivery': { pill: 'On the way', title: 'Picked up', sub: 'Your order is on the way to you', seg: 5 },
  'Delivered': { pill: 'Delivered', title: 'Delivered', sub: 'Enjoy your meal', seg: 6 },
  'Cancelled': { pill: 'Cancelled', title: 'Order cancelled', sub: 'The restaurant could not take this order', seg: 0 }
};
function stageMeta(status) { return STAGE_META[status] || STAGE_META['Placed']; }
const SCOOTY_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.8" cy="17.6" r="2.3"/><circle cx="18.4" cy="17.6" r="2.3"/><path d="M5.8 17.6h6.6M12.4 17.6l-1.7-5.4H8.4M10.7 12.2h3.2l2.2 3.6M13.9 12.2l1.9-5.6h2.1"/></svg>';
/* The stage visual follows the journey Sam asked for: while
 * cooking, a pot with rising steam; when ready, a serving dome;
 * when picked and on the way, the delivery scooty; at the end, a
 * simple green tick. */
function stageVisual(status) {
  if (status === 'Preparing') {
    return '<span class="cook-pot"><span class="steam s1"></span><span class="steam s2"></span><span class="steam s3"></span><span class="pot-lid"></span><span class="pot-body"></span></span>';
  }
  if (status === 'Ready') {
    return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 15.5a8 8 0 0 1 16 0"/><path d="M2.5 19.5h19"/><path d="M12 7.5V6"/><circle cx="12" cy="4.8" r="1.1"/></svg>';
  }
  if (status === 'Out for delivery') return '<span class="stage-scooty">' + SCOOTY_SVG + '</span>';
  if (status === 'Delivered') {
    return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="M8.4 12.4l2.5 2.5 4.8-5.4"/></svg>';
  }
  if (status === 'Cancelled') {
    return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="8.6"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 3h12v18l-2-1.6L14 21l-2-1.6L10 21l-2-1.6L6 21z"/><path d="M9 8h6M9 12h6"/></svg>';
}
function stageBanner(o) {
  const m = stageMeta(o.status);
  let segs = '';
  for (let i = 1; i <= 6; i++) segs += '<span class="seg' + (i <= m.seg ? ' on' : '') + '"></span>';
  return '<div class="stage-banner"><div class="stage-icon">' + stageVisual(o.status) +
    '</div><div class="stage-text"><div class="stage-title">' + m.title + '</div>' +
    '<div class="stage-sub">' + m.sub + '</div><div class="seg-bar">' + segs + '</div></div></div>';
}
/* Tracking opens from My Orders or the order success screen.
 * The phone is already logged in, so there is no order number
 * form. currentTrack remembers which order the refresh button
 * and the live timer are following. */
let currentTrack = null;
function openTrack(orderId) {
  if (!orderId || !customer || !customer.phone) return;
  currentTrack = { id: String(orderId), phone: customer.phone };
  $('trackEmpty').classList.add('hidden');
  $('trackResult').innerHTML = '<div class="skel skel-banner"></div><div class="skel skel-map"></div><div class="skel skel-line"></div><div class="skel skel-line short"></div>';
  $('trackResult').classList.remove('hidden');
  $('trackModal').classList.remove('hidden');
  trackOrder();
}
function closeTrack() {
  $('trackModal').classList.add('hidden');
  if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
  currentTrack = null;
}
$('closeTrackBtn').addEventListener('click', closeTrack);
/* The separate Track option on the home screen: it follows this
 * phone's latest order, or explains there is nothing to track yet. */
$('trackOpenBtn').addEventListener('click', () => {
  const list = myOrders();
  if (!list.length || !customer || !customer.phone) {
    currentTrack = null;
    $('trackError').textContent = '';
    $('trackResult').classList.add('hidden');
    $('trackEmpty').classList.remove('hidden');
    $('trackModal').classList.remove('hidden');
    return;
  }
  openTrack(list[0].id);
});
/* The notification sign on My Orders: how many of this phone's
 * orders are still on their way. It refreshes on open, after a
 * new order, and while the app sits open. */
/* The floating tracking pill on the home screen: while any of
 * this phone's orders is still moving, the pill stays docked
 * above the bottom of the home screen with the live stage and,
 * once the rider is out, the time left. Tapping it opens the
 * full track view. It rides on the same refresh as the My
 * Orders badge, every 30 seconds. */
let livePillOrderId = null;
function paintLivePill(info) {
  const pill = $('livePill');
  if (!pill) return;
  if (!info) { pill.classList.add('hidden'); livePillOrderId = null; return; }
  livePillOrderId = info.id;
  $('livePillText').textContent = info.text;
  const badge = $('livePillBadge');
  badge.textContent = info.badge || '';
  badge.style.display = info.badge ? '' : 'none';
  pill.classList.remove('hidden');
}
async function refreshOrdersBadge() {
  const badge = $('ordersBadge');
  if (!badge) return;
  const list = myOrders();
  if (!list.length || !customer || !customer.phone) { badge.classList.add('hidden'); paintLivePill(null); return; }
  const phone = String(customer.phone).replace(/\D/g, '');
  const found = new Array(list.length).fill(null);
  await Promise.all(list.map(async (o, i) => {
    try {
      const r = await fetch('/api/track?order=' + encodeURIComponent(o.id) + '&phone=' + encodeURIComponent(phone));
      if (!r.ok) return;
      const d = await r.json();
      if (d.order) found[i] = d.order;
    } catch (e) { /* a failed check simply does not count */ }
  }));
  const actives = found.filter(o => o && o.status !== 'Delivered' && o.status !== 'Cancelled');
  if (actives.length > 0) { badge.textContent = String(actives.length); badge.classList.remove('hidden'); }
  else badge.classList.add('hidden');
  const first = actives[0] || null;
  if (!first) { paintLivePill(null); return; }
  const stageText = { 'Placed': 'Order placed', 'Accepted': 'Kitchen is cooking', 'Preparing': 'Kitchen is cooking', 'Ready': 'Food is ready', 'Out for delivery': 'Order on the way' }[first.status] || first.status;
  let pillBadge = '';
  if (first.status === 'Out for delivery' && first.rider && first.rider.distanceMeters !== null && first.rider.distanceMeters !== undefined) {
    pillBadge = etaLabel(first.rider.distanceMeters).replace(/^About /, '').replace(/ left$/, '');
  }
  paintLivePill({ id: first.id, text: 'Desi & Delicious, ' + stageText.charAt(0).toLowerCase() + stageText.slice(1), badge: pillBadge });
}
setInterval(() => { refreshOrdersBadge().catch(() => {}); }, 30000);
$('livePill').addEventListener('click', () => { if (livePillOrderId) openTrack(livePillOrderId); });
async function trackOrder(silent) {
  if (!currentTrack) return;
  const id = currentTrack.id;
  const phone = String(currentTrack.phone).replace(/\D/g, '');
  if (!silent) {
    $('trackError').textContent = '';
    if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
  }
  try {
    const res = await fetch('/api/track?order=' + encodeURIComponent(id) + '&phone=' + encodeURIComponent(phone));
    const data = await res.json();
    if (!res.ok) { if (!silent) $('trackError').textContent = data.error || 'Order not found.'; return; }
    renderTrack(data.order);
  } catch (e) {
    if (!silent) $('trackError').textContent = 'Could not reach the outlet. Please try again.';
  }
}
/* The track view is a live timing update: while the order is
 * still moving it refreshes itself every 12 seconds, so the
 * status and the rider's distance stay current without the
 * customer tapping anything. The timer stops once delivered. */
let trackTimer = null;
let lastTrackRider = null;
function manageTrackTimer(status) {
  if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
  if (status !== 'Delivered' && status !== 'Cancelled') {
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
/* Time left comes from the live distance: a delivery partner in
 * this area covers roughly 20 km in an hour, so the minutes left
 * are the distance divided by about 333 metres per minute. */
function etaLabel(m) {
  if (m === null || m === undefined) return '';
  if (m <= 100) return 'Arriving now';
  const mins = Math.max(1, Math.ceil(m / 333));
  return 'About ' + mins + (mins === 1 ? ' min' : ' mins') + ' left';
}
function wX(lng, w) { return (lng + 180) / 360 * w; }
function wY(lat, w) {
  const sn = Math.sin(lat * Math.PI / 180);
  return (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * w;
}
/* The live track map: real map tiles under two pins, the delivery
 * partner and the customer's own point, fitted so both are seen. */
function paintTrackMap() {
  const el = $('trackMap');
  if (!el) return;
  const rLat = parseFloat(el.dataset.rlat), rLng = parseFloat(el.dataset.rlng);
  if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) return;
  const hLat = parseFloat(el.dataset.hlat), hLng = parseFloat(el.dataset.hlng);
  const hasHome = Number.isFinite(hLat) && Number.isFinite(hLng);
  const W = el.clientWidth, H = el.clientHeight;
  if (!W || !H) return;
  let z = 16;
  if (hasHome) {
    while (z > 11) {
      const w = 256 * Math.pow(2, z);
      if (Math.abs(wX(rLng, w) - wX(hLng, w)) <= W - 120 && Math.abs(wY(rLat, w) - wY(hLat, w)) <= H - 120) break;
      z--;
    }
  }
  const w = 256 * Math.pow(2, z);
  const rx = wX(rLng, w), ry = wY(rLat, w);
  const cx = hasHome ? (rx + wX(hLng, w)) / 2 : rx;
  const cy = hasHome ? (ry + wY(hLat, w)) / 2 : ry;
  const route = el.querySelector('.track-route');
  if (route) {
    route.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    const pl = route.querySelector('polyline');
    if (hasHome) {
      pl.setAttribute('points', (rx - (cx - W / 2)) + ',' + (ry - (cy - H / 2)) + ' ' + (wX(hLng, w) - (cx - W / 2)) + ',' + (wY(hLat, w) - (cy - H / 2)));
      pl.style.display = '';
      el._proj = { w, cx, cy, W, H };
      el._routeKey = rLat.toFixed(5) + ',' + rLng.toFixed(5) + '>' + hLat.toFixed(5) + ',' + hLng.toFixed(5);
      fetchRoadRoute(el, rLat, rLng, hLat, hLng);
    } else { pl.style.display = 'none'; }
  }
  const tiles = el.querySelector('.track-tiles');
  let html = '';
  const x0 = Math.floor((cx - W / 2) / 256), x1 = Math.floor((cx + W / 2) / 256);
  const y0 = Math.floor((cy - H / 2) / 256), y1 = Math.floor((cy + H / 2) / 256);
  const maxT = Math.pow(2, z);
  for (let tx = x0; tx <= x1; tx++) {
    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= maxT) continue;
      const wrapped = ((tx % maxT) + maxT) % maxT;
      html += '<img alt="" draggable="false" src="/api/tiles/' + z + '/' + wrapped + '/' + ty + '.png" style="left:' + (tx * 256 - (cx - W / 2)) + 'px; top:' + (ty * 256 - (cy - H / 2)) + 'px">';
    }
  }
  tiles.innerHTML = html;
  const riderPin = el.querySelector('.rider-pin');
  const pinX = rx - (cx - W / 2), pinY = ry - (cy - H / 2);
  const glideFrom = window.__desiGlideFrom;
  if (glideFrom) {
    window.__desiGlideFrom = null;
    const gx = wX(glideFrom.lng, w) - (cx - W / 2), gy = wY(glideFrom.lat, w) - (cy - H / 2);
    if (Math.abs(gx - pinX) > 2 || Math.abs(gy - pinY) > 2) {
      riderPin.style.left = gx + 'px';
      riderPin.style.top = gy + 'px';
      el.classList.add('gliding');
      void riderPin.offsetWidth;
      riderPin.style.left = pinX + 'px';
      riderPin.style.top = pinY + 'px';
      setTimeout(() => el.classList.remove('gliding'), 1600);
    } else {
      riderPin.style.left = pinX + 'px';
      riderPin.style.top = pinY + 'px';
    }
  } else {
    riderPin.style.left = pinX + 'px';
    riderPin.style.top = pinY + 'px';
  }
  if (hasHome) {
    const homePin = el.querySelector('.home-pin');
    homePin.style.left = (wX(hLng, w) - (cx - W / 2)) + 'px';
    homePin.style.top = (wY(hLat, w) - (cy - H / 2)) + 'px';
  }
}
/* Ask the server for the road path between the rider and the
 * customer, then redraw the way along the roads and refine the
 * time left and distance with the road answer. A stale answer
 * (the track already re-rendered) is dropped by the key check. */
function fetchRoadRoute(el, fLat, fLng, tLat, tLng) {
  const key = fLat.toFixed(5) + ',' + fLng.toFixed(5) + '>' + tLat.toFixed(5) + ',' + tLng.toFixed(5);
  fetch('/api/route?from_lat=' + fLat + '&from_lng=' + fLng + '&to_lat=' + tLat + '&to_lng=' + tLng)
    .then(r => r.json())
    .then(data => {
      if (!document.body.contains(el) || el._routeKey !== key || !el._proj || !data.points || data.points.length < 2) return;
      const p = el._proj;
      const pts = data.points.map(pt => (wX(pt[1], p.w) - (p.cx - p.W / 2)) + ',' + (wY(pt[0], p.w) - (p.cy - p.H / 2))).join(' ');
      const pl = el.querySelector('.track-route polyline');
      if (!pl) return;
      pl.setAttribute('points', pts);
      if (!data.fallback) {
        pl.removeAttribute('stroke-dasharray');
        const etaEl = $('riderEta'), distEl = $('riderDist');
        if (data.durationSeconds && etaEl) {
          const mins = Math.round(data.durationSeconds / 60);
          etaEl.textContent = data.durationSeconds <= 90 ? 'Arriving now' : 'About ' + Math.max(1, mins) + (mins === 1 ? ' min' : ' mins') + ' left';
        }
        if (data.distanceMeters && distEl) distEl.textContent = fmtDistance(data.distanceMeters);
      }
    })
    .catch(() => {});
}
/* The reference tracking header: a simple Pick up to Delivery
 * progress under the stage banner while the order travels. */
function tripProgress(o) {
  if (o.status !== 'Out for delivery' && o.status !== 'Delivered') return '';
  const done = o.status === 'Delivered';
  return '<div class="trip-progress"><div class="tp-step on"><span class="tp-dot"></span><span class="tp-label">Pick up</span></div>' +
    '<div class="tp-line on"></div>' +
    '<div class="tp-step' + (done ? ' on' : '') + '"><span class="tp-dot"></span><span class="tp-label">Delivery</span></div></div>';
}
function callBtn(o) {
  const dp = o.deliveryPerson;
  if (!dp || !dp.whatsapp) return '';
  return '<a class="btn-call" href="tel:+91' + dp.whatsapp + '">Call</a>';
}
/* The tip row from the reference tracking screen: fixed chips
 * plus a custom amount, saved on the order itself so the
 * kitchen sees it and can hand it to the delivery partner. */
function tipRow(o) {
  if (o.status !== 'Ready' && o.status !== 'Out for delivery') return '';
  const first = (o.deliveryPerson && o.deliveryPerson.name) ? o.deliveryPerson.name.split(' ')[0] : 'your rider';
  const chips = [15, 20, 30].map(a =>
    '<button type="button" class="tip-chip' + (o.tip === a ? ' on' : '') + '" onclick="window.__desiTip(' + a + ')">Rs ' + a + '</button>').join('');
  const customOn = o.tip && [15, 20, 30].indexOf(o.tip) === -1;
  return '<div class="tip-row"><p class="tip-label">' +
    (o.tip ? 'You tipped ' + escapeHtml(first) + ' Rs ' + o.tip + '. Tap a chip to change it.' : 'Thank ' + escapeHtml(first) + ' with a tip') +
    '</p><div class="tip-chips">' + chips +
    '<span class="tip-custom"><input id="tipCustom" type="number" min="5" max="500" placeholder="Other" value="' + (customOn ? o.tip : '') + '">' +
    '<button type="button" class="tip-chip" onclick="window.__desiTipCustom()">Add</button></span></div>' +
    '<p class="tip-note" id="tipNote"></p></div>';
}
window.__desiTip = async function (amount) {
  if (!currentTrack) return;
  const note = $('tipNote');
  try {
    const res = await fetch('/api/orders/' + encodeURIComponent(currentTrack.id) + '/tip', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: currentTrack.phone, amount })
    });
    const data = await res.json();
    if (!res.ok) { if (note) note.textContent = data.error || 'Could not save the tip.'; return; }
    trackOrder(true);
  } catch (e) {
    if (note) note.textContent = 'Could not reach the outlet. Please try again.';
  }
};
window.__desiTipCustom = function () {
  const inp = $('tipCustom');
  const v = inp ? parseInt(inp.value, 10) : NaN;
  if (Number.isFinite(v)) window.__desiTip(v);
  else { const note = $('tipNote'); if (note) note.textContent = 'Type a tip amount first.'; }
};
/* While the food waits for pickup nobody is assigned yet, the
 * kitchen picks the delivery partner at pickup, so the Ready
 * stage carries just the tip row in its own sheet. The partner
 * card with the name and the call button arrives with pickup. */
function partnerReadyCard(o) {
  return '<div class="rider-sheet flat">' + tipRow(o) + '</div>';
}
function riderBlock(o) {
  if (o.status === 'Ready') return partnerReadyCard(o);
  if (o.status !== 'Out for delivery' || !o.rider) return '';
  const r = o.rider;
  const partnerName = (o.deliveryPerson && o.deliveryPerson.name) ? o.deliveryPerson.name : '';
  const partnerLine = partnerName ? '<span class="rider-partner">Delivery partner: ' + escapeHtml(partnerName) + '</span>' : '';
  if (!r.sharing) {
    return '<div class="rider-sheet flat"><div class="rider-sheet-top"><span class="scooty-badge big">' + SCOOTY_SVG + '</span>' +
      '<span class="rider-head"><span class="rider-title">Picked up</span>' + partnerLine +
      '<span class="rider-stage">Your food is ready and your delivery partner has picked it up.</span></span>' + callBtn(o) + '</div>' +
      '<p class="rider-updated">Live location starts in a moment. This page refreshes on its own.</p>' + tipRow(o) + '</div>';
  }
  const stageLine = r.stage === 'reached'
    ? 'Your rider has reached your area. Please be ready at your gate.'
    : r.stage === 'nearby' ? 'Your rider is nearby.' : 'Your rider is on the way.';
  const dist = fmtDistance(r.distanceMeters);
  const eta = etaLabel(r.distanceMeters);
  const hasHome = !!(o.point && Number.isFinite(o.point.lat) && Number.isFinite(o.point.lng));
  const map = (r.lat !== null && r.lat !== undefined)
    ? '<div class="track-map" id="trackMap" data-rlat="' + r.lat + '" data-rlng="' + r.lng + '"' +
      (hasHome ? ' data-hlat="' + o.point.lat + '" data-hlng="' + o.point.lng + '"' : '') +
      '><div class="track-tiles"></div>' +
      '<svg class="track-route"><polyline points="" stroke-dasharray="8 6" opacity="0.95"/></svg>' +
      '<div class="track-pin rider-pin"><img class="rider-bike-img" src="/assets/rider-bike.png" alt="Delivery partner"><span class="pin-label">' + (partnerName ? escapeHtml(partnerName) : 'Delivery partner') + '</span></div>' +
      (hasHome ? '<div class="track-pin home-pin"><span class="pin-dot gold"></span><span class="pin-label">You</span></div>' : '') +
      '</div>'
    : '';
  return '<div class="track-wrap">' + map +
    '<div class="rider-sheet">' +
    '<div class="rider-sheet-top"><span class="rider-avatar">' + (partnerName ? escapeHtml(partnerName.charAt(0).toUpperCase()) : 'D') + '</span><span class="rider-head"><span class="rider-title">Order on the way</span>' + partnerLine +
    '<span class="rider-stage">' + stageLine + '</span></span>' + callBtn(o) + '</div>' +
    (eta ? '<p class="rider-eta" id="riderEta">' + eta + '</p>' : '') +
    (dist ? '<p class="rider-dist" id="riderDist">' + dist + '</p>' : '<p>Live location is on. Distance needs your saved location point.</p>') +
    '<p class="rider-updated">Location updated ' + agoLabel(r.updatedAt) + '. This page refreshes on its own.</p>' +
    tipRow(o) +
    '</div></div>';
}
function renderTrack(o) {
  /* If the rider moved since the last paint of this same order,
   * the map glides the scooter from the old spot to the new one
   * instead of jumping. paintTrackMap consumes the saved spot. */
  window.__desiGlideFrom = null;
  if (lastTrackRider && String(lastTrackRider.orderId) === String(o.id) && o.rider && o.rider.lat !== null && o.rider.lat !== undefined) {
    if (lastTrackRider.lat !== o.rider.lat || lastTrackRider.lng !== o.rider.lng) {
      window.__desiGlideFrom = { lat: lastTrackRider.lat, lng: lastTrackRider.lng };
    }
  }
  if (o.rider && o.rider.lat !== null && o.rider.lat !== undefined) {
    lastTrackRider = { orderId: o.id, lat: o.rider.lat, lng: o.rider.lng };
  }
  const lines = o.items.map(i =>
    '<div class="line-row"><span>' + escapeHtml(i.name) + ' <small>× ' + i.qty + '</small></span><span>' + rs(i.lineTotal) + '</span></div>').join('');
  $('trackResult').innerHTML =
    '<div class="track-status-line">Order #' + o.id + '</div>' +
    stageBanner(o) +
    (o.status === 'Cancelled' ? '<div class="cancel-note">Reason: ' + escapeHtml(o.cancelReason || 'The kitchen could not take this order') + '</div>' : '') +
    tripProgress(o) + riderBlock(o) + lines +
    '<div class="line-row"><span>' + escapeHtml(o.packingLabel) + '</span><span>' + rs(o.packingCharge) + '</span></div>' +
    '<div class="line-row bill-total"><span>Total</span><span>' + rs(o.total) + '</span></div>' +
    '<button class="btn-ghost" id="trackRefreshBtn" type="button">Refresh status</button>';
  $('trackResult').classList.remove('hidden');
  $('trackRefreshBtn').addEventListener('click', () => trackOrder());
  requestAnimationFrame(paintTrackMap);
  manageTrackTimer(o.status);
  refreshOrdersBadge().catch(() => {});
}

initAuth().catch(() => showLogin());
loadSettings().catch(() => {});
loadMenu().catch(() => {});
setInterval(() => loadMenu().catch(() => {}), 60000);
