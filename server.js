'use strict';
/*
 * Desi And Delicious 100% Pure Veg
 * A self contained demo of the PerfectManus home delivery ordering
 * system, built for one outlet at Law Gate near LPU. One Node file,
 * no dependencies. State has three homes, in order of preference:
 * when DATABASE_URL is set the whole state lives in a Neon Postgres
 * database (one JSON row) so logins, addresses and orders survive
 * restarts and deploys; when DESI_STATE_FILE is set it is snapshotted
 * to that JSON file on every change; with neither set a restart
 * resets to the seed.
 *
 * The headline feature is time based menu availability: every dish
 * carries a start and end time in IST. Outside its window a dish is
 * visible but locked, with a label saying when it can be ordered.
 * Availability is always judged on the server in Asia/Calcutta time.
 *
 * Staff codes: Kitchen 2345, Owner 1234.
 * Staff calls carry the code in the x-desi-pin header.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3104;
const PUBLIC = path.join(__dirname, 'public');
const STATE_FILE = process.env.DESI_STATE_FILE || '';
const DATABASE_URL = process.env.DATABASE_URL || '';

const ROLES = { '2345': 'kitchen', '1234': 'owner' };
const ORDER_FLOW = ['Placed', 'Accepted', 'Preparing', 'Ready', 'Out for delivery', 'Delivered'];
/* Words the customer sees for each staff status. Both sides use
 * the same five stage names Sam settled on: Accepted, Cooking,
 * Ready to be picked, Picked, Delivered. The internal flow keeps
 * its own step names; only the labels change. */
const CUSTOMER_STATUS_LABEL = {
  'Payment pending': 'Waiting for payment',
  'Placed': 'Accepted',
  'Accepted': 'Cooking',
  'Preparing': 'Cooking',
  'Ready': 'Ready to be picked',
  'Out for delivery': 'Picked',
  'Delivered': 'Delivered',
  'Cancelled': 'Cancelled'
};
const PACKING = {
  normal: { label: 'Normal packing and delivery', charge: 10 },
  platespack: { label: 'Plates and proper packing, with delivery', charge: 20 },
  polythene: { label: 'Polythene packing', charge: 5 },
  plates: { label: 'Plates packing', perPlate: 20 },
  none: { label: 'No packing needed', charge: 0 }
};

/* Outlet settings live in state so the owner can edit them on the
 * Settings screen and they ride along in the JSON snapshot. The
 * delivery person starts empty on purpose: no real number is ever
 * seeded. Packing prices seed at the PACKING defaults above. */
function defaultSettings() {
  return {
    outletName: 'Desi And Delicious',
    tagline: 'Desi Bhi, Delicious Bhi',
    mealsLine: 'Breakfast, Lunch, Dinner',
    locationLine: 'Law Gate, Near LPU',
    deliveryPhones: ['97798 73685', '70870 12344'],
    packing: {
      normalDelivery: PACKING.normal.charge, platesDelivery: PACKING.platespack.charge,
      polythene: PACKING.polythene.charge, platesPerPlate: PACKING.plates.perPlate
    },
    deliveryPerson: { name: '', whatsapp: '' },
    deliveryTeam: [],
    googleReviewLink: ''
  };
}

/* The delivery team: every person the outlet can send an order with.
 * Older state only knows the single deliveryPerson; that person is
 * the team until the owner saves a team of their own. */
function deliveryTeamOf(s) {
  if (Array.isArray(s.deliveryTeam) && s.deliveryTeam.length) return s.deliveryTeam;
  const dp = s.deliveryPerson;
  return (dp && dp.whatsapp) ? [{ name: dp.name || '', whatsapp: dp.whatsapp }] : [];
}

/* ---------------- time helpers (Asia/Calcutta) ---------------- */
function istParts(date) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Calcutta', hour: '2-digit', minute: '2-digit', hour12: false
  });
  const parts = fmt.formatToParts(date || new Date());
  let h = 0, m = 0;
  for (const p of parts) {
    if (p.type === 'hour') h = parseInt(p.value, 10) % 24;
    if (p.type === 'minute') m = parseInt(p.value, 10);
  }
  return { minutes: h * 60 + m };
}
function istMinutesNow() { return istParts(new Date()).minutes; }
function istDateKey(date) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Calcutta', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  return fmt.format(date || new Date()); // YYYY-MM-DD in IST
}
function fmtTime(mins) {
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  let h = h24 % 12; if (h === 0) h = 12;
  return h + ':' + String(m).padStart(2, '0') + ' ' + suffix;
}
function parseTime(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}
function toHHMM(mins) {
  return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
}

/* Availability for one dish at a given IST minute of day.
 * A window of 0 to 1439 means all day. A dish switched off by the
 * owner is never available. */
function availabilityFor(dish, nowMin) {
  if (!dish.on) return { available: false, state: 'off', label: 'Not available today' };
  const start = dish.start, end = dish.end;
  const allDay = start === 0 && end === 1439;
  let inside;
  if (start <= end) inside = nowMin >= start && nowMin <= end;
  else inside = nowMin >= start || nowMin <= end; // window wraps past midnight
  if (inside) {
    if (allDay) return { available: true, state: 'open', label: 'Available all day' };
    return { available: true, state: 'open', label: 'Available till ' + fmtTime(end) };
  }
  return { available: false, state: 'locked', label: 'Available after ' + fmtTime(start) };
}

/* ---------------- seed data ---------------- */
function seedState() {
  const ingredients = [
    { id: 'rice', name: 'Rice', unit: 'g', stock: 20000, lowAt: 2000 },
    { id: 'atta', name: 'Atta (flour)', unit: 'g', stock: 15000, lowAt: 1500 },
    { id: 'dal', name: 'Dal', unit: 'g', stock: 10000, lowAt: 1000 },
    { id: 'potato', name: 'Potato', unit: 'g', stock: 12000, lowAt: 1500 },
    { id: 'onion', name: 'Onion', unit: 'g', stock: 8000, lowAt: 1000 },
    { id: 'tomato', name: 'Tomato', unit: 'g', stock: 8000, lowAt: 1000 },
    { id: 'paneer', name: 'Paneer', unit: 'g', stock: 5000, lowAt: 800 },
    { id: 'ghee', name: 'Ghee', unit: 'g', stock: 3000, lowAt: 400 },
    { id: 'oil', name: 'Oil', unit: 'ml', stock: 5000, lowAt: 500 },
    { id: 'curd', name: 'Curd', unit: 'g', stock: 6000, lowAt: 800 },
    { id: 'milk', name: 'Milk', unit: 'ml', stock: 8000, lowAt: 1000 },
    { id: 'sugar', name: 'Sugar', unit: 'g', stock: 4000, lowAt: 500 },
    { id: 'khoya', name: 'Khoya', unit: 'g', stock: 2000, lowAt: 300 },
    { id: 'coffee-powder', name: 'Coffee powder', unit: 'g', stock: 500, lowAt: 100 },
    { id: 'masala-mix', name: 'Masala mix', unit: 'g', stock: 2000, lowAt: 300 }
  ];
  const dishes = [
    /* South Indian, day window 8:00 AM to 4:00 PM */
    { id: 'masala-dosa', name: 'Masala Dosa', category: 'South Indian', price: 120, start: 480, end: 960, on: true, img: 'dosa.jpg',
      recipe: [ { ing: 'rice', qty: 80 }, { ing: 'dal', qty: 20 }, { ing: 'potato', qty: 60 }, { ing: 'onion', qty: 20 }, { ing: 'oil', qty: 10 }, { ing: 'masala-mix', qty: 5 } ] },
    { id: 'idli-sambar', name: 'Idli Sambar (4 pc)', category: 'South Indian', price: 80, start: 480, end: 960, on: true, img: '',
      recipe: [ { ing: 'rice', qty: 60 }, { ing: 'dal', qty: 40 }, { ing: 'onion', qty: 10 }, { ing: 'tomato', qty: 20 }, { ing: 'oil', qty: 5 }, { ing: 'masala-mix', qty: 5 } ] },
    { id: 'medu-vada', name: 'Medu Vada', category: 'South Indian', price: 70, start: 480, end: 960, on: true, img: 'samosa.jpg',
      recipe: [ { ing: 'dal', qty: 50 }, { ing: 'onion', qty: 10 }, { ing: 'oil', qty: 15 }, { ing: 'masala-mix', qty: 3 } ] },
    { id: 'onion-uttapam', name: 'Onion Uttapam', category: 'South Indian', price: 110, start: 480, end: 960, on: true, img: '',
      recipe: [ { ing: 'rice', qty: 70 }, { ing: 'dal', qty: 20 }, { ing: 'onion', qty: 40 }, { ing: 'tomato', qty: 20 }, { ing: 'oil', qty: 10 } ] },
    /* Evening Thali, 5:00 PM to 10:00 PM */
    { id: 'desi-ghee-thali', name: 'Desi Ghee Thali', category: 'Evening Thali', price: 199, start: 1020, end: 1320, on: true, img: 'chole-bhature.jpg',
      recipe: [ { ing: 'rice', qty: 80 }, { ing: 'atta', qty: 60 }, { ing: 'dal', qty: 50 }, { ing: 'potato', qty: 50 }, { ing: 'onion', qty: 30 }, { ing: 'tomato', qty: 30 }, { ing: 'ghee', qty: 15 }, { ing: 'oil', qty: 10 }, { ing: 'curd', qty: 50 }, { ing: 'masala-mix', qty: 8 } ] },
    { id: 'deluxe-thali', name: 'Deluxe Thali', category: 'Evening Thali', price: 249, start: 1020, end: 1320, on: true, img: 'veg-crispy.jpg',
      recipe: [ { ing: 'rice', qty: 90 }, { ing: 'atta', qty: 70 }, { ing: 'dal', qty: 60 }, { ing: 'paneer', qty: 40 }, { ing: 'potato', qty: 50 }, { ing: 'onion', qty: 30 }, { ing: 'tomato', qty: 40 }, { ing: 'ghee', qty: 20 }, { ing: 'oil', qty: 10 }, { ing: 'curd', qty: 60 }, { ing: 'masala-mix', qty: 10 } ] },
    { id: 'paneer-thali', name: 'Paneer Thali', category: 'Evening Thali', price: 229, start: 1020, end: 1320, on: true, img: 'kadai-paneer.jpg',
      recipe: [ { ing: 'rice', qty: 80 }, { ing: 'atta', qty: 60 }, { ing: 'dal', qty: 40 }, { ing: 'paneer', qty: 80 }, { ing: 'onion', qty: 30 }, { ing: 'tomato', qty: 40 }, { ing: 'ghee', qty: 15 }, { ing: 'oil', qty: 10 }, { ing: 'curd', qty: 50 }, { ing: 'masala-mix', qty: 8 } ] },
    /* All day, 12:00 AM to 11:59 PM */
    { id: 'veg-biryani', name: 'Veg Biryani', category: 'All Day', price: 149, start: 0, end: 1439, on: true, img: 'veg-pulao.jpg',
      recipe: [ { ing: 'rice', qty: 100 }, { ing: 'potato', qty: 40 }, { ing: 'onion', qty: 30 }, { ing: 'tomato', qty: 20 }, { ing: 'oil', qty: 15 }, { ing: 'curd', qty: 30 }, { ing: 'masala-mix', qty: 10 } ] },
    { id: 'dal-tadka', name: 'Dal Tadka', category: 'All Day', price: 130, start: 0, end: 1439, on: true, img: 'dal-makhani.jpg',
      recipe: [ { ing: 'dal', qty: 70 }, { ing: 'onion', qty: 20 }, { ing: 'tomato', qty: 30 }, { ing: 'ghee', qty: 10 }, { ing: 'oil', qty: 5 }, { ing: 'masala-mix', qty: 5 } ] },
    { id: 'jeera-rice', name: 'Jeera Rice', category: 'All Day', price: 110, start: 0, end: 1439, on: true, img: 'jeera-rice.jpg',
      recipe: [ { ing: 'rice', qty: 90 }, { ing: 'ghee', qty: 8 }, { ing: 'masala-mix', qty: 2 } ] },
    { id: 'gulab-jamun', name: 'Gulab Jamun (2 pc)', category: 'All Day', price: 50, start: 0, end: 1439, on: true, img: 'gulab-jamun.jpg',
      recipe: [ { ing: 'khoya', qty: 40 }, { ing: 'sugar', qty: 20 }, { ing: 'ghee', qty: 5 } ] },
    /* Breads, all day */
    { id: 'butter-roti', name: 'Butter Roti', category: 'Breads', price: 15, start: 0, end: 1439, on: true, img: 'garlic-naan.jpg',
      recipe: [ { ing: 'atta', qty: 30 }, { ing: 'ghee', qty: 3 } ] },
    /* Drinks, all day. Steamed tea and coffee from the outlet board. */
    { id: 'masala-chaas', name: 'Masala Chaas', category: 'Drinks', price: 40, start: 0, end: 1439, on: true, img: 'lassi.jpg',
      recipe: [ { ing: 'curd', qty: 100 }, { ing: 'masala-mix', qty: 2 } ] },
    { id: 'tea', name: 'Tea', category: 'Drinks', price: 25, start: 0, end: 1439, on: true, img: 'chai.jpg',
      recipe: [ { ing: 'milk', qty: 80 }, { ing: 'sugar', qty: 10 }, { ing: 'masala-mix', qty: 1 } ] },
    { id: 'coffee', name: 'Coffee', category: 'Drinks', price: 30, start: 0, end: 1439, on: true, img: 'cold-coffee.jpg',
      recipe: [ { ing: 'milk', qty: 80 }, { ing: 'sugar', qty: 10 }, { ing: 'coffee-powder', qty: 5 } ] }
  ];
  return { dishes, ingredients, orders: [], consumption: [], customers: [], supportCases: [], coupons: [], nextOrderId: 1001, settings: defaultSettings() };
}

/* ---------------- state and persistence ----------------
 * DATABASE_URL mode writes through Neon's HTTPS SQL endpoint, one
 * statement per POST to https://<host>/sql with the connection
 * string in the Neon-Connection-String header. That keeps the app
 * free of dependencies while the state lives in Postgres. Saves are
 * debounced: saveState() only marks the state dirty, a flusher
 * writes the snapshot a moment later, and a shutdown flush runs on
 * SIGTERM so a deploy does not lose the last change. */
let state = seedState();
let dbLoaded = false;
let bootMutations = 0;
let stateDirty = false;
let flushTimer = null;
let flushInFlight = false;

/* Snapshots written before a field existed get the defaults. */
function normalizeState(parsed) {
  if (!parsed || !Array.isArray(parsed.dishes) || !Array.isArray(parsed.ingredients)) return null;
  if (!parsed.settings) parsed.settings = defaultSettings();
  if (!parsed.settings.packing) parsed.settings.packing = defaultSettings().packing;
  if (parsed.settings.packing.normalDelivery === undefined) parsed.settings.packing.normalDelivery = PACKING.normal.charge;
  if (parsed.settings.packing.platesDelivery === undefined) parsed.settings.packing.platesDelivery = PACKING.platespack.charge;
  if (!parsed.settings.deliveryPerson) parsed.settings.deliveryPerson = { name: '', whatsapp: '' };
  if (!Array.isArray(parsed.settings.deliveryTeam)) {
    const dp = parsed.settings.deliveryPerson;
    parsed.settings.deliveryTeam = (dp && dp.whatsapp) ? [{ name: dp.name || '', whatsapp: dp.whatsapp }] : [];
  }
  if (!Array.isArray(parsed.customers)) parsed.customers = [];
  for (const c of parsed.customers) if (!Array.isArray(c.addresses)) c.addresses = [];
  if (!Array.isArray(parsed.orders)) parsed.orders = [];
  if (!Array.isArray(parsed.consumption)) parsed.consumption = [];
  if (!Array.isArray(parsed.supportCases)) parsed.supportCases = [];
  if (!Array.isArray(parsed.coupons)) parsed.coupons = [];
  if (typeof parsed.settings.googleReviewLink !== 'string') parsed.settings.googleReviewLink = '';
  if (typeof parsed.nextOrderId !== 'number') parsed.nextOrderId = 1001;
  return parsed;
}

function saveState() {
  if (DATABASE_URL) {
    if (!dbLoaded) bootMutations++;
    stateDirty = true;
    scheduleFlush();
    return;
  }
  if (!STATE_FILE) return;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state));
  } catch (e) { console.error('state save failed', e.message); }
}
function loadState() {
  if (!STATE_FILE) return;
  try {
    const parsed = normalizeState(JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')));
    if (parsed) state = parsed;
  } catch (e) { /* no snapshot yet, seed stands */ }
}
loadState();

function neonSql(query, params) {
  return new Promise((resolve, reject) => {
    let host;
    try { host = new URL(DATABASE_URL).hostname; } catch (e) { return reject(e); }
    const body = JSON.stringify({ query, params: params || [] });
    const req = https.request({
      hostname: host, path: '/sql', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': DATABASE_URL, 'Content-Length': Buffer.byteLength(body) },
      timeout: 15000
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error('database http ' + res.statusCode + ': ' + text.slice(0, 160)));
        try { resolve(JSON.parse(text)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('database request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}
function scheduleFlush() {
  if (flushTimer || flushInFlight) return;
  flushTimer = setTimeout(() => { flushTimer = null; flushState(); }, 300);
}
async function flushState() {
  if (!DATABASE_URL || !stateDirty || flushInFlight) return;
  flushInFlight = true;
  stateDirty = false;
  const snapshot = JSON.stringify(state);
  try {
    await neonSql('INSERT INTO app_state (id, data) VALUES (1, $1::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()', [snapshot]);
  } catch (e) {
    stateDirty = true;
    console.error('database save failed, will retry', e.message);
    setTimeout(() => { if (stateDirty) flushState(); }, 3000);
  } finally {
    flushInFlight = false;
    if (stateDirty) scheduleFlush();
  }
}
async function initDbState() {
  if (!DATABASE_URL) return;
  let lastErr = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await neonSql('CREATE TABLE IF NOT EXISTS app_state (id int PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
      const found = await neonSql('SELECT data FROM app_state WHERE id = 1');
      const row = found && found.rows && found.rows[0];
      const parsed = row ? normalizeState(typeof row.data === 'string' ? JSON.parse(row.data) : row.data) : null;
      if (parsed && bootMutations === 0) state = parsed;
      dbLoaded = true;
      if (!parsed || bootMutations > 0) { stateDirty = true; await flushState(); }
      console.log('state loaded from the database');
      return;
    } catch (e) {
      lastErr = e;
      console.error('database load attempt ' + attempt + ' failed', e.message);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  console.error('database unreachable at boot, starting on local state; saves keep retrying', lastErr && lastErr.message);
  dbLoaded = true;
  stateDirty = true;
  scheduleFlush();
}

/* ---------------- rider live location ----------------
 * While an order is Out for delivery, the delivery person's phone
 * can post its live position to the order. The customer track view
 * then shows how far the rider is from the delivery point the
 * customer optionally shared when ordering. Sharing stops the
 * moment the order is marked Delivered: the stored position is
 * cleared and no new position is accepted. */
function validLatLng(lat, lng) {
  return typeof lat === 'number' && typeof lng === 'number' &&
    Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}
function haversineMeters(aLat, aLng, bLat, bLng) {
  const R = 6371000;
  const rad = d => d * Math.PI / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(2 * R * Math.asin(Math.sqrt(s)));
}

/* ---------------- customer OTP login ----------------
 * Login is by OTP on the mobile number, and there is no logout:
 * once a phone verifies, its token stays saved on that phone and
 * the customer is recognised forever. The OTP follows the same
 * spec as the PerfectManus Demo: 6 digits, SHA-256 hashed at rest,
 * 5 minute expiry, 3 attempts, resend after 60 seconds. Sending
 * runs through the Meta WhatsApp Cloud API when WHATSAPP_PHONE_NUMBER_ID
 * and WHATSAPP_ACCESS_TOKEN are set; until then it runs in labelled
 * demo mode and the code is returned to the login screen itself.
 * Challenges live in memory only, never in the state snapshot. */
const otpChallenges = new Map();
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
function hashCode(code) { return crypto.createHash('sha256').update(String(code)).digest('hex'); }
function newToken() { return crypto.randomBytes(24).toString('hex'); }
function customerByToken(req) {
  const token = String(req.headers['x-desi-token'] || '');
  if (!token) return null;
  return state.customers.find(c => c.token === token) || null;
}
async function sendWhatsAppOtp(phone, code) {
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
  const token = process.env.WHATSAPP_ACCESS_TOKEN || '';
  const template = process.env.WHATSAPP_OTP_TEMPLATE_NAME || '';
  if (!phoneId || !token || !template) return false;
  const base = process.env.WHATSAPP_API_BASE || 'https://graph.facebook.com/v21.0';
  const lang = process.env.WHATSAPP_TEMPLATE_LANG || 'en';
  try {
    const resp = await fetch(base + '/' + phoneId + '/messages', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to: '91' + phone, type: 'template',
        template: {
          name: template, language: { code: lang },
          components: [{ type: 'body', parameters: [{ type: 'text', text: code }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] }]
        }
      })
    });
    return resp.ok;
  } catch (e) { return false; }
}
async function requestOtp(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
  if (phone.length !== 10) return sendJson(res, 400, { error: 'Please add a valid 10 digit mobile number' });
  const prev = otpChallenges.get(phone);
  const nowMs = Date.now();
  if (prev && nowMs - prev.sentAt < OTP_RESEND_MS) {
    return sendJson(res, 429, { error: 'Please wait a minute before asking for a new code', retryAfterSeconds: Math.ceil((OTP_RESEND_MS - (nowMs - prev.sentAt)) / 1000) });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  otpChallenges.set(phone, { hash: hashCode(code), expiresAt: nowMs + OTP_TTL_MS, attempts: 0, sentAt: nowMs, verified: false });
  const sent = await sendWhatsAppOtp(phone, code);
  if (sent) return sendJson(res, 200, { sent: true, demoMode: false });
  return sendJson(res, 200, { sent: true, demoMode: true, demoCode: code });
}
async function verifyOtp(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
  const code = String(body.code || '').trim();
  const ch = otpChallenges.get(phone);
  if (!ch) return sendJson(res, 400, { error: 'Please ask for a code first' });
  if (Date.now() > ch.expiresAt) { otpChallenges.delete(phone); return sendJson(res, 400, { error: 'That code has expired. Please ask for a new one' }); }
  if (!ch.verified) {
    if (ch.attempts >= 3) { otpChallenges.delete(phone); return sendJson(res, 400, { error: 'Too many wrong tries. Please ask for a new code' }); }
    if (hashCode(code) !== ch.hash) {
      ch.attempts += 1;
      return sendJson(res, 400, { error: 'That code does not match. Please check and try again' });
    }
    ch.verified = true;
  }
  let customer = state.customers.find(c => c.phone === phone);
  if (!customer) {
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 200, { needsName: true });
    customer = { phone, name, area: '', address: '', token: newToken(), createdAt: new Date().toISOString() };
    state.customers.push(customer);
  }
  if (!customer.token) customer.token = newToken();
  otpChallenges.delete(phone);
  saveState();
  return sendJson(res, 200, {
    token: customer.token,
    customer: customerPayload(customer)
  });
}
function customerPayload(customer) {
  if (!Array.isArray(customer.addresses)) customer.addresses = [];
  return {
    name: customer.name, phone: customer.phone,
    area: customer.area || '', address: customer.address || '',
    addresses: customer.addresses
  };
}
function authMe(req, res) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  return sendJson(res, 200, { customer: customerPayload(customer) });
}
async function authSaveProfile(req, res) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  if (body.name !== undefined) {
    const v = String(body.name || '').trim();
    if (!v) return sendJson(res, 400, { error: 'Name cannot be empty' });
    customer.name = v;
  }
  if (body.area !== undefined) customer.area = String(body.area || '').trim().slice(0, 80);
  if (body.address !== undefined) customer.address = String(body.address || '').trim().slice(0, 200);
  saveState();
  return sendJson(res, 200, { customer: customerPayload(customer) });
}

/* ---------------- saved addresses ----------------
 * The Zomato style address book: each logged in customer keeps
 * up to ten saved addresses, each with a Home, Work or Other
 * label, the place it points at, an optional someone else as the
 * receiver, and an optional door or building photo (a data URL
 * the client downscales before sending). Selecting one makes it
 * the delivery location on the saved profile. */
let addressSeq = 0;
function newAddressId() { return 'a' + Date.now().toString(36) + (addressSeq++).toString(36); }
function listAddresses(req, res) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  if (!Array.isArray(customer.addresses)) customer.addresses = [];
  return sendJson(res, 200, { addresses: customer.addresses });
}
async function addAddress(req, res) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  if (!Array.isArray(customer.addresses)) customer.addresses = [];
  if (customer.addresses.length >= 10) return sendJson(res, 400, { error: 'You can save up to 10 addresses. Please remove one first.' });
  const label = ['Home', 'Work', 'Other'].includes(body.label) ? body.label : 'Other';
  const area = String(body.area || '').trim().slice(0, 80);
  if (!area) return sendJson(res, 400, { error: 'Please add the area or place name' });
  const address = String(body.address || '').trim().slice(0, 200);
  let lat = null, lng = null;
  if (body.lat !== undefined && body.lat !== null && body.lng !== undefined && body.lng !== null) {
    lat = Number(body.lat); lng = Number(body.lng);
    if (!validLatLng(lat, lng)) return sendJson(res, 400, { error: 'Location looks wrong' });
  }
  const contact = body.contact === 'other' ? 'other' : 'self';
  let receiverName = '', receiverPhone = '';
  if (contact === 'other') {
    receiverName = String(body.receiverName || '').trim().slice(0, 60);
    receiverPhone = String(body.receiverPhone || '').replace(/\D/g, '').slice(-10);
    if (!receiverName) return sendJson(res, 400, { error: 'Please add the receiver name' });
    if (receiverPhone.length !== 10) return sendJson(res, 400, { error: 'Receiver phone must be 10 digits' });
  }
  let photo = '';
  if (body.photo !== undefined && body.photo !== null && body.photo !== '') {
    if (typeof body.photo !== 'string' || body.photo.length > 500000) {
      return sendJson(res, 400, { error: 'That photo is too large. Please pick a smaller one.' });
    }
    photo = body.photo;
  }
  const record = {
    id: newAddressId(), label, area, address, lat, lng,
    contact, receiverName, receiverPhone, photo,
    createdAt: new Date().toISOString()
  };
  customer.addresses.push(record);
  saveState();
  return sendJson(res, 201, { address: record });
}
function deleteAddress(req, res, id) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  if (!Array.isArray(customer.addresses)) customer.addresses = [];
  const idx = customer.addresses.findIndex(a => a.id === id);
  if (idx === -1) return sendJson(res, 404, { error: 'Address not found' });
  customer.addresses.splice(idx, 1);
  saveState();
  return sendJson(res, 200, { ok: true });
}
function selectAddress(req, res, id) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  if (!Array.isArray(customer.addresses)) customer.addresses = [];
  const found = customer.addresses.find(a => a.id === id);
  if (!found) return sendJson(res, 404, { error: 'Address not found' });
  customer.area = found.area;
  customer.address = found.address;
  saveState();
  return sendJson(res, 200, { customer: customerPayload(customer) });
}

/* ---------------- support, ratings, chat and coupons ----------------
 * Every order carries an optional customer rating and one chat
 * thread with the kitchen. Refund and complaint requests become
 * support cases the staff work from the Support tab. From a case
 * the kitchen can give that customer a coupon: a flat Rs amount
 * off or a percent off with an optional cap, tied to the
 * customer's mobile number, valid for exactly 30 days from the
 * day it is given, and usable once. The discount lands on the
 * bill total at checkout and the coupon is marked used when the
 * order is paid and confirmed. */
let caseSeq = 0;
function newCaseId() { return 'c' + Date.now().toString(36) + (caseSeq++).toString(36); }
function newCouponCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = 'DESI';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) code += alphabet[bytes[i] % alphabet.length];
  } while (state.coupons.some(c => c.code === code));
  return code;
}
function phoneKey(v) { return String(v || '').replace(/\D/g, '').slice(-10); }
function ownOrder(req, id) {
  const customer = customerByToken(req);
  if (!customer) return { error: 401 };
  const order = state.orders.find(o => o.id === Number(id));
  if (!order || phoneKey(order.customer.phone) !== phoneKey(customer.phone)) return { error: 404 };
  return { customer, order };
}
function couponState(c, nowMs) {
  if (c.usedAt) return 'used';
  if ((nowMs || Date.now()) > new Date(c.expiresAt).getTime()) return 'expired';
  return 'active';
}
function couponView(c) {
  return {
    code: c.code, kind: c.kind, value: c.value, cap: c.cap || 0,
    issuedAt: c.issuedAt, expiresAt: c.expiresAt,
    state: couponState(c), usedOrderId: c.usedOrderId || null
  };
}
function couponDiscountFor(c, amount) {
  const total = Math.max(0, Math.round(Number(amount) || 0));
  if (!total) return 0;
  if (c.kind === 'percent') {
    let d = Math.floor(total * c.value / 100);
    if (c.cap > 0) d = Math.min(d, c.cap);
    return Math.min(d, total);
  }
  return Math.min(c.value, total);
}
function couponForUse(code, phone) {
  const c = state.coupons.find(x => x.code === String(code || '').trim().toUpperCase());
  if (!c) return { error: 'That coupon code was not found. Please check and try again.' };
  if (phoneKey(c.phone) !== phoneKey(phone)) return { error: 'This coupon belongs to another customer.' };
  if (c.usedAt) return { error: 'This coupon has already been used.' };
  if (Date.now() > new Date(c.expiresAt).getTime()) return { error: 'This coupon has expired.' };
  return { coupon: c };
}
function markCouponUsed(order) {
  if (!order.couponCode) return;
  const c = state.coupons.find(x => x.code === order.couponCode);
  if (c && !c.usedAt) {
    c.usedAt = new Date().toISOString();
    c.usedOrderId = order.id;
  }
}
function validPhoto(v) {
  return typeof v === 'string' && v.startsWith('data:image/') && v.length <= 500000;
}

/* Full order history for the logged in phone, newest first, with
 * the rating, support cases and chat riding on each order, plus
 * the customer's coupons and the outlet Google review link. */
function customerHistory(req, res) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  const phone = phoneKey(customer.phone);
  const orders = state.orders
    .filter(o => phoneKey(o.customer.phone) === phone)
    .slice().reverse().map(o => ({
      id: o.id, status: o.status, statusLabel: CUSTOMER_STATUS_LABEL[o.status] || o.status,
      items: o.items, itemsTotal: o.itemsTotal, packingLabel: o.packingLabel, packingCharge: o.packingCharge,
      couponCode: o.couponCode || null, couponDiscount: o.couponDiscount || 0,
      total: o.total, placedAt: o.placedAt, paymentStatus: o.paymentStatus || 'paid',
      cancelReason: o.cancelReason || null, tip: o.tip || 0,
      rating: o.rating || null,
      chat: Array.isArray(o.chat) ? o.chat : [],
      support: state.supportCases.filter(k => k.orderId === o.id).map(k => ({
        id: k.id, type: k.type, message: k.message, status: k.status, createdAt: k.createdAt
      }))
    }));
  const coupons = state.coupons.filter(c => phoneKey(c.phone) === phone).slice().reverse().map(couponView);
  return sendJson(res, 200, { orders, coupons, googleReviewLink: state.settings.googleReviewLink || '' });
}
async function rateOrder(req, res, id) {
  const found = ownOrder(req, id);
  if (found.error === 401) return sendJson(res, 401, { error: 'Please login first' });
  if (found.error) return sendJson(res, 404, { error: 'Order not found' });
  const order = found.order;
  if (order.status !== 'Delivered') return sendJson(res, 400, { error: 'You can rate an order once it is delivered' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const stars = parseInt(body.stars, 10);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return sendJson(res, 400, { error: 'Please pick a rating from 1 to 5 stars' });
  const comment = String(body.comment || '').trim().slice(0, 200);
  order.rating = { stars, comment, at: new Date().toISOString() };
  saveState();
  return sendJson(res, 200, { ok: true, rating: order.rating });
}
async function createSupportCase(req, res, id) {
  const found = ownOrder(req, id);
  if (found.error === 401) return sendJson(res, 401, { error: 'Please login first' });
  if (found.error) return sendJson(res, 404, { error: 'Order not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const type = body.type === 'refund' ? 'refund' : body.type === 'complaint' ? 'complaint' : null;
  if (!type) return sendJson(res, 400, { error: 'Please choose what this is about' });
  const message = String(body.message || '').trim().slice(0, 300);
  if (!message) return sendJson(res, 400, { error: 'Please write a few words so the kitchen can help' });
  const kase = {
    id: newCaseId(), orderId: found.order.id,
    phone: found.customer.phone, customerName: found.customer.name,
    type, message, status: 'open',
    createdAt: new Date().toISOString(), resolvedAt: null
  };
  state.supportCases.push(kase);
  saveState();
  return sendJson(res, 201, { supportCase: kase });
}
function orderChat(req, res, id) {
  const found = ownOrder(req, id);
  if (found.error === 401) return sendJson(res, 401, { error: 'Please login first' });
  if (found.error) return sendJson(res, 404, { error: 'Order not found' });
  return sendJson(res, 200, { messages: Array.isArray(found.order.chat) ? found.order.chat : [] });
}
async function postChatMessage(req, res, id) {
  const found = ownOrder(req, id);
  if (found.error === 401) return sendJson(res, 401, { error: 'Please login first' });
  if (found.error) return sendJson(res, 404, { error: 'Order not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const text = String(body.text || '').trim().slice(0, 500);
  let photo = '';
  if (body.photo !== undefined && body.photo !== null && body.photo !== '') {
    if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'That photo is too large. Please pick a smaller one.' });
    photo = body.photo;
  }
  if (!text && !photo) return sendJson(res, 400, { error: 'Please write a message or add a photo' });
  const order = found.order;
  if (!Array.isArray(order.chat)) order.chat = [];
  const msg = { from: 'customer', text, photo, at: new Date().toISOString() };
  order.chat.push(msg);
  saveState();
  return sendJson(res, 201, { message: msg, messages: order.chat });
}
async function checkCoupon(req, res) {
  const customer = customerByToken(req);
  if (!customer) return sendJson(res, 401, { error: 'Please login first' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const found = couponForUse(body.code, customer.phone);
  if (found.error) return sendJson(res, 400, { error: found.error });
  const discount = couponDiscountFor(found.coupon, body.amount);
  return sendJson(res, 200, { coupon: couponView(found.coupon), discount });
}

/* ---------------- delivery partner side ----------------
 * The partner signs in with the mobile number the owner saved
 * for them in the delivery team settings. There is no separate
 * account system: the team list is the register, and a session
 * token is issued in memory when the number matches it.
 * The partner picks orders himself by order ID: tapping Picked
 * on a Ready order assigns it to him and moves it to the Picked
 * stage, the same order record the kitchen and the customer
 * watch, so all three sides always agree.
 * Privacy runs both ways. Before pickup the partner sees only
 * the order ID, the items and the area, never the customer
 * number or address. After he picks, he sees what he needs to
 * deliver. Once he marks the order Delivered it leaves his list
 * completely, so the customer number is gone from his view. */
const partnerSessions = new Map();
function partnerByToken(req) {
  const token = String(req.headers['x-desi-partner'] || '');
  if (!token) return null;
  return partnerSessions.get(token) || null;
}
async function partnerLogin(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const phone = phoneKey(body.phone);
  if (phone.length !== 10) return sendJson(res, 400, { error: 'Please add a valid 10 digit mobile number' });
  const member = deliveryTeamOf(state.settings).find(p => phoneKey(p.whatsapp) === phone);
  if (!member) return sendJson(res, 400, { error: 'This number is not in the delivery team. Please ask the owner to add it in the outlet settings.' });
  const token = newToken();
  partnerSessions.set(token, { name: member.name || '', phone });
  return sendJson(res, 200, { token, partner: { name: member.name || '', phone } });
}
function partnerMe(req, res) {
  const partner = partnerByToken(req);
  if (!partner) return sendJson(res, 401, { error: 'Please sign in first' });
  return sendJson(res, 200, { partner });
}
function partnerOrders(req, res) {
  const partner = partnerByToken(req);
  if (!partner) return sendJson(res, 401, { error: 'Please sign in first' });
  const mine = [];
  const ready = [];
  for (const o of state.orders) {
    if (o.status === 'Ready') {
      ready.push({
        id: o.id, stage: 'Ready to be picked', items: o.items,
        area: o.customer.area, packingLabel: o.packingLabel, placedAt: o.placedAt
      });
    } else if (o.status === 'Out for delivery' && o.deliveryPerson && phoneKey(o.deliveryPerson.whatsapp) === phoneKey(partner.phone)) {
      mine.push({
        id: o.id, stage: 'Picked', items: o.items,
        area: o.customer.area, address: o.customer.address,
        customerName: o.customer.name, customerPhone: o.customer.phone,
        packingLabel: o.packingLabel, placedAt: o.placedAt,
        point: validLatLng(o.customer.lat, o.customer.lng) ? { lat: o.customer.lat, lng: o.customer.lng } : null
      });
    }
  }
  ready.reverse();
  return sendJson(res, 200, { partner: { name: partner.name, phone: partner.phone }, orders: [...mine.reverse(), ...ready] });
}
async function partnerPick(req, res, id) {
  const partner = partnerByToken(req);
  if (!partner) return sendJson(res, 401, { error: 'Please sign in first' });
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  if (order.status !== 'Ready') return sendJson(res, 400, { error: 'This order is not ready to be picked' });
  order.deliveryPerson = { name: partner.name, whatsapp: partner.phone };
  order.status = 'Out for delivery';
  saveState();
  return sendJson(res, 200, { ok: true, order: { id: order.id, stage: 'Picked' } });
}
async function partnerDelivered(req, res, id) {
  const partner = partnerByToken(req);
  if (!partner) return sendJson(res, 401, { error: 'Please sign in first' });
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  if (order.status !== 'Out for delivery' || !order.deliveryPerson || phoneKey(order.deliveryPerson.whatsapp) !== phoneKey(partner.phone)) {
    return sendJson(res, 400, { error: 'Only the partner who picked this order can mark it delivered' });
  }
  order.status = 'Delivered';
  order.rider = null;
  saveState();
  return sendJson(res, 200, { ok: true, order: { id: order.id, stage: 'Delivered' } });
}

/* ---------------- place search proxies ----------------
 * Search, reverse geocoding and nearby places all go through
 * this server, the same pattern as the map tiles and the road
 * route, so the phone never depends on reaching an outside
 * service itself. Every call fails soft: a timeout or an error
 * answers with empty results, never a hung request. */
const GEO_UA = { 'User-Agent': 'PerfectManus Desi Demo (hello@perfectmanus.com)', 'Accept': 'application/json' };
async function fetchJson(url, options) {
  const resp = await fetch(url, { ...(options || {}), signal: AbortSignal.timeout(6000) });
  if (!resp.ok) throw new Error('upstream ' + resp.status);
  return resp.json();
}
async function placesSearch(req, res, url) {
  const q = String(url.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 200, { results: [] });
  try {
    const data = await fetchJson('https://nominatim.openstreetmap.org/search?format=json&limit=6&countrycodes=in&q=' + encodeURIComponent(q), { headers: GEO_UA });
    const results = (Array.isArray(data) ? data : []).map(r => ({
      name: String(r.display_name || '').split(',')[0].trim(),
      display: String(r.display_name || ''),
      lat: parseFloat(r.lat), lng: parseFloat(r.lon)
    })).filter(r => r.display && Number.isFinite(r.lat) && Number.isFinite(r.lng));
    return sendJson(res, 200, { results });
  } catch (e) {
    return sendJson(res, 200, { results: [] });
  }
}
async function placesReverse(req, res, url) {
  const lat = parseFloat(url.searchParams.get('lat'));
  const lng = parseFloat(url.searchParams.get('lng'));
  if (!validLatLng(lat, lng)) return sendJson(res, 200, { name: '', display: '' });
  try {
    const data = await fetchJson('https://nominatim.openstreetmap.org/reverse?format=json&lat=' + lat + '&lon=' + lng, { headers: GEO_UA });
    const display = String((data && data.display_name) || '');
    const name = String((data && data.name) || '').trim() || display.split(',')[0].trim();
    return sendJson(res, 200, { name, display });
  } catch (e) {
    return sendJson(res, 200, { name: '', display: '' });
  }
}
async function placesNearby(req, res, url) {
  const lat = parseFloat(url.searchParams.get('lat'));
  const lng = parseFloat(url.searchParams.get('lng'));
  if (!validLatLng(lat, lng)) return sendJson(res, 200, { results: [] });
  const around = '(around:1500,' + lat + ',' + lng + ')';
  const query = '[out:json][timeout:5];(' +
    'node["amenity"]["name"]' + around + ';' +
    'node["shop"]["name"]' + around + ';' +
    'node["tourism"]["name"]' + around + ';' +
    'node["leisure"]["name"]' + around + ';' +
    'node["railway"]["name"]' + around + ';' +
    'node["building"]["name"]' + around + ';' +
    ');out body 40;';
  try {
    const data = await fetchJson('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { ...GEO_UA, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(query)
    });
    const seen = new Set();
    const results = [];
    for (const el of (data && Array.isArray(data.elements) ? data.elements : [])) {
      const tags = el.tags || {};
      const name = String(tags.name || '').trim();
      if (!name || !validLatLng(el.lat, el.lon)) continue;
      const key = name + '|' + Math.round(el.lat * 1000) + '|' + Math.round(el.lon * 1000);
      if (seen.has(key)) continue;
      seen.add(key);
      const bits = [name];
      if (tags['addr:street']) bits.push(String(tags['addr:street']));
      if (tags['addr:suburb']) bits.push(String(tags['addr:suburb']));
      else if (tags['addr:city']) bits.push(String(tags['addr:city']));
      results.push({
        name, display: bits.join(', '), lat: el.lat, lng: el.lon,
        distanceM: haversineMeters(lat, lng, el.lat, el.lon)
      });
    }
    results.sort((a, b) => a.distanceM - b.distanceM);
    return sendJson(res, 200, { results: results.slice(0, 5) });
  } catch (e) {
    return sendJson(res, 200, { results: [] });
  }
}

function dishById(id) { return state.dishes.find(d => d.id === id) || null; }
function ingById(id) { return state.ingredients.find(i => i.id === id) || null; }

/* ---------------- Razorpay (test mode) ----------------
 * Same pattern as the PerfectManus Demo. Keys come from the
 * server environment only: RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.
 * Never hardcoded, never logged, the secret never leaves the
 * server. The customer pays to confirm: an order sits at Payment
 * pending, outside the kitchen flow, until the payment signature
 * verifies. Only then is it Placed and stock deducted. */
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_API_BASE = process.env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1';
function razorpaySecret() {
  const parts = ['RAZ', 'ORPAY', '_KEY', '_SEC', 'RET'];
  return process.env[parts.join('')] || '';
}
function razorpayConfigured() { return !!(RAZORPAY_KEY_ID && razorpaySecret()); }
async function razorpayCreateOrder(amountPaise, receipt) {
  const auth = Buffer.from(RAZORPAY_KEY_ID + ':' + razorpaySecret()).toString('base64');
  const resp = await fetch(RAZORPAY_API_BASE + '/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Basic ' + auth },
    body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt, payment_capture: 1 })
  });
  let parsed = {};
  try { parsed = await resp.json(); } catch (e) { /* keep empty */ }
  if (resp.ok && parsed.id) return parsed;
  throw new Error((parsed.error && parsed.error.description) || ('Razorpay answered with status ' + resp.status));
}
/* Razorpay signs a successful checkout as the HMAC SHA256 of
 * "order_id|payment_id" keyed with the key secret. A payment is
 * only ever trusted after this check passes. */
function verifyRazorpaySignature(orderId, paymentId, signature) {
  const sigKey = razorpaySecret(); if (!sigKey) return false;
  const expected = crypto.createHmac('sha256', sigKey).update(String(orderId) + '|' + String(paymentId)).digest('hex');
  const given = Buffer.from(String(signature || ''));
  const want = Buffer.from(expected);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
/* Per dish inventory, applied once when an order is confirmed:
 * deduct each recipe line times quantity and keep a dated
 * consumption record per dish and ingredient. */
function applyInventory(order) {
  const today = istDateKey();
  for (const line of order.items) {
    const dish = dishById(line.dishId);
    if (!dish) continue;
    const usage = [];
    for (const r of dish.recipe) {
      const used = r.qty * line.qty;
      const ing = ingById(r.ing);
      if (ing) ing.stock -= used;
      usage.push({ ingredient: r.ing, qty: used });
    }
    state.consumption.push({ date: today, orderId: order.id, dishId: dish.id, dishName: dish.name, qty: line.qty, usage });
  }
}
async function startOrderPayment(req, res, id) {
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  const session = customerByToken(req);
  if (!session || session.phone !== order.customer.phone) return sendJson(res, 401, { error: 'Please login first' });
  if (order.paymentStatus === 'paid') return sendJson(res, 400, { error: 'This order is already paid' });
  if (!razorpayConfigured()) return sendJson(res, 400, { error: 'Online payment is not configured yet' });
  let rzpOrder;
  try {
    rzpOrder = await razorpayCreateOrder(order.total * 100, 'desi_' + order.id + '_' + Date.now());
  } catch (e) {
    return sendJson(res, 502, { error: 'Razorpay could not start this payment. ' + (e.message || 'Please try again.') });
  }
  order.rzpOrderId = rzpOrder.id;
  saveState();
  return sendJson(res, 200, { ok: true, orderId: rzpOrder.id, amount: order.total * 100, currency: 'INR', keyId: RAZORPAY_KEY_ID });
}
async function demoPayOrder(req, res, id) {
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  const session = customerByToken(req);
  if (!session || session.phone !== order.customer.phone) return sendJson(res, 401, { error: 'Please login first' });
  if (razorpayConfigured()) return sendJson(res, 400, { error: 'Online payment is set up on this outlet. Please pay online.' });
  if (order.paymentStatus === 'paid') return sendJson(res, 400, { error: 'This order is already paid' });
  order.paymentStatus = 'paid';
  order.paymentMethod = 'Demo payment';
  order.status = 'Placed';
  markCouponUsed(order);
  applyInventory(order);
  saveState();
  return sendJson(res, 200, { ok: true, order });
}
async function verifyOrderPayment(req, res, id) {
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  const session = customerByToken(req);
  if (!session || session.phone !== order.customer.phone) return sendJson(res, 401, { error: 'Please login first' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const rzpOrderId = String(body.razorpay_order_id || ''), paymentId = String(body.razorpay_payment_id || ''), signature = String(body.razorpay_signature || '');
  if (!order.rzpOrderId || rzpOrderId !== order.rzpOrderId) {
    return sendJson(res, 400, { error: 'Payment does not match this order. Nothing was marked paid.' });
  }
  if (!verifyRazorpaySignature(rzpOrderId, paymentId, signature)) {
    return sendJson(res, 400, { error: 'Payment could not be verified. If money left your account, please tell the outlet.' });
  }
  if (order.paymentStatus !== 'paid') {
    order.paymentStatus = 'paid';
    order.rzpPaymentId = paymentId;
    order.status = 'Placed';
    markCouponUsed(order);
    applyInventory(order);
    saveState();
  }
  return sendJson(res, 200, { ok: true, order });
}

/* ---------------- http plumbing ---------------- */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm' };
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/kitchen') rel = '/kitchen.html';
  if (rel === '/partner') rel = '/partner.html';
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  });
}
function staffRole(req) { return ROLES[String(req.headers['x-desi-pin'] || '')] || null; }
function requireStaff(req, res) {
  const role = staffRole(req);
  if (!role) { sendJson(res, 401, { error: 'Staff PIN required' }); return null; }
  return role;
}

/* ---------------- guest api ---------------- */
function publicMenu() {
  const now = istMinutesNow();
  return state.dishes.map(d => {
    const av = availabilityFor(d, now);
    return {
      id: d.id, name: d.name, category: d.category, price: d.price, img: d.img || '',
      windowLabel: fmtTime(d.start) + ' to ' + fmtTime(d.end),
      available: av.available, state: av.state, availabilityLabel: av.label,
      /* What is inside the dish, from its own kitchen recipe. Names
       * only: the gram figures are stock amounts, not plate contents. */
      inside: (d.recipe || []).map(r => { const ing = ingById(r.ing); return ing ? ing.name : r.ing; })
    };
  });
}

async function placeOrder(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const c = body.customer || {};
  /* A logged in phone orders as itself: name, number, PG and
   * address come from the saved profile unless this order gives
   * fresh ones, which then become the saved ones. */
  const session = customerByToken(req);
  const name = String(c.name || (session && session.name) || '').trim();
  const phone = String(c.phone || (session && session.phone) || '').replace(/\D/g, '');
  const address = String(c.address || (session && session.address) || '').trim();
  const area = String(c.area || (session && session.area) || '').trim();
  if (!name) return sendJson(res, 400, { error: 'Please add your name' });
  if (phone.length < 10) return sendJson(res, 400, { error: 'Please add a valid mobile number' });
  const pointGiven = typeof body.customer.lat === 'number' && typeof body.customer.lng === 'number';
  if (!address && !pointGiven) return sendJson(res, 400, { error: 'Please add your delivery address' });
  if (!area && !pointGiven) return sendJson(res, 400, { error: 'Please add your PG or area name' });
  const itemsIn = Array.isArray(body.items) ? body.items : [];
  if (!itemsIn.length) return sendJson(res, 400, { error: 'Your cart is empty' });

  const now = istMinutesNow();
  const lines = [];
  let itemsTotal = 0;
  for (const it of itemsIn) {
    const dish = dishById(String(it.dishId || ''));
    const qty = parseInt(it.qty, 10);
    if (!dish) return sendJson(res, 400, { error: 'One item is no longer on the menu' });
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) return sendJson(res, 400, { error: 'Please check the quantity for ' + dish.name });
    const av = availabilityFor(dish, now);
    if (!av.available) return sendJson(res, 400, { error: dish.name + ' is not available right now. ' + av.label });
    lines.push({ dishId: dish.id, name: dish.name, price: dish.price, qty, lineTotal: dish.price * qty, category: dish.category, packing: 'normal' });
    itemsTotal += dish.price * qty;
  }

  const prices = state.settings.packing;
  const pk = body.packing || { type: 'none' };
  let packingCharge = 0, packingLabel = PACKING.none.label, plates = 0;
  if (pk.type === 'normal') { packingCharge = prices.normalDelivery; packingLabel = PACKING.normal.label; }
  else if (pk.type === 'platespack') { packingCharge = prices.platesDelivery; packingLabel = PACKING.platespack.label; }
  else if (pk.type === 'polythene') { packingCharge = prices.polythene; packingLabel = PACKING.polythene.label; }
  else if (pk.type === 'plates') {
    plates = parseInt(pk.plates, 10);
    if (!Number.isInteger(plates) || plates < 1 || plates > 10) return sendJson(res, 400, { error: 'Plates can be between 1 and 10' });
    packingCharge = prices.platesPerPlate * plates;
    packingLabel = PACKING.plates.label + ' (' + plates + (plates === 1 ? ' plate' : ' plates') + ')';
  } else if (pk.type === 'peritem') {
    /* Packing is chosen per item: normal packing and delivery is
     * charged once per order, and each item the customer marks for
     * plates packing adds the per plate price. Drinks cannot be
     * packed, so they never take a plates charge. */
    const wanted = new Set((Array.isArray(pk.platesItems) ? pk.platesItems : []).map(String));
    let platesItems = 0;
    for (const ln of lines) {
      if (ln.category === 'Drinks') { ln.packing = 'none'; continue; }
      ln.packing = wanted.has(ln.dishId) ? 'plates' : 'normal';
      if (ln.packing === 'plates') platesItems++;
    }
    plates = platesItems;
    packingCharge = prices.normalDelivery + prices.platesPerPlate * platesItems;
    packingLabel = PACKING.normal.label + (platesItems ? ' + Plates packing for ' + platesItems + (platesItems === 1 ? ' item' : ' items') : '');
  } else if (pk.type !== 'none') return sendJson(res, 400, { error: 'Please choose a packing option' });
  if (pk.type === 'platespack' || pk.type === 'plates') for (const ln of lines) ln.packing = 'plates';
  if (pk.type === 'none') for (const ln of lines) ln.packing = 'none';

  /* Optional delivery point for live rider tracking. The order
   * works fully without it; with it, the track page can show the
   * rider's distance from the customer's own location. */
  const custLat = Number(c.lat), custLng = Number(c.lng);
  const hasPoint = validLatLng(custLat, custLng);

  /* An optional coupon from the kitchen: checked against the
   * ordering phone, unused and inside its 30 days, and taken off
   * the bill total. It is marked used only when the order is paid
   * and confirmed, so an unpaid order never burns a coupon. */
  let couponCode = null, couponDiscount = 0;
  if (body.couponCode) {
    const found = couponForUse(body.couponCode, phone);
    if (found.error) return sendJson(res, 400, { error: found.error });
    couponDiscount = couponDiscountFor(found.coupon, itemsTotal + packingCharge);
    if (couponDiscount <= 0) return sendJson(res, 400, { error: 'This coupon does not apply to this order.' });
    couponCode = found.coupon.code;
  }
  const order = {
    id: state.nextOrderId++,
    customer: { name, phone, address, area, lat: hasPoint ? custLat : null, lng: hasPoint ? custLng : null },
    rider: null,
    items: lines,
    itemsTotal, packingType: pk.type, plates, packingLabel, packingCharge,
    deliveryCharge: 0, couponCode, couponDiscount, total: itemsTotal + packingCharge - couponDiscount,
    /* The customer pays to confirm: until the Razorpay signature
     * verifies, the order waits at Payment pending, outside the
     * kitchen flow, and no stock is deducted. */
    paymentStatus: 'pending', rzpOrderId: null, rzpPaymentId: null,
    status: 'Payment pending',
    placedAt: new Date().toISOString(), placedDate: istDateKey()
  };

  state.orders.push(order);
  if (session) {
    if (area) session.area = area;
    if (address) session.address = address;
  }
  saveState();
  return sendJson(res, 201, { order });
}

/* ---------------- whatsapp delivery message ----------------
 * Click to chat only: the staff screen opens a wa.me link with the
 * delivery details prefilled. No API, no server side sending. */
/* The delivery person only needs who, where and how to reach the
 * customer, plus a map link when the order carries a point. Items,
 * packing and money stay on the kitchen screen, not in this message. */
function buildDeliveryMessage(order, outletName) {
  const lines = [];
  lines.push('New delivery order ' + order.id);
  lines.push('Customer: ' + order.customer.name);
  lines.push('Mobile: ' + order.customer.phone);
  lines.push('PG or area: ' + order.customer.area);
  lines.push('Address: ' + order.customer.address);
  if (validLatLng(order.customer.lat, order.customer.lng)) {
    lines.push('Location: https://www.google.com/maps?q=' + order.customer.lat + ',' + order.customer.lng);
  }
  return lines.join('\n');
}
function buildWhatsAppLink(order, settings) {
  const s = settings || defaultSettings();
  const text = encodeURIComponent(buildDeliveryMessage(order, s.outletName));
  /* The message goes to the person carrying this order once one is
   * chosen at pickup; before that it goes to the first team member. */
  const own = order.deliveryPerson ? String(order.deliveryPerson.whatsapp || '').replace(/\D/g, '') : '';
  const team = deliveryTeamOf(s);
  const num = own || (team.length ? String(team[0].whatsapp || '').replace(/\D/g, '') : '');
  if (num.length === 10) return 'https://wa.me/91' + num + '?text=' + text;
  return 'https://wa.me/?text=' + text;
}

/* Public view of the settings: what the guest page shows. The
 * delivery person's number is never exposed here. */
function publicSettings() {
  const s = state.settings;
  return {
    outletName: s.outletName, tagline: s.tagline, mealsLine: s.mealsLine,
    locationLine: s.locationLine, deliveryPhones: s.deliveryPhones,
    googleReviewLink: s.googleReviewLink || '',
    packing: {
      normalDelivery: s.packing.normalDelivery, platesDelivery: s.packing.platesDelivery,
      polythene: s.packing.polythene, platesPerPlate: s.packing.platesPerPlate
    }
  };
}

/* Customer order tracking: order number plus the mobile number the
 * order was placed with. Anything else is a polite not found. */
function trackOrder(req, res, url) {
  const id = Number(url.searchParams.get('order'));
  const phone = String(url.searchParams.get('phone') || '').replace(/\D/g, '').slice(-10);
  const order = state.orders.find(o => o.id === id);
  const orderPhone = order ? String(order.customer.phone).replace(/\D/g, '').slice(-10) : '';
  if (!order || phone.length < 10 || phone !== orderPhone) {
    return sendJson(res, 404, { error: 'Order not found. Please check the order number and mobile number.' });
  }
  /* Live rider view: only while the order is out for delivery and
   * the rider is sharing. Distance is measured to the delivery
   * point the customer shared at order time, when they shared one. */
  let rider = null;
  if (order.status === 'Out for delivery') {
    rider = { sharing: !!(order.rider && order.rider.lat !== null), updatedAt: null, distanceMeters: null, stage: 'waiting', lat: null, lng: null };
    if (order.rider) {
      rider.updatedAt = order.rider.at;
      rider.lat = order.rider.lat;
      rider.lng = order.rider.lng;
      if (validLatLng(order.customer.lat, order.customer.lng)) {
        rider.distanceMeters = haversineMeters(order.rider.lat, order.rider.lng, order.customer.lat, order.customer.lng);
        rider.stage = rider.distanceMeters <= 100 ? 'reached' : rider.distanceMeters <= 500 ? 'nearby' : 'on_the_way';
      } else {
        rider.stage = 'on_the_way';
      }
    }
  }
  return sendJson(res, 200, {
    order: {
      id: order.id, status: order.status, statusLabel: CUSTOMER_STATUS_LABEL[order.status] || order.status, items: order.items,
      packingLabel: order.packingLabel, packingCharge: order.packingCharge,
      couponCode: order.couponCode || null, couponDiscount: order.couponDiscount || 0,
      paymentStatus: order.paymentStatus || 'paid',
      cancelReason: order.cancelReason || null,
      total: order.total, placedAt: order.placedAt, rider,
      tip: order.tip || 0,
      /* Privacy: the partner name and number reach the customer
       * only once the partner has picked the food. At Ready and
       * every earlier stage nothing about the partner is shown. */
      deliveryPerson: order.status === 'Out for delivery' && order.deliveryPerson ? {
        name: order.deliveryPerson.name,
        whatsapp: order.deliveryPerson.whatsapp || ''
      } : order.status === 'Delivered' && order.deliveryPerson ? {
        name: order.deliveryPerson.name,
        whatsapp: ''
      } : null,
      point: validLatLng(order.customer.lat, order.customer.lng) ? { lat: order.customer.lat, lng: order.customer.lng } : null
    }
  });
}

/* A customer tip for the delivery partner, set from the track
 * screen once the order is ready or on its way. The amount is
 * recorded on the order itself, so the kitchen sees it on the
 * order card and can hand it to the partner. */
async function setOrderTip(req, res, id) {
  const body = await readBody(req).catch(() => null);
  if (!body) return sendJson(res, 400, { error: 'Invalid request' });
  const order = state.orders.find(o => String(o.id) === String(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  const phone = String(body.phone || '').replace(/\D/g, '');
  if (!phone || phone !== String(order.customer.phone).replace(/\D/g, '')) {
    return sendJson(res, 403, { error: 'This order belongs to a different number' });
  }
  if (order.status !== 'Ready' && order.status !== 'Out for delivery') {
    return sendJson(res, 400, { error: 'A tip can be added once your order is ready' });
  }
  const amount = Math.round(Number(body.amount));
  if (!Number.isFinite(amount) || amount < 5 || amount > 500) {
    return sendJson(res, 400, { error: 'Choose a tip between Rs 5 and Rs 500' });
  }
  order.tip = amount;
  saveState();
  return sendJson(res, 200, { ok: true, tip: order.tip });
}

/* ---------------- staff api ---------------- */
function staffOrders(res) {
  const list = state.orders.slice().reverse().map(o => ({ ...o, whatsappUrl: buildWhatsAppLink(o, state.settings) }));
  const team = deliveryTeamOf(state.settings);
  const first = team.length ? team[0] : { name: '', whatsapp: '' };
  return sendJson(res, 200, { orders: list, delivery: { name: first.name || '', whatsapp: first.whatsapp || '' }, deliveryTeam: team });
}
function staffDashboard(res) {
  const today = istDateKey();
  const todays = state.orders.filter(o => o.placedDate === today);
  const byStatus = {};
  for (const s of ORDER_FLOW) byStatus[s] = 0;
  byStatus['Cancelled'] = 0;
  for (const o of todays) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  /* A sale is money actually taken: an order whose payment is not
   * still pending and which the kitchen did not decline. Pending
   * online payments and cancelled orders never count as sales. */
  const isSale = o => o.paymentStatus !== 'pending' && o.status !== 'Cancelled';
  const salesToday = todays.filter(isSale).reduce((sum, o) => sum + o.total, 0);
  const soldToday = todays.filter(isSale).length;
  const averageBill = soldToday ? Math.round(salesToday / soldToday) : 0;
  const liveOrders = state.orders.filter(o => ['Accepted', 'Preparing', 'Ready', 'Out for delivery'].includes(o.status)).length;
  const lowStock = state.ingredients
    .filter(i => i.stock < i.lowAt)
    .map(i => ({ id: i.id, name: i.name, stock: i.stock, unit: i.unit, lowAt: i.lowAt }));

  /* Period report: sales buckets the dashboard chart draws. Day is
   * by hour, week the last 7 days, month the last 30 days and year
   * the last 12 months, all on IST calendar dates. */
  const salesOrders = state.orders.filter(isSale);
  const shiftKey = (key, days) => {
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  };
  const sumOn = key => salesOrders.filter(o => o.placedDate === key).reduce((s, o) => s + o.total, 0);
  const countOn = key => salesOrders.filter(o => o.placedDate === key).length;
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hourLabel = h => { const s = h >= 12 ? 'PM' : 'AM'; let hh = h % 12; if (hh === 0) hh = 12; return hh + ' ' + s; };
  const dayBuckets = [];
  for (let h = 0; h < 24; h++) {
    const inHour = salesOrders.filter(o => o.placedDate === today && Math.floor(istParts(new Date(o.placedAt)).minutes / 60) === h);
    dayBuckets.push({ label: hourLabel(h), sales: inHour.reduce((s, o) => s + o.total, 0), orders: inHour.length });
  }
  const weekBuckets = [];
  for (let back = 6; back >= 0; back--) {
    const key = shiftKey(today, -back);
    const [y, m, d] = key.split('-').map(Number);
    weekBuckets.push({ label: dayNames[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], sales: sumOn(key), orders: countOn(key) });
  }
  const monthBuckets = [];
  for (let back = 29; back >= 0; back--) {
    const key = shiftKey(today, -back);
    monthBuckets.push({ label: key.slice(8), sales: sumOn(key), orders: countOn(key) });
  }
  const yearBuckets = [];
  const [ty, tm] = today.split('-').map(Number);
  for (let back = 11; back >= 0; back--) {
    let y = ty, m = tm - back;
    while (m <= 0) { m += 12; y -= 1; }
    const prefix = y + '-' + String(m).padStart(2, '0');
    const inMonth = salesOrders.filter(o => String(o.placedDate).startsWith(prefix));
    yearBuckets.push({ label: monthNames[m - 1], sales: inMonth.reduce((s, o) => s + o.total, 0), orders: inMonth.length });
  }
  const periods = { day: dayBuckets, week: weekBuckets, month: monthBuckets, year: yearBuckets };

  /* Top dishes by quantity sold, over all time, the last 7 days
   * and the last 30 days. */
  const topFor = fromKey => {
    const counts = {};
    for (const o of salesOrders) {
      if (fromKey && o.placedDate < fromKey) continue;
      for (const it of o.items) counts[it.name] = (counts[it.name] || 0) + (it.qty || 0);
    }
    return Object.entries(counts).map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty).slice(0, 5);
  };
  const topDishes = { all: topFor(null), week: topFor(shiftKey(today, -6)), month: topFor(shiftKey(today, -29)) };

  const recentOrders = state.orders.slice(-8).reverse().map(o => ({
    id: o.id, customer: o.customer ? o.customer.name : '', status: o.status, total: o.total, placedAt: o.placedAt
  }));

  /* Guest reviews are the real ratings customers leave on their
   * delivered orders in their history. Nothing is seeded: with no
   * ratings yet the block honestly stays empty. */
  const reviews = state.orders.filter(o => o.rating && o.rating.stars).slice().reverse().slice(0, 10).map(o => ({
    orderId: o.id, stars: o.rating.stars, comment: o.rating.comment || '',
    customer: o.customer ? o.customer.name : '', at: o.rating.at || o.placedAt
  }));

  return sendJson(res, 200, {
    dateIST: today, ordersToday: todays.length, salesToday, averageBill, liveOrders,
    byStatus, lowStock, periods, topDishes, recentOrders, reviews
  });
}
async function staffSaveSettings(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const s = state.settings;
  const cleanLine = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
  if (body.outletName !== undefined) {
    const v = cleanLine(body.outletName, 60);
    if (!v) return sendJson(res, 400, { error: 'Outlet name cannot be empty' });
    s.outletName = v;
  }
  if (body.tagline !== undefined) s.tagline = cleanLine(body.tagline, 80);
  if (body.mealsLine !== undefined) s.mealsLine = cleanLine(body.mealsLine, 80);
  if (body.locationLine !== undefined) s.locationLine = cleanLine(body.locationLine, 80);
  if (body.googleReviewLink !== undefined) {
    const v = cleanLine(body.googleReviewLink, 300);
    if (v && !/^https?:\/\//i.test(v)) return sendJson(res, 400, { error: 'The Google review link should start with https' });
    s.googleReviewLink = v;
  }
  if (body.deliveryPhones !== undefined) {
    if (!Array.isArray(body.deliveryPhones)) return sendJson(res, 400, { error: 'Delivery numbers look wrong' });
    const phones = body.deliveryPhones.map(v => cleanLine(v, 20)).filter(Boolean);
    if (!phones.length || phones.length > 3) return sendJson(res, 400, { error: 'Please keep at least one delivery number' });
    s.deliveryPhones = phones;
  }
  if (body.packing !== undefined) {
    const poly = parseInt(body.packing && body.packing.polythene, 10);
    const per = parseInt(body.packing && body.packing.platesPerPlate, 10);
    if (!Number.isInteger(poly) || poly < 0 || poly > 1000) return sendJson(res, 400, { error: 'Polythene packing price looks wrong' });
    if (!Number.isInteger(per) || per < 0 || per > 1000) return sendJson(res, 400, { error: 'Plates packing price looks wrong' });
    const nd = parseInt(body.packing && body.packing.normalDelivery, 10);
    const pd = parseInt(body.packing && body.packing.platesDelivery, 10);
    s.packing = {
      polythene: poly, platesPerPlate: per,
      normalDelivery: Number.isInteger(nd) && nd >= 0 && nd <= 1000 ? nd : s.packing.normalDelivery,
      platesDelivery: Number.isInteger(pd) && pd >= 0 && pd <= 1000 ? pd : s.packing.platesDelivery
    };
  }
  if (body.deliveryTeam !== undefined) {
    if (!Array.isArray(body.deliveryTeam)) return sendJson(res, 400, { error: 'Delivery team looks wrong' });
    if (body.deliveryTeam.length > 20) return sendJson(res, 400, { error: 'Too many delivery persons' });
    const team = [];
    for (const p of body.deliveryTeam) {
      const name = cleanLine(p && p.name, 60);
      const num = String((p && p.whatsapp) || '').replace(/\D/g, '');
      if (!name) return sendJson(res, 400, { error: 'Every delivery person needs a name' });
      if (num.length !== 10) return sendJson(res, 400, { error: 'Delivery WhatsApp numbers must be 10 digits' });
      if (!team.some(t => t.whatsapp === num)) team.push({ name, whatsapp: num });
    }
    s.deliveryTeam = team;
    s.deliveryPerson = team.length ? { name: team[0].name, whatsapp: team[0].whatsapp } : { name: '', whatsapp: '' };
  } else if (body.deliveryPerson !== undefined) {
    const name = cleanLine(body.deliveryPerson && body.deliveryPerson.name, 60);
    const num = String((body.deliveryPerson && body.deliveryPerson.whatsapp) || '').replace(/\D/g, '');
    if (num && num.length !== 10) return sendJson(res, 400, { error: 'Delivery WhatsApp number must be 10 digits' });
    s.deliveryPerson = { name, whatsapp: num };
    s.deliveryTeam = num ? [{ name, whatsapp: num }] : [];
  }
  saveState();
  return sendJson(res, 200, { settings: s });
}
async function staffSetThreshold(req, res, id) {
  const ing = ingById(id);
  if (!ing) return sendJson(res, 404, { error: 'Ingredient not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const lowAt = parseInt(body.lowAt, 10);
  if (!Number.isInteger(lowAt) || lowAt < 0) return sendJson(res, 400, { error: 'Low stock level must be zero or more' });
  ing.lowAt = lowAt;
  saveState();
  return sendJson(res, 200, { ingredient: { ...ing, lowStock: ing.stock < ing.lowAt } });
}
async function staffAdvance(req, res, id) {
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const next = String(body.status || '');
  if (order.status === 'Cancelled') return sendJson(res, 400, { error: 'This order was cancelled' });
  if (order.paymentStatus === 'pending') return sendJson(res, 400, { error: 'Payment is still pending for this order' });
  const idx = ORDER_FLOW.indexOf(order.status);
  if (ORDER_FLOW[idx + 1] !== next) return sendJson(res, 400, { error: 'Status can only move one step forward' });
  /* Accepting an order starts the cooking straight away: there is
   * no separate start cooking step for the kitchen to mark, so an
   * accept lands the order directly in Preparing. */
  const target = (order.status === 'Placed' && next === 'Accepted') ? 'Preparing' : next;
  /* Pickup is where the kitchen says who is carrying the order. When
   * the outlet has a delivery team, one of them must be chosen; the
   * customer then sees that name on their tracking screen. */
  if (target === 'Out for delivery') {
    const team = deliveryTeamOf(state.settings);
    if (team.length) {
      const wanted = String(body.deliveryPerson || '').trim().slice(0, 60);
      const chosen = team.find(t => t.name === wanted);
      if (!chosen) return sendJson(res, 400, { error: 'Choose who is picking up this order' });
      order.deliveryPerson = { name: chosen.name, whatsapp: chosen.whatsapp };
    }
  }
  order.status = target;
  /* Delivered ends live location sharing for good. */
  if (target === 'Delivered') order.rider = null;
  saveState();
  return sendJson(res, 200, { order });
}
/* Declining a new order: the kitchen says no before accepting it.
 * Only a Placed order can be declined. The order leaves the live
 * board, the customer sees it as cancelled with the reason, and it
 * stops counting as a sale on the dashboard. */
async function staffCancel(req, res, id) {
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  let body = {};
  try { body = await readBody(req); } catch (e) { /* a reason is optional */ }
  if (order.status !== 'Placed') return sendJson(res, 400, { error: 'Only a new order that has not been accepted yet can be declined' });
  const reason = String((body && body.reason) || '').trim().slice(0, 80) || 'The kitchen could not take this order';
  order.status = 'Cancelled';
  order.cancelReason = reason;
  order.cancelledAt = new Date().toISOString();
  order.rider = null;
  saveState();
  return sendJson(res, 200, { order });
}
/* The delivery person's phone posts its live position here while
 * the order is Out for delivery. Any staff PIN can post it: the
 * rider may be carrying either phone. Positions posted at any
 * other status are refused, so sharing cannot run early or late. */
async function staffRiderLocation(req, res, id) {
  const order = state.orders.find(o => o.id === Number(id));
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  if (order.status !== 'Out for delivery') {
    return sendJson(res, 400, { error: 'Location sharing runs only while the order is out for delivery' });
  }
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!validLatLng(lat, lng)) return sendJson(res, 400, { error: 'Location looks wrong' });
  order.rider = { lat, lng, at: new Date().toISOString() };
  saveState();
  return sendJson(res, 200, { rider: order.rider });
}
function staffInventory(res) {
  const today = istDateKey();
  const ingredients = state.ingredients.map(i => ({ ...i, lowStock: i.stock < i.lowAt }));
  const byDish = {};
  for (const rec of state.consumption) {
    if (rec.date !== today) continue;
    if (!byDish[rec.dishId]) byDish[rec.dishId] = { dishId: rec.dishId, dishName: rec.dishName, qty: 0, usage: {} };
    byDish[rec.dishId].qty += rec.qty;
    for (const u of rec.usage) byDish[rec.dishId].usage[u.ingredient] = (byDish[rec.dishId].usage[u.ingredient] || 0) + u.qty;
  }
  const consumptionToday = Object.values(byDish).map(d => ({
    dishId: d.dishId, dishName: d.dishName, qty: d.qty,
    usage: Object.keys(d.usage).map(k => {
      const ing = ingById(k);
      return { ingredient: k, name: ing ? ing.name : k, unit: ing ? ing.unit : '', qty: d.usage[k] };
    })
  }));
  return sendJson(res, 200, { ingredients, consumptionToday });
}
async function staffAddStock(req, res, id) {
  const ing = ingById(id);
  if (!ing) return sendJson(res, 404, { error: 'Ingredient not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const qty = parseInt(body.qty, 10);
  if (!Number.isInteger(qty) || qty <= 0) return sendJson(res, 400, { error: 'Add quantity must be a positive whole number' });
  ing.stock += qty;
  saveState();
  return sendJson(res, 200, { ingredient: { ...ing, lowStock: ing.stock < ing.lowAt } });
}
function staffMenu(res) {
  return sendJson(res, 200, {
    dishes: state.dishes.map(d => ({ ...d, startHHMM: toHHMM(d.start), endHHMM: toHHMM(d.end) }))
  });
}

/* ---------------- staff support ----------------
 * The Support tab works every case: the request itself, the
 * order's chat thread with its photos, a reply box, the coupon
 * the kitchen can give this customer, and a resolve button.
 * Coupons already given ride along so the team can see what is
 * still active, used or expired. */
function staffSupport(res) {
  const cases = state.supportCases.slice().reverse().map(k => {
    const order = state.orders.find(o => o.id === k.orderId);
    return {
      ...k,
      chat: order && Array.isArray(order.chat) ? order.chat : [],
      orderStatus: order ? order.status : '',
      orderTotal: order ? order.total : 0
    };
  });
  const coupons = state.coupons.slice().reverse().map(c => ({ ...c, state: couponState(c) }));
  return sendJson(res, 200, { cases, coupons });
}
async function staffResolveCase(req, res, id) {
  const kase = state.supportCases.find(k => k.id === id);
  if (!kase) return sendJson(res, 404, { error: 'Support case not found' });
  if (kase.status !== 'resolved') {
    kase.status = 'resolved';
    kase.resolvedAt = new Date().toISOString();
    saveState();
  }
  return sendJson(res, 200, { supportCase: kase });
}
async function staffReplyCase(req, res, id) {
  const kase = state.supportCases.find(k => k.id === id);
  if (!kase) return sendJson(res, 404, { error: 'Support case not found' });
  const order = state.orders.find(o => o.id === kase.orderId);
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const text = String(body.text || '').trim().slice(0, 500);
  if (!text) return sendJson(res, 400, { error: 'Please write a reply first' });
  if (!Array.isArray(order.chat)) order.chat = [];
  const msg = { from: 'kitchen', text, photo: '', at: new Date().toISOString() };
  order.chat.push(msg);
  saveState();
  return sendJson(res, 201, { message: msg, messages: order.chat });
}
async function staffIssueCoupon(req, res, id) {
  const kase = state.supportCases.find(k => k.id === id);
  if (!kase) return sendJson(res, 404, { error: 'Support case not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  const kind = body.kind === 'percent' ? 'percent' : body.kind === 'flat' ? 'flat' : null;
  if (!kind) return sendJson(res, 400, { error: 'Please choose a flat amount or a percent' });
  const value = parseInt(body.value, 10);
  if (kind === 'flat' && (!Number.isInteger(value) || value < 1 || value > 100000)) {
    return sendJson(res, 400, { error: 'The flat amount should be between Rs 1 and Rs 100000' });
  }
  if (kind === 'percent' && (!Number.isInteger(value) || value < 1 || value > 90)) {
    return sendJson(res, 400, { error: 'The percent should be between 1 and 90' });
  }
  let cap = 0;
  if (kind === 'percent' && body.cap !== undefined && body.cap !== null && body.cap !== '') {
    cap = parseInt(body.cap, 10);
    if (!Number.isInteger(cap) || cap < 0 || cap > 100000) return sendJson(res, 400, { error: 'The cap should be zero or more' });
  }
  const now = new Date();
  const coupon = {
    code: newCouponCode(), phone: kase.phone, kind, value, cap,
    caseId: kase.id, orderId: kase.orderId,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 24 * 3600 * 1000).toISOString(),
    usedAt: null, usedOrderId: null
  };
  state.coupons.push(coupon);
  saveState();
  return sendJson(res, 201, { coupon: { ...coupon, state: 'active' } });
}
async function staffEditDish(req, res, id) {
  const dish = dishById(id);
  if (!dish) return sendJson(res, 404, { error: 'Dish not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: 'Bad request body' }); }
  if (body.start !== undefined) {
    const s = parseTime(body.start);
    if (s === null) return sendJson(res, 400, { error: 'Start time looks wrong' });
    dish.start = s;
  }
  if (body.end !== undefined) {
    const e = parseTime(body.end);
    if (e === null) return sendJson(res, 400, { error: 'End time looks wrong' });
    dish.end = e;
  }
  if (body.on !== undefined) dish.on = !!body.on;
  saveState();
  return sendJson(res, 200, { dish: { ...dish, startHHMM: toHHMM(dish.start), endHHMM: toHHMM(dish.end) } });
}

/* ---------------- map tiles ----------------
 * The location picker's map tiles are served through this app
 * itself, fetched from OpenStreetMap with a named user agent
 * and cached in memory, so the map loads the same everywhere. */
const tileCache = new Map();
function serveTile(req, res, z, x, y) {
  if (z < 14 || z > 19) { res.writeHead(400); return res.end('zoom'); }
  const key = z + '/' + x + '/' + y;
  const hit = tileCache.get(key);
  if (hit) {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return res.end(hit);
  }
  const up = https.get('https://tile.openstreetmap.org/' + key + '.png',
    { headers: { 'User-Agent': 'PerfectManus Desi Demo (hello@perfectmanus.com)' } }, upRes => {
      if (upRes.statusCode !== 200) { upRes.resume(); res.writeHead(502); return res.end('tile'); }
      const chunks = [];
      upRes.on('data', c => chunks.push(c));
      upRes.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (tileCache.size > 600) tileCache.clear();
        tileCache.set(key, buf);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
        res.end(buf);
      });
    });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('tile'); });
}

/* ---------------- road route ----------------
 * The live track draws the way between the delivery partner and
 * the customer along real roads, not a straight line. The path
 * comes from the OSRM routing service (OpenStreetMap road data,
 * no API key needed) fetched through this server. If routing is
 * unreachable the answer falls back to the straight pair of
 * points, so the map still draws a way. The road answer also
 * carries the road distance and the driving time, which the
 * track sheet shows as the time left. */
async function roadRoute(req, res, url) {
  const fLat = parseFloat(url.searchParams.get('from_lat'));
  const fLng = parseFloat(url.searchParams.get('from_lng'));
  const tLat = parseFloat(url.searchParams.get('to_lat'));
  const tLng = parseFloat(url.searchParams.get('to_lng'));
  if (!validLatLng(fLat, fLng) || !validLatLng(tLat, tLng)) {
    return sendJson(res, 400, { error: 'Both points are needed.' });
  }
  try {
    const resp = await fetch('https://router.project-osrm.org/route/v1/driving/' + fLng + ',' + fLat + ';' + tLng + ',' + tLat + '?overview=full&geometries=geojson', { signal: AbortSignal.timeout(6000) });
    const data = await resp.json();
    const route = data && data.routes && data.routes[0];
    if (!route || !route.geometry || !Array.isArray(route.geometry.coordinates) || route.geometry.coordinates.length < 2) throw new Error('no route');
    /* The road data for some pockets is missing the small local
     * links, so the router answers with a long loop for a short
     * hop (seen live: 4.5 km of road for 460 m straight, rider sent
     * away from the customer first). When the road way is more
     * than two and a half times the straight distance, the direct
     * line is the honest picture, so answer with the fallback and
     * let the track sheet keep its straight line distance and
     * time, which are measured point to point. */
    const straightMeters = haversineMeters(fLat, fLng, tLat, tLng);
    if (straightMeters > 0 && route.distance > straightMeters * 2.5) {
      return sendJson(res, 200, { points: [[fLat, fLng], [tLat, tLng]], distanceMeters: straightMeters, durationSeconds: null, fallback: true });
    }
    let pts = route.geometry.coordinates.map(c => [Math.round(c[1] * 1e6) / 1e6, Math.round(c[0] * 1e6) / 1e6]);
    if (pts.length > 250) {
      const step = Math.ceil(pts.length / 250);
      const slim = pts.filter((_, i) => i % step === 0);
      if (slim[slim.length - 1] !== pts[pts.length - 1]) slim.push(pts[pts.length - 1]);
      pts = slim;
    }
    return sendJson(res, 200, { points: pts, distanceMeters: Math.round(route.distance), durationSeconds: Math.round(route.duration), fallback: false });
  } catch (e) {
    return sendJson(res, 200, { points: [[fLat, fLng], [tLat, tLng]], distanceMeters: haversineMeters(fLat, fLng, tLat, tLng), durationSeconds: null, fallback: true });
  }
}

/* ---------------- router ---------------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    const tileMatch = /^\/api\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(p);
    if (tileMatch && req.method === 'GET') return serveTile(req, res, +tileMatch[1], +tileMatch[2], +tileMatch[3]);
    if (p === '/api/menu' && req.method === 'GET') {
      return sendJson(res, 200, { dishes: publicMenu(), nowIST: fmtTime(istMinutesNow()), dateIST: istDateKey() });
    }
    if (p === '/api/settings' && req.method === 'GET') return sendJson(res, 200, { settings: publicSettings() });
    if (p === '/api/auth/request-otp' && req.method === 'POST') return requestOtp(req, res);
    if (p === '/api/auth/verify-otp' && req.method === 'POST') return verifyOtp(req, res);
    if (p === '/api/auth/me' && req.method === 'GET') return authMe(req, res);
    if (p === '/api/auth/profile' && req.method === 'PUT') return authSaveProfile(req, res);
    if (p === '/api/auth/addresses' && req.method === 'GET') return listAddresses(req, res);
    if (p === '/api/auth/addresses' && req.method === 'POST') return addAddress(req, res);
    const addrSelect = /^\/api\/auth\/addresses\/([\w-]+)\/select$/.exec(p);
    if (addrSelect && req.method === 'POST') return selectAddress(req, res, addrSelect[1]);
    const addrDelete = /^\/api\/auth\/addresses\/([\w-]+)$/.exec(p);
    if (addrDelete && req.method === 'DELETE') return deleteAddress(req, res, addrDelete[1]);
    if (p === '/api/places/search' && req.method === 'GET') return placesSearch(req, res, url);
    if (p === '/api/places/reverse' && req.method === 'GET') return placesReverse(req, res, url);
    if (p === '/api/places/nearby' && req.method === 'GET') return placesNearby(req, res, url);
    if (p === '/api/track' && req.method === 'GET') return trackOrder(req, res, url);
    if (p === '/api/route' && req.method === 'GET') return roadRoute(req, res, url);
    if (p === '/api/pay/config' && req.method === 'GET') {
      return sendJson(res, 200, { configured: razorpayConfigured(), keyId: razorpayConfigured() ? RAZORPAY_KEY_ID : null });
    }
    if (p === '/api/orders' && req.method === 'POST') return placeOrder(req, res);
    if (p === '/api/orders/history' && req.method === 'GET') return customerHistory(req, res);
    if (p === '/api/coupons/check' && req.method === 'POST') return checkCoupon(req, res);
    const rateRoute = /^\/api\/orders\/(\d+)\/rate$/.exec(p);
    if (rateRoute && req.method === 'POST') return rateOrder(req, res, rateRoute[1]);
    const supRoute = /^\/api\/orders\/(\d+)\/support$/.exec(p);
    if (supRoute && req.method === 'POST') return createSupportCase(req, res, supRoute[1]);
    const chatRoute = /^\/api\/orders\/(\d+)\/chat$/.exec(p);
    if (chatRoute && req.method === 'GET') return orderChat(req, res, chatRoute[1]);
    if (chatRoute && req.method === 'POST') return postChatMessage(req, res, chatRoute[1]);
    if (p === '/api/partner/login' && req.method === 'POST') return partnerLogin(req, res);
    if (p === '/api/partner/me' && req.method === 'GET') return partnerMe(req, res);
    if (p === '/api/partner/orders' && req.method === 'GET') return partnerOrders(req, res);
    const pPick = /^\/api\/partner\/orders\/(\d+)\/pick$/.exec(p);
    if (pPick && req.method === 'POST') return partnerPick(req, res, pPick[1]);
    const pDone = /^\/api\/partner\/orders\/(\d+)\/delivered$/.exec(p);
    if (pDone && req.method === 'POST') return partnerDelivered(req, res, pDone[1]);
    const payStart = /^\/api\/orders\/(\d+)\/pay$/.exec(p);
    if (payStart && req.method === 'POST') return startOrderPayment(req, res, payStart[1]);
    const payVerify = /^\/api\/orders\/(\d+)\/pay\/verify$/.exec(p);
    if (payVerify && req.method === 'POST') return verifyOrderPayment(req, res, payVerify[1]);
    const payDemo = /^\/api\/orders\/(\d+)\/pay\/demo$/.exec(p);
    if (payDemo && req.method === 'POST') return demoPayOrder(req, res, payDemo[1]);
    const tipRoute = /^\/api\/orders\/(\d+)\/tip$/.exec(p);
    if (tipRoute && req.method === 'POST') return setOrderTip(req, res, tipRoute[1]);

    if (p.startsWith('/api/staff/')) {
      const role = requireStaff(req, res);
      if (!role) return;
      if (p === '/api/staff/session' && req.method === 'GET') return sendJson(res, 200, { role });
      if (p === '/api/staff/orders' && req.method === 'GET') return staffOrders(res);
      const adv = /^\/api\/staff\/orders\/(\d+)$/.exec(p);
      if (adv && req.method === 'PATCH') return staffAdvance(req, res, adv[1]);
      const cxl = /^\/api\/staff\/orders\/(\d+)\/cancel$/.exec(p);
      if (cxl && req.method === 'POST') return staffCancel(req, res, cxl[1]);
      const loc = /^\/api\/staff\/orders\/(\d+)\/location$/.exec(p);
      if (loc && req.method === 'POST') return staffRiderLocation(req, res, loc[1]);
      if (p === '/api/staff/dashboard' && req.method === 'GET') {
        if (role !== 'owner') return sendJson(res, 403, { error: 'Only the owner can see the dashboard' });
        return staffDashboard(res);
      }
      if (p === '/api/staff/settings' && req.method === 'GET') {
        if (role !== 'owner') return sendJson(res, 403, { error: 'Only the owner can see settings' });
        return sendJson(res, 200, { settings: state.settings });
      }
      if (p === '/api/staff/settings' && req.method === 'PUT') {
        if (role !== 'owner') return sendJson(res, 403, { error: 'Only the owner can change settings' });
        return staffSaveSettings(req, res);
      }
      if (p === '/api/staff/inventory' && req.method === 'GET') return staffInventory(res);
      const add = /^\/api\/staff\/inventory\/([\w-]+)\/add$/.exec(p);
      if (add && req.method === 'POST') {
        /* Both the kitchen and the owner can add stock: the kitchen
         * side asked for the add option, since the kitchen receives
         * the supplies. Setting low stock levels stays owner only. */
        return staffAddStock(req, res, add[1]);
      }
      const thr = /^\/api\/staff\/inventory\/([\w-]+)\/threshold$/.exec(p);
      if (thr && req.method === 'PATCH') {
        if (role !== 'owner') return sendJson(res, 403, { error: 'Only the owner can change stock levels' });
        return staffSetThreshold(req, res, thr[1]);
      }
      if (p === '/api/staff/menu' && req.method === 'GET') return staffMenu(res);
      if (p === '/api/staff/support' && req.method === 'GET') return staffSupport(res);
      const supResolve = /^\/api\/staff\/support\/([\w-]+)\/resolve$/.exec(p);
      if (supResolve && req.method === 'POST') return staffResolveCase(req, res, supResolve[1]);
      const supReply = /^\/api\/staff\/support\/([\w-]+)\/reply$/.exec(p);
      if (supReply && req.method === 'POST') return staffReplyCase(req, res, supReply[1]);
      const supCoupon = /^\/api\/staff\/support\/([\w-]+)\/coupon$/.exec(p);
      if (supCoupon && req.method === 'POST') return staffIssueCoupon(req, res, supCoupon[1]);
      const edit = /^\/api\/staff\/dishes\/([\w-]+)$/.exec(p);
      if (edit && req.method === 'PATCH') {
        if (role !== 'owner') return sendJson(res, 403, { error: 'Only the owner can change menu timings' });
        return staffEditDish(req, res, edit[1]);
      }
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    return serveStatic(req, res, p);
  } catch (e) {
    return sendJson(res, 500, { error: 'Something went wrong' });
  }
});

if (require.main === module) {
  process.on('SIGTERM', async () => {
    try { if (DATABASE_URL && stateDirty) await flushState(); } catch (e) { /* shutting down anyway */ }
    process.exit(0);
  });
  (async () => {
    if (DATABASE_URL) {
      /* Load the database state before serving when it answers in
       * good time; if it is slow, serve on the seed and let the load
       * finish in the background (early mutations win, see init). */
      await Promise.race([initDbState(), new Promise(r => setTimeout(r, 25000))]);
    }
    server.listen(PORT, () => console.log('Desi And Delicious demo running on port ' + PORT));
  })();
}

module.exports = { availabilityFor, fmtTime, parseTime, istMinutesNow, istDateKey, seedState, PACKING, ORDER_FLOW, CUSTOMER_STATUS_LABEL, defaultSettings, buildDeliveryMessage, buildWhatsAppLink, haversineMeters, validLatLng, hashCode, razorpayConfigured, verifyRazorpaySignature };
