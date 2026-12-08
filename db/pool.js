// Imports the pg module to create and manage a PostgreSQL connection pool.
import pg from 'pg';

const { Pool } = pg;
const isProduction = process.env.NODE_ENV === 'production';

// Creates and reuses a pool of PostgreSQL connections using DATABASE_URL instead of opening a new connection per query.
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Enables SSL when running in production (such as on Render) and disables it for local connections.
  ssl: isProduction ? { rejectUnauthorized: false } : false,
  // Closes idle client connections after 60 seconds so connections are not left hanging.
  idleTimeoutMillis: 60000,
});

// Logs errors emitted by idle clients in the pool so an unexpected backend disconnect does not crash the Node process.
pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL pool error on idle client:', err);
});

// Exporting `pool` allows connect-pg-simple and route modules (such as auth.routes.js) to borrow connections from this shared pool.