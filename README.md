# Delicious Restaurant

A full-stack restaurant website with menu, cart, orders, table reservations, and an admin panel.
Data now lives on the server (PostgreSQL) — sign in on any device and your cart, orders, and reservations follow you.

## Architecture
- **Frontend:** static pages in `Restro/` (`index.html`, `reservation.html`, `ui.html`, `admin.html`)
- **Backend:** Express API in `server/index.js` (+ `server/db.js`)
- **Database:** PostgreSQL (users, hashed sessions, cart, orders, reservations)
- **Auth:** email/password (bcrypt, server-side) + Google Sign-In (verified server-side) with HttpOnly session cookies
- **Payments:** Cash on Delivery, and optional eSewa ePay v2 (HMAC-signed form, verified via eSewa status API)

Prices and order totals are always computed on the server from the menu catalog — the client never sets prices.

## Local Development
1. Start a local Postgres (Docker example):
   ```bash
   docker run -d --name restro-pg -e POSTGRES_PASSWORD=devpass -e POSTGRES_DB=restro -p 5433:5432 postgres:16-alpine
   ```
2. Copy `.env.example` to `.env` and set:
   ```
   DATABASE_URL=postgres://postgres:devpass@localhost:5433/restro
   ADMIN_EMAIL=admin@restaurant.local
   ADMIN_PASSWORD=use-a-12-plus-char-password
   ALLOW_RESET_TOKEN_IN_RESPONSE=true   # local only — lets you test password reset without email
   ```
3. Install deps and run:
   ```bash
   npm install
   npm start          # http://localhost:3000
   ```
   Open `/` for the site, `/admin` for the admin panel (sign in with `ADMIN_EMAIL`).

## Deploy to Render (production)
The repo includes `render.yaml` (Blueprint): a **web service** + **managed Postgres**.

1. Push this repo to GitHub (make sure `.env` and `Restro/config.js` are NOT committed).
2. Render Dashboard → **New** → **Blueprint** → connect the repo. Render will create the database and web service from `render.yaml`.
   - Build command: `npm ci --omit=dev`
   - Start command: `node server/index.js`
   - Health check: `/api/config`
3. Set these environment variables on the web service (Dashboard → Environment):

| Variable | Value |
|----------|-------|
| `ADMIN_EMAIL` | Admin login email (seeded on first boot) |
| `ADMIN_PASSWORD` | Strong admin password, ≥ 12 chars |
| `GOOGLE_CLIENT_ID` | Google OAuth Client ID (`.apps.googleusercontent.com`). Optional — omit to disable Google sign-in. |
| `PUBLIC_BASE_URL` | Your public URL, e.g. `https://delicious-restaurant.onrender.com` |
| `ESEWA_SECRET_KEY` | eSewa merchant secret. **Leave empty to use Cash on Delivery only.** |
| `ESEWA_PRODUCT_CODE` | `EPAYTEST` for sandbox; your merchant code for live |

`DATABASE_URL` and `PGSSLMODE=require` are wired automatically from the Blueprint.

4. For live eSewa payments:
   - Get merchant credentials from eSewa, set `ESEWA_SECRET_KEY` / `ESEWA_PRODUCT_CODE`, and change `ESEWA_FORM_URL` / `ESEWA_STATUS_URL` to the live endpoints (`https://epay.esewa.com.np/...`).
   - The server signs each payment request with HMAC-SHA256 and verifies completion via eSewa's status API before marking an order paid. Do not trust browser-only payment confirmations.

5. In Google Cloud Console, add your Render origin (e.g. `https://delicious-restaurant.onrender.com`) under *Authorized JavaScript origins* for the OAuth client.

Your site will be live at the Render URL. Admin panel: `https://delicious-restaurant.onrender.com/admin`.

## Security Notes
- Passwords: bcrypt (cost 12), never stored or sent in plaintext. Sessions: random tokens, only SHA-256 hashes stored in Postgres, HttpOnly + SameSite=Lax cookies.
- Brute-force protection: login rate limiting + account lockout after repeated failures.
- Admin endpoints require an authenticated admin session (server-enforced).
- Security headers (CSP, HSTS, nosniff, X-Frame-Options) are set by the server.

**Rotate any previously committed secrets immediately:**
- The Google OAuth client secret (`GOCSPX-...`) was previously present in this repo — create new credentials in Google Cloud Console.
- The old admin password (`Admin@123`) was previously hardcoded — use a new, strong `ADMIN_PASSWORD`.

## Password Reset
`POST /api/auth/forgot-password` creates a reset token (hashed, 1-hour expiry). Delivery via email/SMS is not wired yet — for local testing set `ALLOW_RESET_TOKEN_IN_RESPONSE=true`. For production, send the token through your email/SMS provider and keep that flag off.
