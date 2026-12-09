// PostgreSQL pool + schema bootstrap
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;

const pool = new Pool({
  connectionString,
  ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } :
       (connectionString && connectionString.includes('render.com') ? { rejectUnauthorized: false } : false),
  max: 10,
});

pool.on('error', (err) => {
  console.error('Unexpected pool error:', err.message);
});

async function initSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      phone TEXT DEFAULT '',
      picture TEXT,
      provider TEXT NOT NULL DEFAULT 'local',
      google_sub TEXT UNIQUE,
      is_admin BOOLEAN NOT NULL DEFAULT false,
      failed_attempts INT NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ,
      reset_token_hash TEXT,
      reset_token_expiry TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS cart_items (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_id INT NOT NULL,
      name TEXT NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      quantity INT NOT NULL DEFAULT 1 CHECK (quantity >= 1 AND quantity <= 20),
      image TEXT DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(user_id, item_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name TEXT NOT NULL,
      user_email TEXT NOT NULL,
      user_phone TEXT NOT NULL,
      items JSONB NOT NULL,
      subtotal NUMERIC(10,2) NOT NULL,
      delivery_charge NUMERIC(10,2) NOT NULL DEFAULT 100,
      total NUMERIC(10,2) NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('cod','esewa')),
      payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed','cod_due')),
      esewa_ref TEXT,
      location JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'placed' CHECK (status IN ('placed','delivering','delivered','cancelled')),
      status_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE TABLE IF NOT EXISTS reservations (
      id SERIAL PRIMARY KEY,
      table_id INT NOT NULL,
      table_name TEXT NOT NULL,
      table_type TEXT NOT NULL,
      table_seats INT NOT NULL,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name TEXT NOT NULL,
      user_phone TEXT NOT NULL,
      user_email TEXT NOT NULL,
      date DATE NOT NULL,
      time TEXT NOT NULL,
      guests INT NOT NULL CHECK (guests >= 1 AND guests <= 6),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      cancelled_at TIMESTAMPTZ,
      cancelled_by_user_id INT
    );
    CREATE INDEX IF NOT EXISTS idx_res_user ON reservations(user_id);
    CREATE INDEX IF NOT EXISTS idx_res_table_date ON reservations(table_id, date, time);
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // Seed admin from env vars (idempotent)
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  if (adminEmail && adminPassword && adminPassword.length >= 12) {
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync(adminPassword, 12);
    const existing = await pool.query('SELECT id, is_admin FROM users WHERE email = $1', [adminEmail]);
    if (existing.rowCount === 0) {
      await pool.query(
        `INSERT INTO users (name, email, password_hash, is_admin, provider)
         VALUES ('Admin', $1, $2, true, 'local')`,
        [adminEmail, hash]
      );
      console.log('[seed] admin user created');
    } else if (!existing.rows[0].is_admin) {
      await pool.query('UPDATE users SET is_admin = true WHERE id = $1', [existing.rows[0].id]);
      console.log('[seed] existing user promoted to admin');
    }
  } else if (adminEmail || adminPassword) {
    console.warn('[seed] ADMIN_EMAIL/ADMIN_PASSWORD set but password < 12 chars — admin not seeded');
  }
}

module.exports = { pool, initSchema };
