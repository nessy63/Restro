require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const { pool, initSchema } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_DAYS = 7;
const DELIVERY_CHARGE = 1;

const MENU = [
  { id: 1, name: "Momo", price: 4.99 },
  { id: 2, name: "Dal Bhat", price: 5.99 },
  { id: 3, name: "Chow Mein", price: 4.49 },
  { id: 4, name: "Sel Roti", price: 3.99 },
  { id: 5, name: "Chatamari", price: 5.49 },
  { id: 6, name: "Thukpa", price: 4.99 },
  { id: 7, name: "Newari Khaja Set", price: 6.99 },
  { id: 8, name: "Sekuwa", price: 5.99 },
  { id: 9, name: "Gundruk", price: 3.49 },
  { id: 10, name: "Yomari", price: 3.99 },
  { id: 11, name: "Bara", price: 3.49 },
  { id: 12, name: "Dhido & Saag", price: 4.49 },
  { id: 13, name: "Kwati", price: 4.99 },
  { id: 14, name: "Aloo Tama", price: 3.99 },
  { id: 15, name: "Mutton Curry", price: 7.99 },
  { id: 16, name: "Pork Choila", price: 6.49 },
  { id: 17, name: "Juju Dhau", price: 2.99 },
  { id: 18, name: "Samosa (3pc)", price: 2.99 },
  { id: 19, name: "Lassi", price: 2.49 },
  { id: 20, name: "Sikarni", price: 2.99 },
];
const MENU_BY_ID = new Map(MENU.map(m => [m.id, m]));

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function token() { return crypto.randomBytes(32).toString('hex'); }
function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }
function isPhone(v) { return /^\+?[\d\s\-()]{7,15}$/.test(v); }
function cleanStr(v, max = 200) { return String(v == null ? '' : v).trim().slice(0, max); }
function nowPlus(days) { return new Date(Date.now() + days * 86400000); }

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, name: u.name, email: u.email, phone: u.phone || '', picture: u.picture || null, provider: u.provider, isAdmin: !!u.is_admin, createdAt: u.created_at };
}

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-inline'", "https://accounts.google.com"],
      "img-src": ["'self'", "data:", "https://*.googleusercontent.com", "https://*.gstatic.com"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "font-src": ["'self'", "https://fonts.gstatic.com"],
      "connect-src": ["'self'", "https://nominatim.openstreetmap.org", "https://accounts.google.com", "https://www.googleapis.com"],
      "frame-src": ["https://accounts.google.com"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "frame-ancestors": ["'none'"],
      "form-action": ["'self'", "https://rc-epay.esewa.com.np", "https://epay.esewa.com.np"],
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

// Basic rate limits
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many requests. Try again later.' } });
const orderLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many order attempts. Try again later.' } });
app.use('/api/auth/', authLimiter);
app.use('/api/orders', orderLimiter);

function setSessionCookie(res, rawToken) {
  res.cookie('sid', rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PROD,
    path: '/',
    maxAge: SESSION_DAYS * 86400000,
  });
}
function clearSessionCookie(res) {
  res.clearCookie('sid', { httpOnly: true, sameSite: 'lax', secure: IS_PROD, path: '/' });
}

async function createSession(res, userId) {
  const raw = token();
  const hash = sha256(raw);
  await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [hash, userId, nowPlus(SESSION_DAYS)]);
  setSessionCookie(res, raw);
  return raw;
}

async function loadUser(req, _res, next) {
  req.user = null;
  const raw = req.cookies && req.cookies.sid;
  if (!raw) return next();
  try {
    const hash = sha256(raw);
    const r = await pool.query(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hash]
    );
    if (r.rowCount > 0) req.user = r.rows[0];
  } catch (e) {
    console.error('session load error');
  }
  next();
}
app.use(loadUser);

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Please sign in.' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Please sign in.' });
  if (!req.user.is_admin) return res.status(403).json({ success: false, message: 'Admin access required.' });
  next();
}

async function verifyGoogleCredential(credential) {
  // Verify via Google's tokeninfo endpoint server-side (no SDK needed).
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
  if (!r.ok) throw new Error('Invalid Google token');
  const payload = await r.json();
  const aud = process.env.GOOGLE_CLIENT_ID;
  if (!aud || payload.aud !== aud) throw new Error('Token audience mismatch');
  if (payload.email_verified !== 'true' && payload.email_verified !== true) throw new Error('Email not verified');
  const iss = payload.iss;
  if (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') throw new Error('Invalid issuer');
  if (!payload.email || !payload.sub) throw new Error('Missing claims');
  return payload;
}

// ---------- Auth ----------
app.get('/api/auth/me', (req, res) => {
  res.json({ success: true, user: publicUser(req.user), googleClientId: process.env.GOOGLE_CLIENT_ID || null });
});

app.post('/api/auth/signup', async (req, res) => {
  try {
    const name = cleanStr(req.body.name, 50);
    const email = cleanStr(req.body.email, 254).toLowerCase();
    const password = String(req.body.password || '');
    const phone = cleanStr(req.body.phone, 30);
    if (name.length < 2) return res.status(400).json({ success: false, message: 'Name must be 2-50 characters.' });
    if (!isEmail(email)) return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    if (phone && !isPhone(phone)) return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' });
    if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 chars with upper, lower, and number.' });
    }
    const exists = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
    if (exists.rowCount > 0) return res.status(409).json({ success: false, message: 'An account with this email already exists.' });
    const hash = await bcrypt.hash(password, 12);
    const ins = await pool.query(
      `INSERT INTO users (name,email,password_hash,phone,provider) VALUES ($1,$2,$3,$4,'local') RETURNING *`,
      [name, email, hash, phone]
    );
    const user = ins.rows[0];
    await createSession(res, user.id);
    res.json({ success: true, message: 'Account created successfully!', user: publicUser(user) });
  } catch (e) {
    console.error('signup error', e.message);
    res.status(500).json({ success: false, message: 'Could not create account.' });
  }
});

app.post('/api/auth/signin', async (req, res) => {
  try {
    const emailOrName = cleanStr(req.body.emailOrName, 254);
    const password = String(req.body.password || '');
    if (!emailOrName || !password) return res.status(400).json({ success: false, message: 'Email/name and password are required.' });
    let r;
    if (emailOrName.includes('@')) {
      r = await pool.query('SELECT * FROM users WHERE email=$1', [emailOrName.toLowerCase()]);
    } else {
      r = await pool.query('SELECT * FROM users WHERE lower(name)=lower($1) LIMIT 1', [emailOrName]);
    }
    if (r.rowCount === 0) return res.status(401).json({ success: false, message: 'Invalid email/name or password.' });
    const user = r.rows[0];
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      const mins = Math.ceil((new Date(user.locked_until) - Date.now()) / 60000);
      return res.status(423).json({ success: false, locked: true, message: `Too many failed attempts. Account locked for ${mins} minute(s).` });
    }
    if (!user.password_hash) return res.status(401).json({ success: false, message: 'This account uses Google sign-in.' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      const attempts = (user.failed_attempts || 0) + 1;
      const lock = attempts >= 5 ? new Date(Date.now() + 15 * 60000) : null;
      await pool.query('UPDATE users SET failed_attempts=$1, locked_until=$2 WHERE id=$3', [lock ? 0 : attempts, lock, user.id]);
      if (lock) return res.status(423).json({ success: false, locked: true, message: 'Too many failed attempts. Account locked for 15 minute(s).' });
      return res.status(401).json({ success: false, message: `Invalid email/name or password. ${5 - attempts} attempt(s) left.` });
    }
    await pool.query('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=$1', [user.id]);
    await createSession(res, user.id);
    res.json({ success: true, message: `Welcome back, ${user.name}!`, user: publicUser(user) });
  } catch (e) {
    console.error('signin error', e.message);
    res.status(500).json({ success: false, message: 'Sign in failed.' });
  }
});

app.post('/api/auth/google', async (req, res) => {
  try {
    const credential = String(req.body.credential || '');
    if (!credential) return res.status(400).json({ success: false, message: 'Missing credential.' });
    const payload = await verifyGoogleCredential(credential);
    const email = String(payload.email).toLowerCase();
    const name = cleanStr(payload.name || email.split('@')[0], 50);
    const picture = cleanStr(payload.picture || '', 500);
    const sub = String(payload.sub);
    let r = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    let user;
    if (r.rowCount > 0) {
      user = r.rows[0];
      await pool.query('UPDATE users SET picture=$1, google_sub=$2, provider=$3 WHERE id=$4', [picture, sub, 'google', user.id]);
      user.picture = picture; user.google_sub = sub; user.provider = 'google';
    } else {
      const ins = await pool.query(
        `INSERT INTO users (name,email,phone,picture,provider,google_sub) VALUES ($1,$2,'',$3,'google',$4) RETURNING *`,
        [name, email, picture, sub]
      );
      user = ins.rows[0];
    }
    await createSession(res, user.id);
    res.json({ success: true, message: `Welcome, ${user.name}!`, user: publicUser(user) });
  } catch (e) {
    console.error('google auth error', e.message);
    res.status(401).json({ success: false, message: 'Google sign-in failed.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const raw = req.cookies && req.cookies.sid;
    if (raw) await pool.query('DELETE FROM sessions WHERE token_hash=$1', [sha256(raw)]);
  } catch (e) { /* ignore */ }
  clearSessionCookie(res);
  res.json({ success: true });
});

// POST /api/auth/verify-password is intentionally NOT provided to the client.
// Password re-confirmation at checkout is no longer needed because the
// session cookie is HttpOnly and orders are created server-side under the
// authenticated user.

// ---------- Password reset (token delivered out-of-band in production) ----------
// NOTE: without an email provider this endpoint returns the token only when
// ALLOW_RESET_TOKEN_IN_RESPONSE=true (local/test). In production you must
// wire an email/SMS sender and remove that flag.
app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const identifier = cleanStr(req.body.identifier, 254);
    if (!identifier) return res.status(400).json({ success: false, message: 'Please enter your email or phone number.' });
    let r;
    if (identifier.includes('@')) {
      r = await pool.query('SELECT * FROM users WHERE email=$1', [identifier.toLowerCase()]);
    } else {
      const cleaned = identifier.replace(/[\s\-()]/g, '');
      r = await pool.query(`SELECT * FROM users WHERE phone <> '' AND regexp_replace(phone,'[\\s\\-()]','','g') = $1 LIMIT 1`, [cleaned]);
    }
    if (r.rowCount === 0) return res.status(404).json({ success: false, message: 'No account found with that email or phone.' });
    const user = r.rows[0];
    const raw = token();
    const hash = sha256(raw);
    await pool.query('DELETE FROM password_resets WHERE user_id=$1', [user.id]);
    await pool.query('INSERT INTO password_resets (token_hash,user_id,expires_at) VALUES ($1,$2,now() + interval \'15 minutes\')', [hash, user.id]);
    const maskedEmail = user.email.replace(/(.{2})(.*)(@.*)/, '$1***$3');
    const maskedPhone = user.phone ? user.phone.replace(/.{4}$/, '****') : null;
    // TODO(production): send `raw` via email/SMS. Never log it.
    const payload = { success: true, message: 'Account found.', userId: user.id, maskedEmail, maskedPhone };
    if (process.env.ALLOW_RESET_TOKEN_IN_RESPONSE === 'true') payload.resetToken = raw;
    res.json(payload);
  } catch (e) {
    console.error('forgot error', e.message);
    res.status(500).json({ success: false, message: 'Could not process request.' });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const userId = parseInt(req.body.userId, 10);
    const resetToken = String(req.body.resetToken || '');
    const newPassword = String(req.body.newPassword || '');
    if (!Number.isInteger(userId) || !resetToken) return res.status(400).json({ success: false, message: 'Invalid reset request.' });
    if (newPassword.length < 8 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 chars with upper, lower, and number.' });
    }
    const hash = sha256(resetToken);
    const r = await pool.query(
      `SELECT * FROM password_resets WHERE token_hash=$1 AND user_id=$2 AND expires_at > now()`,
      [hash, userId]
    );
    if (r.rowCount === 0) return res.status(401).json({ success: false, message: 'Invalid or expired reset token.' });
    await pool.query('DELETE FROM password_resets WHERE token_hash=$1', [hash]);
    const newHash = await bcrypt.hash(newPassword, 12);
    const u = await pool.query('UPDATE users SET password_hash=$1, failed_attempts=0, locked_until=NULL WHERE id=$2 RETURNING *', [newHash, userId]);
    if (u.rowCount === 0) return res.status(404).json({ success: false, message: 'Account not found.' });
    await pool.query('DELETE FROM sessions WHERE user_id=$1', [userId]);
    await createSession(res, userId);
    res.json({ success: true, message: 'Password reset successfully! You are now signed in.', user: publicUser(u.rows[0]) });
  } catch (e) {
    console.error('reset error', e.message);
    res.status(500).json({ success: false, message: 'Reset failed.' });
  }
});

app.put('/api/auth/phone', requireAuth, async (req, res) => {
  try {
    const phone = cleanStr(req.body.phone, 30);
    if (!isPhone(phone)) return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' });
    await pool.query('UPDATE users SET phone=$1 WHERE id=$2', [phone, req.user.id]);
    req.user.phone = phone;
    res.json({ success: true, user: publicUser(req.user) });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Could not update phone.' });
  }
});

app.delete('/api/auth/account', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM users WHERE id=$1', [req.user.id]);
    clearSessionCookie(res);
    res.json({ success: true, message: 'Your account and all your data have been deleted.' });
  } catch (e) {
    console.error('delete account error', e.message);
    res.status(500).json({ success: false, message: 'Could not delete account.' });
  }
});

// ---------- Cart ----------
function cartRow(r) {
  return { id: r.id, itemId: r.item_id, userId: r.user_id, name: r.name, price: Number(r.price), quantity: r.quantity, image: r.image || '' };
}
app.get('/api/cart', requireAuth, async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM cart_items WHERE user_id=$1 ORDER BY id', [req.user.id]);
    res.json({ success: true, items: r.rows.map(cartRow) });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not load cart.' }); }
});
app.post('/api/cart/items', requireAuth, async (req, res) => {
  try {
    const itemId = parseInt(req.body.itemId, 10);
    const delta = parseInt(req.body.delta ?? 1, 10);
    const menuItem = MENU_BY_ID.get(itemId);
    if (!menuItem) return res.status(400).json({ success: false, message: 'Unknown menu item.' });
    const clampedDelta = Math.max(-20, Math.min(20, delta || 1));
    const r = await pool.query(
      `INSERT INTO cart_items (user_id,item_id,name,price,quantity) VALUES ($1,$2,$3,$4,1)
       ON CONFLICT (user_id,item_id) DO UPDATE SET quantity = LEAST(20, GREATEST(1, cart_items.quantity + $5)), updated_at = now()
       RETURNING *`,
      [req.user.id, itemId, menuItem.name, menuItem.price, clampedDelta]
    );
    res.json({ success: true, item: cartRow(r.rows[0]) });
  } catch (e) { console.error('cart add', e.message); res.status(500).json({ success: false, message: 'Could not update cart.' }); }
});
app.put('/api/cart/items/:id', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const qty = parseInt(req.body.quantity, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, message: 'Invalid id.' });
    if (qty <= 0) {
      await pool.query('DELETE FROM cart_items WHERE id=$1 AND user_id=$2', [id, req.user.id]);
      return res.json({ success: true, removed: true });
    }
    const clamped = Math.min(20, Math.max(1, qty));
    const r = await pool.query('UPDATE cart_items SET quantity=$1, updated_at=now() WHERE id=$2 AND user_id=$3 RETURNING *', [clamped, id, req.user.id]);
    if (r.rowCount === 0) return res.status(404).json({ success: false, message: 'Cart item not found.' });
    res.json({ success: true, item: cartRow(r.rows[0]) });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not update cart.' }); }
});
app.delete('/api/cart/items/:id', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    await pool.query('DELETE FROM cart_items WHERE id=$1 AND user_id=$2', [id, req.user.id]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not remove item.' }); }
});
app.delete('/api/cart', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM cart_items WHERE user_id=$1', [req.user.id]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not clear cart.' }); }
});

// ---------- Orders & payment ----------
function orderRow(r) {
  return {
    id: r.id, userId: r.user_id, userName: r.user_name, userEmail: r.user_email, userPhone: r.user_phone,
    items: r.items, subtotal: Number(r.subtotal), deliveryCharge: Number(r.delivery_charge), total: Number(r.total),
    paymentMethod: r.payment_method, paymentStatus: r.payment_status, esewaRef: r.esewa_ref || null,
    location: r.location, status: r.status, statusUpdatedAt: r.status_updated_at, date: r.created_at,
  };
}

async function buildOrderFromCart(userId) {
  const cart = await pool.query('SELECT * FROM cart_items WHERE user_id=$1 ORDER BY id', [userId]);
  if (cart.rowCount === 0) return { error: 'Your cart is empty.' };
  const items = [];
  for (const row of cart.rows) {
    const menu = MENU_BY_ID.get(row.item_id);
    if (!menu) continue; // skip unknown
    const qty = Math.min(20, Math.max(1, parseInt(row.quantity, 10) || 1));
    items.push({ itemId: menu.id, name: menu.name, price: menu.price, quantity: qty, subtotal: +(menu.price * qty).toFixed(2) });
  }
  if (items.length === 0) return { error: 'Your cart contains no valid items.' };
  const subtotal = +items.reduce((s, i) => s + i.subtotal, 0).toFixed(2);
  const total = +(subtotal + DELIVERY_CHARGE).toFixed(2);
  return { items, subtotal, deliveryCharge: DELIVERY_CHARGE, total };
}

function esewaConfig() {
  const secret = process.env.ESEWA_SECRET_KEY || '';
  const productCode = process.env.ESEWA_PRODUCT_CODE || 'EPAYTEST';
  const formUrl = process.env.ESEWA_FORM_URL || 'https://rc-epay.esewa.com.np/api/epay/main/v2/form';
  const statusUrl = process.env.ESEWA_STATUS_URL || 'https://rc.esewa.com.np/api/epay/transaction/status/';
  return { secret, productCode, formUrl, statusUrl };
}
function esewaSignature(totalAmount, transactionUuid, productCode, secret) {
  // eSewa v2: HMAC-SHA256 over "total_amount=<v>,transaction_uuid=<v>,product_code=<v>"
  const message = `total_amount=${totalAmount},transaction_uuid=${transactionUuid},product_code=${productCode}`;
  return crypto.createHmac('sha256', secret).update(message).digest('base64');
}

app.post('/api/orders', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const phone = cleanStr(req.body.phone, 30);
    const paymentMethod = req.body.paymentMethod === 'esewa' ? 'esewa' : (req.body.paymentMethod === 'cod' ? 'cod' : null);
    const location = req.body.location && typeof req.body.location === 'object' ? req.body.location : null;
    if (!paymentMethod) return res.status(400).json({ success: false, message: 'Invalid payment method.' });
    if (!isPhone(phone)) return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' });
    const lat = Number(location && location.latitude);
    const lon = Number(location && location.longitude);
    const address = cleanStr(location && location.address, 500) || `${lat}, ${lon}`;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return res.status(400).json({ success: false, message: 'Delivery location is required.' });

    await client.query('BEGIN');
    const built = await buildOrderFromCartTx(client, req.user.id);
    if (built.error) { await client.query('ROLLBACK'); return res.status(400).json({ success: false, message: built.error }); }
    const { items, subtotal, deliveryCharge, total } = built;
    const txUuid = `DR-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const paymentStatus = paymentMethod === 'cod' ? 'cod_due' : 'pending';
    const orderStatus = 'placed';
    const ins = await client.query(
      `INSERT INTO orders (user_id,user_name,user_email,user_phone,items,subtotal,delivery_charge,total,payment_method,payment_status,esewa_ref,location,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [req.user.id, req.user.name, req.user.email, phone, JSON.stringify(items), subtotal, deliveryCharge, total,
       paymentMethod, paymentStatus, paymentMethod === 'esewa' ? txUuid : null,
       JSON.stringify({ latitude: lat, longitude: lon, address }), orderStatus]
    );
    // Clear cart
    await client.query('DELETE FROM cart_items WHERE user_id=$1', [req.user.id]);
    // Save phone on profile
    await client.query('UPDATE users SET phone=$1 WHERE id=$2 AND (phone IS NULL OR phone = \'\')', [phone, req.user.id]);
    await client.query('COMMIT');

    const order = orderRow(ins.rows[0]);
    if (paymentMethod === 'esewa') {
      const { secret, productCode, formUrl } = esewaConfig();
      if (!secret) {
        // No secret configured: mark as pending but tell client clearly
        return res.status(503).json({ success: false, message: 'eSewa is not configured on the server. Please choose Cash on Delivery or contact the restaurant.' });
      }
      const signature = esewaSignature(total.toFixed(2), txUuid, productCode, secret);
      const base = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
      return res.json({
        success: true,
        requiresPayment: true,
        order,
        esewa: {
          formUrl,
          fields: {
            amount: subtotal.toFixed(2),
            tax_amount: '0',
            total_amount: total.toFixed(2),
            transaction_uuid: txUuid,
            product_code: productCode,
            product_service_charge: '0',
            product_delivery_charge: deliveryCharge.toFixed(2),
            success_url: `${base}/api/payments/esewa/success`,
            failure_url: `${base}/api/payments/esewa/failure`,
            signed_field_names: 'total_amount,transaction_uuid,product_code',
            signature,
          }
        }
      });
    }
    // COD
    return res.json({ success: true, requiresPayment: false, order, message: 'Order placed! Pay cash on delivery.' });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('create order error', e.message);
    res.status(500).json({ success: false, message: 'Could not place order.' });
  } finally {
    client.release();
  }
});

async function buildOrderFromCartTx(client, userId) {
  const cart = await client.query('SELECT * FROM cart_items WHERE user_id=$1 ORDER BY id FOR UPDATE', [userId]);
  if (cart.rowCount === 0) return { error: 'Your cart is empty.' };
  const items = [];
  for (const row of cart.rows) {
    const menu = MENU_BY_ID.get(row.item_id);
    if (!menu) continue;
    const qty = Math.min(20, Math.max(1, parseInt(row.quantity, 10) || 1));
    items.push({ itemId: menu.id, name: menu.name, price: menu.price, quantity: qty, subtotal: +(menu.price * qty).toFixed(2) });
  }
  if (items.length === 0) return { error: 'Your cart contains no valid items.' };
  const subtotal = +items.reduce((s, i) => s + i.subtotal, 0).toFixed(2);
  const total = +(subtotal + DELIVERY_CHARGE).toFixed(2);
  return { items, subtotal, deliveryCharge: DELIVERY_CHARGE, total };
}

app.get('/api/orders/mine', requireAuth, async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY created_at DESC', [req.user.id]);
    res.json({ success: true, orders: r.rows.map(orderRow) });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not load orders.' }); }
});

// eSewa success callback (browser redirect) — verify server-side before trusting
app.get('/api/payments/esewa/success', async (req, res) => {
  try {
    const encoded = req.query.data;
    if (!encoded) return res.redirect('/?payment=failed');
    const decoded = JSON.parse(Buffer.from(String(encoded), 'base64').toString('utf8'));
    // decoded contains: transaction_code, status, total_amount, transaction_uuid, product_code, signed_field_names, signature
    const { transaction_uuid, total_amount, product_code } = decoded;
    const { statusUrl, productCode } = esewaConfig();
    // Verify with eSewa status API (source of truth)
    const statusResp = await fetch(`${statusUrl}?product_code=${encodeURIComponent(product_code || productCode)}&total_amount=${encodeURIComponent(total_amount)}&transaction_uuid=${encodeURIComponent(transaction_uuid)}`);
    const status = await statusResp.json();
    if (status && status.status === 'COMPLETE') {
      await pool.query(
        `UPDATE orders SET payment_status='paid', esewa_ref=$1, status_updated_at=now() WHERE esewa_ref=$2 AND payment_method='esewa'`,
        [status.ref_id || decoded.transaction_code || null, transaction_uuid]
      );
      return res.redirect('/?payment=success&order=' + encodeURIComponent(transaction_uuid));
    }
    await pool.query(`UPDATE orders SET payment_status='failed', status='cancelled', status_updated_at=now() WHERE esewa_ref=$1`, [transaction_uuid]);
    return res.redirect('/?payment=failed');
  } catch (e) {
    console.error('esewa success verify error', e.message);
    return res.redirect('/?payment=failed');
  }
});

app.get('/api/payments/esewa/failure', async (req, res) => {
  // We may not get transaction_uuid here reliably; best-effort: nothing to mark without it.
  res.redirect('/?payment=failed');
});

// ---------- Reservations ----------
function resRow(r) {
  return {
    id: r.id, tableId: r.table_id, tableName: r.table_name, tableType: r.table_type, tableSeats: r.table_seats,
    userId: r.user_id, userName: r.user_name, userPhone: r.user_phone, userEmail: r.user_email,
    date: (r.date instanceof Date ? r.date.toISOString().slice(0,10) : String(r.date).slice(0,10)),
    time: r.time, guests: r.guests, status: r.status, createdAt: r.created_at,
  };
}
app.get('/api/reservations/active', async (req, res) => {
  try {
    // Only future active reservations are exposed publicly
    const r = await pool.query(
      `SELECT * FROM reservations WHERE status='active' AND (date::text || 'T' || time)::timestamp > now() ORDER BY date, time`
    );
    res.json({ success: true, reservations: r.rows.map(resRow) });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not load reservations.' }); }
});
app.post('/api/reservations', requireAuth, async (req, res) => {
  try {
    const tableId = parseInt(req.body.tableId, 10);
    const tableName = cleanStr(req.body.tableName, 40);
    const tableType = cleanStr(req.body.tableType, 40);
    const tableSeats = parseInt(req.body.tableSeats, 10);
    const name = cleanStr(req.body.userName, 50) || req.user.name;
    const phone = cleanStr(req.body.userPhone, 30);
    const date = cleanStr(req.body.date, 10);
    const time = cleanStr(req.body.time, 10);
    const guests = parseInt(req.body.guests, 10);
    if (!Number.isInteger(tableId) || !tableName) return res.status(400).json({ success: false, message: 'Invalid table.' });
    if (!isPhone(phone)) return res.status(400).json({ success: false, message: 'Valid phone is required.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}/.test(time)) return res.status(400).json({ success: false, message: 'Invalid date/time.' });
    if (!Number.isInteger(guests) || guests < 1 || guests > 6) return res.status(400).json({ success: false, message: 'Invalid guest count.' });
    // conflict: same table, same date+time, active
    const conflict = await pool.query(
      `SELECT id FROM reservations WHERE table_id=$1 AND date=$2::date AND time=$3 AND status='active' LIMIT 1`,
      [tableId, date, time]
    );
    if (conflict.rowCount > 0) return res.status(409).json({ success: false, message: 'This table is already reserved for that date and time.' });
    const ins = await pool.query(
      `INSERT INTO reservations (table_id,table_name,table_type,table_seats,user_id,user_name,user_phone,user_email,date,time,guests,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,'active') RETURNING *`,
      [tableId, tableName, tableType, Number.isInteger(tableSeats)?tableSeats:2, req.user.id, name, phone, req.user.email, date, time, guests]
    );
    res.json({ success: true, reservation: resRow(ins.rows[0]) });
  } catch (e) { console.error('reservation create', e.message); res.status(500).json({ success: false, message: 'Could not create reservation.' }); }
});
app.post('/api/reservations/cancel', requireAuth, async (req, res) => {
  try {
    const tableId = parseInt(req.body.tableId, 10);
    if (!Number.isInteger(tableId)) return res.status(400).json({ success: false, message: 'Invalid table.' });
    const mineOnly = !req.user.is_admin;
    const q = mineOnly
      ? `UPDATE reservations SET status='cancelled', cancelled_at=now(), cancelled_by_user_id=$1 WHERE table_id=$2 AND user_id=$1 AND status='active' RETURNING id`
      : `UPDATE reservations SET status='cancelled', cancelled_at=now(), cancelled_by_user_id=$1 WHERE table_id=$2 AND status='active' RETURNING id`;
    const r = await pool.query(q, [req.user.id, tableId]);
    if (r.rowCount === 0) return res.status(404).json({ success: false, message: mineOnly ? 'You can only cancel your own reservation.' : 'No active reservation found.' });
    res.json({ success: true, cancelled: r.rowCount });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not cancel reservation.' }); }
});

// ---------- Admin ----------
app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const [users, orders, reservations, cart] = await Promise.all([
      pool.query('SELECT id,name,email,phone,is_admin,provider,created_at FROM users ORDER BY created_at DESC'),
      pool.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 500'),
      pool.query('SELECT * FROM reservations ORDER BY created_at DESC LIMIT 500'),
      pool.query('SELECT id,user_id,item_id,name,price,quantity FROM cart_items ORDER BY id DESC LIMIT 500'),
    ]);
    res.json({
      success: true,
      users: users.rows.map(u => ({ id:u.id,name:u.name,email:u.email,phone:u.phone||'',isAdmin:!!u.is_admin,provider:u.provider,createdAt:u.created_at })),
      orders: orders.rows.map(orderRow),
      reservations: reservations.rows.map(resRow),
      cart: cart.rows.map(r => ({ id:r.id,userId:r.user_id,itemId:r.item_id,name:r.name,price:Number(r.price),quantity:r.quantity })),
    });
  } catch (e) { console.error('admin overview', e.message); res.status(500).json({ success: false, message: 'Could not load admin data.' }); }
});
app.patch('/api/admin/orders/:id/status', requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const status = cleanStr(req.body.status, 20);
    if (!['placed','delivering','delivered','cancelled'].includes(status)) return res.status(400).json({ success: false, message: 'Invalid status.' });
    const r = await pool.query('UPDATE orders SET status=$1, status_updated_at=now() WHERE id=$2 RETURNING *', [status, id]);
    if (r.rowCount === 0) return res.status(404).json({ success: false, message: 'Order not found.' });
    res.json({ success: true, order: orderRow(r.rows[0]) });
  } catch (e) { res.status(500).json({ success: false, message: 'Could not update order.' }); }
});
app.delete('/api/admin/cart', requireAdmin, async (req, res) => {
  try { await pool.query('DELETE FROM cart_items'); res.json({ success: true }); }
  catch (e) { res.status(500).json({ success: false, message: 'Failed.' }); }
});
app.delete('/api/admin/reservations/cancelled', requireAdmin, async (req, res) => {
  try { await pool.query("DELETE FROM reservations WHERE status='cancelled'"); res.json({ success: true }); }
  catch (e) { res.status(500).json({ success: false, message: 'Failed.' }); }
});
app.delete('/api/admin/all', requireAdmin, async (req, res) => {
  try {
    // wipe data but keep the admin account
    await pool.query('DELETE FROM cart_items');
    await pool.query('DELETE FROM reservations');
    await pool.query('DELETE FROM orders');
    await pool.query('DELETE FROM users WHERE is_admin = false');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: 'Failed.' }); }
});

// Public config (safe values only)
app.get('/api/config', (_req, res) => {
  res.json({
    googleClientId: process.env.GOOGLE_CLIENT_ID || null,
    esewaEnabled: !!process.env.ESEWA_SECRET_KEY,
    deliveryCharge: DELIVERY_CHARGE,
  });
});

// ---------- Static frontend ----------
const staticDir = path.join(__dirname, '..', 'Restro');
app.use(express.static(staticDir, { extensions: ['html'] }));
// SPA-ish fallbacks
app.get('/admin', (_req, res) => res.sendFile(path.join(staticDir, 'admin.html')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(staticDir, 'index.html'));
});

// Error handler
app.use((err, _req, res, _next) => {
  console.error('Unhandled error', err.message);
  res.status(500).json({ success: false, message: 'Server error.' });
});

async function start() {
  if (!process.env.DATABASE_URL) {
    console.error('FATAL: DATABASE_URL is not set.');
    process.exit(1);
  }
  if (!process.env.SESSION_SECRET) {
    // not used for signing (we hash tokens) but require a secret to be set so deploys are intentional
    console.warn('WARNING: SESSION_SECRET is not set. Set a long random value in production.');
  }
  await initSchema();
  // cleanup expired sessions/resets periodically
  setInterval(() => {
    pool.query('DELETE FROM sessions WHERE expires_at < now()').catch(() => {});
    pool.query('DELETE FROM password_resets WHERE expires_at < now()').catch(() => {});
  }, 60 * 60 * 1000).unref();

  app.listen(PORT, () => {
    console.log(`Delicious Restaurant server listening on port ${PORT}`);
  });
}

start().catch((e) => {
  console.error('Failed to start:', e.message);
  process.exit(1);
});
