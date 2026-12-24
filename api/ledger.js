const { getSql, ensureSchema, BANKS, TRANSACTION_TYPES, randomUUID } = require('./_db');
const { verifyFamilySession, readJson, sendJson } = require('./_auth');

const ALLOWED_BANKS = new Set(BANKS);
const ALLOWED_NAMES = new Set(['Kedharam', 'Usha', 'Raji', 'Shankra']);

function isValidMonth(m) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
}

function isValidDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
}

function currentMonthIST() {
  const now = new Date(Date.now() + 330 * 60 * 1000);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();

    if (!verifyFamilySession(req)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    const sql = getSql();

    if (req.method === 'GET') {
      const month = isValidMonth(req.query?.month || '') ? req.query.month : currentMonthIST();
      const monthStart = `${month}-01`;

      const [recurring, expenses] = await Promise.all([
        sql`
          SELECT id, expense_type, amount::float8 AS amount, type, bank, sort_order
          FROM recurring
          ORDER BY sort_order ASC, id ASC
        `,
        sql`
          SELECT
            id,
            TO_CHAR(spent_on, 'YYYY-MM-DD') AS expense_date,
            expense_type,
            amount::float8 AS amount,
            type,
            bank,
            added_by,
            note
          FROM expenses
          WHERE spent_on >= ${monthStart}::date
            AND spent_on < (${monthStart}::date + INTERVAL '1 month')
          ORDER BY spent_on DESC, id DESC
        `
      ]);

      return sendJson(res, 200, { month, recurring, expenses });
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const amount = Number(body.amount);
      const expenseType = String(body.expense_type || '').trim().slice(0, 60);
      const bank = String(body.bank || '').trim();
      const destinationBank = String(body.destination_bank || '').trim();
      const addedBy = String(body.added_by || '').trim();
      const expenseDate = String(body.expense_date || '').trim();
      const type = TRANSACTION_TYPES.includes(body.type) ? body.type : 'debit';
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
      const isCashWithdrawal = expenseType.toLowerCase() === 'cash withdrawal';
      const isBankTransfer = expenseType.toLowerCase() === 'bank transfer';
      const isAccountTransfer = isCashWithdrawal || isBankTransfer;

      if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
        return sendJson(res, 400, { error: 'Enter a valid amount greater than 0.' });
      }
      if (!expenseType) {
        return sendJson(res, 400, { error: 'Choose an expense type.' });
      }
      if (!ALLOWED_BANKS.has(bank)) {
        return sendJson(res, 400, { error: 'Choose a valid bank or Cash.' });
      }
      if (isCashWithdrawal && (bank === 'Cash' || type !== 'debit')) {
        return sendJson(res, 400, { error: 'Choose a bank account and Debit for a cash withdrawal.' });
      }
      if (isBankTransfer && (bank === 'Cash' || type !== 'debit')) {
        return sendJson(res, 400, { error: 'Choose a bank account and Debit for a bank transfer.' });
      }
      if (isBankTransfer
        && (!ALLOWED_BANKS.has(destinationBank) || destinationBank === 'Cash' || destinationBank === bank)) {
        return sendJson(res, 400, { error: 'Choose a different destination bank for the transfer.' });
      }
      if (!ALLOWED_NAMES.has(addedBy)) {
        return sendJson(res, 400, { error: 'Choose your name from the list.' });
      }
      if (!isValidDate(expenseDate)) {
        return sendJson(res, 400, { error: 'Choose a valid date.' });
      }

      const roundedAmount = Math.round(amount * 100) / 100;
      const transferId = isAccountTransfer ? randomUUID() : null;
      const inserted = isAccountTransfer
        ? await sql`
            INSERT INTO expenses (spent_on, expense_type, amount, type, bank, added_by, note, transfer_id)
            VALUES
              (${expenseDate}::date, ${expenseType}, ${roundedAmount}, 'debit', ${bank}, ${addedBy}, ${note}, ${transferId}::uuid),
              (${expenseDate}::date, ${expenseType}, ${roundedAmount}, 'credit', ${isCashWithdrawal ? 'Cash' : destinationBank}, ${addedBy}, ${note}, ${transferId}::uuid)
            RETURNING
              id,
              TO_CHAR(spent_on, 'YYYY-MM-DD') AS expense_date,
              expense_type,
              amount::float8 AS amount,
              type,
              bank,
              added_by,
              note
          `
        : await sql`
            INSERT INTO expenses (spent_on, expense_type, amount, type, bank, added_by, note)
            VALUES (${expenseDate}::date, ${expenseType}, ${roundedAmount}, ${type}, ${bank}, ${addedBy}, ${note})
            RETURNING
              id,
              TO_CHAR(spent_on, 'YYYY-MM-DD') AS expense_date,
              expense_type,
              amount::float8 AS amount,
              type,
              bank,
              added_by,
              note
          `;

      return sendJson(res, 201, { expense: inserted[0], expenses: inserted });
    }

    if (req.method === 'DELETE') {
      const id = Number(req.query?.id);
      if (!Number.isInteger(id) || id <= 0) {
        return sendJson(res, 400, { error: 'Invalid expense ID.' });
      }

      const deleted = await sql`
        DELETE FROM expenses
        WHERE id = ${id}
          OR transfer_id = (SELECT transfer_id FROM expenses WHERE id = ${id})
        RETURNING id
      `;
      if (deleted.length === 0) {
        return sendJson(res, 404, { error: 'Entry not found.' });
      }
      return sendJson(res, 200, { ok: true, id });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('ledger error:', err);
    return sendJson(res, 500, { error: 'Server error' });
  }
};