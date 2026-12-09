# AGENTS.md

## Project overview

Full-stack restaurant website ("Delicious Restaurant") — static HTML + CSS + vanilla JS frontend with IndexedDB as local database. No build system, no package manager, no framework. Open `ui.html` in a browser to run.

## Structure

- `ui.html` — single-page site: hero, menu grid (20 items), footer, sign-up/sign-in modals, cart panel, order confirmation, order history, location banner. All inline `<style>` for the main layout.
- `signup.css` — modal overlay, Google auth button, sign-in button, and form input styles.
- `Frontend/db.js` — IndexedDB wrapper (users, orders, cart stores)
- `Frontend/auth.js` — Signup, signin, session management, UI state updates
- `Frontend/cart.js` — Shopping cart with IndexedDB persistence per user
- `Frontend/orders.js` — Order placement with geolocation, reverse geocoding, order history
- `Frontend/app.js` — Menu data (20 items), modal setup, location detection, app initialization

## Architecture

### Database (IndexedDB)
- **users** store: `{ id, name, email, password, createdAt }` — email indexed (unique)
- **orders** store: `{ id, userId, userName, userEmail, items[], total, location{latitude, longitude, address}, status, date }` — userId indexed
- **cart** store: `{ id, userId, itemId, name, price, quantity, image }` — userId indexed

### Auth Flow
- Sign up: creates user in IndexedDB, auto signs in, stores session in localStorage
- Sign in: looks up by email (unique index) or name, validates password, stores session
- Session: `localStorage.setItem('sessionId', userId)` — persists across page reloads
- Sign out: clears session from localStorage, clears cart from memory

### Order Flow
1. User adds items to cart (requires login)
2. Cart stored in IndexedDB per user
3. On checkout: browser requests geolocation (high accuracy)
4. Reverse geocodes coordinates via OpenStreetMap Nominatim API
5. Order saved to IndexedDB with items, total, and location
6. Cart cleared, confirmation modal shown

## Gotchas

- **CSS variable dependency**: `signup.css` uses CSS variables defined only in `ui.html`'s inline `<style>` block.
- **Menu items are JS data**: The 20 menu items are defined as a `MENU_ITEMS` array in `app.js` and rendered by `renderMenu()`.
- **Location requires HTTPS or localhost**: Geolocation API only works over HTTPS or on localhost.
- **bcrypt hashing**: Passwords are hashed with bcrypt (work factor 10, via vendored `bcryptjs` in `Frontend/bcrypt.min.js`). The library exposes itself as `window.dcodeIO.bcrypt` in browsers, so each page loads a one-line alias (`window.bcrypt = window.dcodeIO.bcrypt`) right after the script tag — auth.js/admin.html reference the plain `bcrypt` global. Legacy SHA-256/salt accounts are verified with `_checkStoredPassword` and auto-migrated to bcrypt on next successful sign-in. Password hashes/salts are never stored in localStorage, logged, returned from auth methods, shown in admin raw JSON, or included in backup exports (restored users must reset via Forgot Password).
- **Login attempt limiting**: 5 failed attempts per user/identifier → 15-minute lockout. Attempt keys in localStorage are SHA-256 hashed so no raw emails/names are stored. When the lockout triggers, the sign-in modal hands off to the Forgot Password flow (identifier pre-filled).
- **Password reset rate limiting**: Forgot-password lookups and password resets are capped at 3 per hour per identifier/user (separate `resetAttempts:` storage prefix). A successful reset clears the login lockout/attempt counters and signs the user in automatically with the new password.
- **Signup rate limiting**: Max 5 account creations per hour per browser (global `signupAttempts:` counter) to prevent mass account creation.
- **One-time reset token**: `forgotPassword` issues a one-time token (stored as SHA-256 hash, 15-min expiry) that `resetPassword` REQUIRES — resetting by raw `userId` alone is rejected.
- **Google JWT signature verified**: `googleSignIn` verifies the RS256 signature against Google's JWKS (`https://www.googleapis.com/oauth2/v3/certs`, cached 1h) before trusting any claims. Forged/unsigned tokens are rejected.
- **Session tokens**: `_storeSession` binds a random per-user token (hashed on the user record) so a guessed/mutated `userId` in localStorage cannot create a valid session.
- **Admin password is hashed in config.js**: `build.sh` emits only `ADMIN_PASSWORD_HASH` (SHA-256 of `ADMIN_PASSWORD` from env), never the plaintext. `admin.html` hashes the typed password with WebCrypto SHA-256 and compares digests in constant time; session tokens derive from the hash. Anyone who can read the built `config.js` cannot recover the password without brute-forcing it.
- **No HTML notifications**: `showNotification` always renders its message as plain text (the old `{html:true}` path is gone). Action buttons use `{action:{label,onClick}}` with `addEventListener`, never inline handlers or `innerHTML`.
- **No inline onclick**: Admin order-status buttons use delegated `data-order-id`/`data-status` attributes plus a `click` listener on `#ordersBody`, so a strict CSP without `'unsafe-inline'` for scripts is possible.
- **Reservation ownership**: `Tables.cancelReservation` only cancels reservations owned by the signed-in user (or all if the user is an admin).
- **Restore hardening**: `DB.importBackup` strips `password`/`salt`/`sessionTokenHash`/`resetTokenHash` from imported users and forces `passwordResetRequired`, matching export behaviour.
- **Order prices are trusted, not client-side**: `Orders.confirmOrder` recomputes every line from `MENU_ITEMS` and clamps quantity to 1–20, so tampered cart prices/quantities cannot produce Rs. 0 or negative totals.
- **Payment method + delivery charge**: Checkout asks for a payment method — eSewa or Cash on Delivery (stored on the order as `paymentMethod`, shown in order confirmation/history and the admin panel). A flat Rs. 100 delivery charge (`Orders.DELIVERY_CHARGE`) is added to every order's total; `subtotal`/`deliveryCharge`/`total` are stored separately.
- **Backup/restore is admin-only**: The full-database backup/restore buttons are visible and enforced for `isAdmin` users only (they contain all users' PII). Restore files are capped at 5 MB.
- **Admin session is token-bound**: `admin.html` stores a SHA-256(pw:timestamp) token in the admin session; setting `{loggedIn:true}` alone no longer grants access.
- **Config guard**: `build.sh` validates all env vars (`GOOGLE_CLIENT_ID`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`) and refuses to build if any are missing/weak. Generated `config.js` and `config.example.js` throw at runtime if values are missing/placeholder; `app.js` shows a visible error if `config.js` is absent. Only `ADMIN_PASSWORD_HASH` (SHA-256) is emitted — the plaintext `ADMIN_PASSWORD` never reaches the browser.
- **Security headers**: `render.yaml` sets HSTS, nosniff, XFO, Referrer-Policy, and CSP on every response; pages carry matching CSP meta tags. CSP allows `self`, Google Identity Services (`accounts.google.com/gsi/`), Nominatim (connect-src), and Google avatar/gstatic images.
- **Account deletion**: `Auth.deleteAccount()` removes the user record plus their orders, cart items, and reservations.
- **No cookies**: The app uses no cookies; sessions and attempt counters live in localStorage only.
- **Third-party data sends**: Google Identity Services receives the OAuth flow (email/name/picture); OpenStreetMap Nominatim receives user GPS coordinates for reverse geocoding (no extra fields).
- **IndexedDB is origin-scoped**: Data persists per domain/origin.

## Conventions

- CSS theme variables are defined in `ui.html` `:root` block. Reference these in new CSS.
- Modal styles and auth-related styles live in `signup.css`; layout styles live inline in `ui.html`.
- All JS modules are loaded in `ui.html` bottom in dependency order: db → auth → cart → orders → app.
- Notifications use the `showNotification(message, type)` function from `auth.js`.
