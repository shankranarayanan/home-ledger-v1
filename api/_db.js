const { neon } = require('@neondatabase/serverless');
const { randomUUID } = require('node:crypto');

const BANKS = ['ICICI Bank', 'SBI Bank', 'SBI Bank (Shankra)', 'Indian Bank', 'Indian Overseas Bank', 'Cash'];
const TRANSACTION_TYPES = ['debit', 'credit'];

let schemaReadyPromise = null;

function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL environment variable is not set.');
  }
  return neon(process.env.DATABASE_URL);
}

const DEFAULT_RECURRING = [
  { expense_type: 'EMI', amount: 80000, type: 'debit', bank: 'ICICI Bank', sort_order: 1 },
];

async function ensureSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      const sql = getSql();

      await sql`
        CREATE TABLE IF NOT EXISTS recurring (
          id SERIAL PRIMARY KEY,
          expense_type TEXT NOT NULL UNIQUE,
          amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
          type TEXT NOT NULL CHECK (type IN ('debit', 'credit')) DEFAULT 'debit',
          bank TEXT NOT NULL,
          sort_order INT NOT NULL DEFAULT 0
        )
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS expenses (
          id SERIAL PRIMARY KEY,
          spent_on DATE NOT NULL,
          expense_type TEXT NOT NULL,
          amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
          type TEXT NOT NULL CHECK (type IN ('debit', 'credit')) DEFAULT 'debit',
          bank TEXT NOT NULL,
          added_by TEXT NOT NULL,
          note TEXT,
          transfer_id UUID,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;

      await sql`
        CREATE INDEX IF NOT EXISTS idx_expenses_date
        ON expenses (spent_on DESC, id DESC)
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS login_attempts (
          attempt_key TEXT PRIMARY KEY,
          failures INT NOT NULL DEFAULT 0,
          locked_until TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )
      `;

      // Migration for existing deployments
      await sql`
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS type TEXT CHECK (type IN ('debit', 'credit')) DEFAULT 'debit'
      `;
      await sql`
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS note TEXT
      `;
      await sql`
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS transfer_id UUID
      `;
      await sql`
        ALTER TABLE recurring ADD COLUMN IF NOT EXISTS type TEXT CHECK (type IN ('debit', 'credit')) DEFAULT 'debit'
      `;

      const bankConstraints = await sql`
        SELECT conname, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint
        WHERE conrelid IN ('expenses'::regclass, 'recurring'::regclass)
          AND conname IN ('expenses_bank_check', 'recurring_bank_check')
      `;
      for (const constraint of bankConstraints) {
        if (constraint.definition.includes('SBI Bank (Shankra)')) continue;
        if (constraint.conname === 'expenses_bank_check') {
          await sql`ALTER TABLE expenses DROP CONSTRAINT expenses_bank_check`;
          await sql`
            ALTER TABLE expenses ADD CONSTRAINT expenses_bank_check
            CHECK (bank IN ('ICICI Bank', 'SBI Bank', 'SBI Bank (Shankra)', 'Indian Bank', 'Indian Overseas Bank', 'Cash'))
          `;
        } else if (constraint.conname === 'recurring_bank_check') {
          await sql`ALTER TABLE recurring DROP CONSTRAINT recurring_bank_check`;
          await sql`
            ALTER TABLE recurring ADD CONSTRAINT recurring_bank_check
            CHECK (bank IN ('ICICI Bank', 'SBI Bank', 'SBI Bank (Shankra)', 'Indian Bank', 'Indian Overseas Bank', 'Cash'))
          `;
        }
      }

      const seeded = await sql`
        SELECT value FROM app_meta WHERE key = 'recurring_seeded'
      `;

      if (seeded.length === 0) {
        const existing = await sql`SELECT COUNT(*)::int AS cnt FROM recurring`;
        if (existing[0].cnt === 0) {
          for (const item of DEFAULT_RECURRING) {
            await sql`
              INSERT INTO recurring (expense_type, amount, type, bank, sort_order)
              VALUES (${item.expense_type}, ${item.amount}, ${item.type}, ${item.bank}, ${item.sort_order})
              ON CONFLICT (expense_type) DO NOTHING
            `;
          }
        }
        await sql`
          INSERT INTO app_meta (key, value)
          VALUES ('recurring_seeded', 'true')
          ON CONFLICT (key) DO NOTHING
        `;
      }
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

module.exports = { BANKS, TRANSACTION_TYPES, getSql, ensureSchema, randomUUID };