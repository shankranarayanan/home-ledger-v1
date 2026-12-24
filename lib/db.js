'use strict';

const { neon } = require('@neondatabase/serverless');

const BANKS = ['ICICI Bank', 'SBI Bank', 'SBI Bank (Shankra)', 'Indian Bank', 'Indian Overseas Bank', 'Cash'];
const TRANSACTION_TYPES = ['debit', 'credit'];

let sql = null;
let ready = null;

function getSql() {
  if (!sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error('DATABASE_URL is not set. Connect a Neon database to the Vercel project.');
    sql = neon(url);
  }
  return sql;
}

// Creates the tables the first time the site runs, so there is no SQL to paste by hand.
// Safe to run again: tables are only created if missing, and the fixed monthly bills
// are only inserted while that table is empty.
function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      const q = getSql();

      await q`CREATE TABLE IF NOT EXISTS expenses (
        id           SERIAL PRIMARY KEY,
        amount       NUMERIC(12,2) NOT NULL CHECK (amount > 0),
        type         VARCHAR(10)   NOT NULL CHECK (type IN ('debit', 'credit')) DEFAULT 'debit',
        expense_type VARCHAR(60)   NOT NULL,
        bank         VARCHAR(30)   NOT NULL CHECK (bank IN ('ICICI Bank','SBI Bank','SBI Bank (Shankra)','Indian Bank','Indian Overseas Bank','Cash')),
        added_by     VARCHAR(40)   NOT NULL DEFAULT '',
        spent_on     DATE          NOT NULL,
        note         TEXT,
        created_at   TIMESTAMPTZ   NOT NULL DEFAULT now()
      )`;
      await q`CREATE INDEX IF NOT EXISTS idx_expenses_spent_on ON expenses (spent_on)`;
      await q`CREATE INDEX IF NOT EXISTS idx_expenses_type ON expenses (type)`;

      await q`CREATE TABLE IF NOT EXISTS recurring (
        id           SERIAL PRIMARY KEY,
        expense_type VARCHAR(60)   NOT NULL UNIQUE,
        amount       NUMERIC(12,2) NOT NULL,
        type         VARCHAR(10)   NOT NULL CHECK (type IN ('debit', 'credit')) DEFAULT 'debit',
        bank         VARCHAR(30)   NOT NULL CHECK (bank IN ('ICICI Bank','SBI Bank','SBI Bank (Shankra)','Indian Bank','Indian Overseas Bank','Cash')),
        sort_order   INT           NOT NULL DEFAULT 0
      )`;

      await q`CREATE TABLE IF NOT EXISTS login_attempts (
        ip           TEXT PRIMARY KEY,
        misses       INT NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;

      // Migration: Add type column if it doesn't exist (for existing deployments)
      await q`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS type VARCHAR(10) DEFAULT 'debit'`;
      await q`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS note TEXT`;
      await q`ALTER TABLE recurring ADD COLUMN IF NOT EXISTS type VARCHAR(10) DEFAULT 'debit'`;

      // Ensure constraints are correct
      await q`DO $$ BEGIN
        ALTER TABLE expenses ALTER COLUMN type SET DEFAULT 'debit';
      EXCEPTION WHEN OTHERS THEN END $$`;

      await q`DO $$ BEGIN
        ALTER TABLE recurring ALTER COLUMN type SET DEFAULT 'debit';
      EXCEPTION WHEN OTHERS THEN END $$`;

      await q`INSERT INTO recurring (expense_type, amount, type, bank, sort_order)
        SELECT * FROM (VALUES
          ('EMI',                  76000.00, 'debit', 'ICICI Bank', 1),
          ('Children SIP',         12000.00, 'debit', 'ICICI Bank', 2),
          ('Milk',                  3000.00, 'debit', 'ICICI Bank', 3),
          ('Vegetables',            3000.00, 'debit', 'ICICI Bank', 4),
          ('Petrol',                2000.00, 'debit', 'ICICI Bank', 5),
          ('Metro card recharges',  2000.00, 'debit', 'ICICI Bank', 6),
          ('Salary - Shankra',      120000.00, 'credit', 'ICICI Bank', 10),
          ('Salary - Usha',          80000.00, 'credit', 'SBI Bank', 11)
        ) AS t(expense_type, amount, type, bank, sort_order)
        WHERE NOT EXISTS (SELECT 1 FROM recurring)
        ON CONFLICT (expense_type) DO NOTHING`;
    })().catch((e) => {
      ready = null; // try again on the next request
      throw e;
    });
  }
  return ready;
}

module.exports = { BANKS, TRANSACTION_TYPES, getSql, ensureSchema };