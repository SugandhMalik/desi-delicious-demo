# Desi And Delicious 100% Pure Veg, demo ordering app

A self contained demo of the PerfectManus home delivery ordering
system, built for Desi And Delicious at Law Gate near LPU. Guests
scan a QR in a PG or area, open this page, and order for home
delivery. No table sessions, no OTP.

## Run it

    node server.js

Port comes from the PORT environment variable, default 3104.
Guest page: http://localhost:3104/
Staff page: http://localhost:3104/kitchen

Persistence: when DATABASE_URL is set, the whole state (menu
timings, stock, orders, customers and the owner settings) lives in
a Neon Postgres database and survives restarts and deploys. For
local runs, DESI_STATE_FILE can point to a JSON file instead and
the state is snapshotted there on every change. With neither set,
a restart resets to the seed.

## Staff PINs

    Kitchen 2345
    Owner 1234

Staff calls carry the PIN in the x-desi-pin header, and the PIN
decides the role. Kitchen sees the delivery order board and a view
only stock screen. The Owner sees everything: a dashboard, the
same order board, full inventory with add stock and low stock
levels, menu timings, and settings. The server checks the role
again on every owner only action, so kitchen calls to settings,
timings, add stock, levels and the dashboard get a 403.

## What the demo shows

1. Guest delivery ordering: name, mobile, PG or area and address
   asked once, then the full menu with photos.
2. Time based menu availability: every dish has an IST time
   window. South Indian runs 8:00 AM to 4:00 PM, Evening Thali
   5:00 PM to 10:00 PM, the rest all day. Outside its window a
   dish stays visible, locked, with a label like Available after
   5:00 PM, and the server refuses orders for it.
3. Per dish inventory: each dish has a recipe. Placing an order
   deducts stock per recipe times quantity and records the usage.
   The staff Inventory screen shows live stock, low stock
   highlights, and what was used today per dish.
4. Packing choice at checkout: Polythene packing Rs 5 per order,
   Plates at Rs 20 per plate (1 to 10, defaulting to the number
   of thalis in the cart), or no packing at Rs 0. The packing
   line shows on the bill. Delivery is free. No GST breakup in
   this app.
5. Staff screens in two roles. Kitchen: delivery order cards with
   customer, address, items, packing, total and time placed, the
   one step status flow Placed, Preparing, Out for delivery,
   Delivered, and stock levels with today's usage, view only.
   Owner: a dashboard (orders today, sales today, orders waiting
   by status, low stock list), the same order board, full
   inventory, menu timings, and settings.
6. WhatsApp delivery details: the owner saves a delivery person
   (name and WhatsApp number) in Settings. Every order card then
   carries a gold "Send delivery details on WhatsApp" button that
   opens a wa.me chat to that number with the order number,
   customer, mobile, PG or area, address, items, packing and total
   prefilled. With no number saved the button opens the generic
   wa.me link so staff pick the contact in WhatsApp. Click to chat
   only, no WhatsApp API and no cost.
7. Settings (owner): outlet name lines, the delivery numbers shown
   to customers, packing prices (polythene per order, plates per
   plate) and the delivery person. Guest prices and the checkout
   read the packing prices from these settings. The delivery
   person starts empty; no real number is seeded.
8. Track your order: on the guest page a customer enters their
   order number and mobile number and sees the live status with
   the order lines and total, with a refresh button.

Everything is 100% pure veg, marked with the green veg dot.
Brand: deep teal and slate with gold, matching the outlet board,
with the gold D emblem and the tagline Desi Bhi, Delicious Bhi.
The two signboard photos Sam supplied live in brand_reference/
for reference only; the logo in the app is a clean SVG recreation.

## Tests

    node tests/api_test.js        (spawns its own server on 3105)
    /tmp/pwenv/bin/python tests/ui_test.py   (phone width, port 3106)

The API suite covers the settings save and read, the kitchen 403s,
the WhatsApp link builder, the edited packing price on a new bill,
order tracking and the dashboard. The UI suite covers both role
logins and their tabs, the WhatsApp button before and after a
delivery number is saved, and customer tracking following a
kitchen status advance.

Screenshots from the UI test live in test-screenshots/.
