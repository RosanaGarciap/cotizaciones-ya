import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  console.warn('[Cotizaciones Ya!] DATABASE_URL is not set in environment variables');
}

const useSsl =
  process.env.DB_SSL === 'true' ||
  process.env.NODE_ENV === 'production' ||
  Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.includes('render.com'));

// Shared PostgreSQL connection pool for queries and session storage
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: useSsl ? { rejectUnauthorized: false } : false
});

pool.on('connect', () => {
  console.log('[Cotizaciones Ya!] Connected client to PostgreSQL pool');
});

pool.on('error', (err) => {
  console.error('[Cotizaciones Ya!] Unexpected error on idle PostgreSQL client:', err);
});