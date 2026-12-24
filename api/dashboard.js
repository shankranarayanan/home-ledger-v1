const { getSql, ensureSchema, BANKS, TRANSACTION_TYPES } = require('./_db');
const { verifyAdminSession, readJson, sendJson } = require('./_auth');

const MEMBERS = ['Kedharam', 'Usha', 'Raji', 'Shankra'];
const DISCRETIONARY_TYPES = new Set(['Eating out', 'Shopping', 'Travel', 'Gifts']);

function formatINR(n) {
  return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

function buildInsights({ months, categoryRows, bankRows, fixedTotal, fixedItems, latestMonth }) {
  const insights = [];

  if (!latestMonth || (latestMonth.variableTotal === 0 && fixedTotal === 0)) {
    insights.push({
      level: 'info',
      title: 'Start logging expenses to unlock tailored savings insights',
      detail: 'Once your family logs expenses across 1–2 months, this section automatically flags month-on-month spikes, top spending categories, and practical monthly caps.'
    });
    return insights;
  }

  if (months.length >= 2) {
    const prev = months[months.length - 2];
    const curr = months[months.length - 1];
    if (prev.variableTotal > 0) {
      const diff = curr.variableTotal - prev.variableTotal;
      const pct = (diff / prev.variableTotal) * 100;
      if (pct >= 15) {
        insights.push({
          level: 'warn',
          title: `Variable spending jumped ${pct.toFixed(0)}% in ${curr.month}`,
          detail: `Family-added expenses rose from ${formatINR(prev.variableTotal)} in ${prev.month} to ${formatINR(curr.variableTotal)} in ${curr.month} (+${formatINR(diff)}). Review the top categories below to see what drove this increase.`
        });
      } else if (pct <= -10) {
        insights.push({
          level: 'good',
          title: `Great control: variable spending dropped ${Math.abs(pct).toFixed(0)}% in ${curr.month}`,
          detail: `You saved ${formatINR(Math.abs(diff))} compared to ${prev.month}. Keep this momentum going.`
        });
      }
    }
  }

  const variableCategories = categoryRows.filter((c) => !c.isFixed);
  const totalVar = variableCategories.reduce((s, c) => s + c.total, 0);
  if (variableCategories.length > 0 && totalVar > 0) {
    const top = variableCategories[0];
    const monthlyAvg = top.total / Math.max(1, months.length);
    const save15 = monthlyAvg * 0.15;
    insights.push({
      level: 'tip',
      title: `Top variable spend: ${top.name} (${Math.round((top.total / totalVar) * 100)}% of added expenses)`,
      detail: `Averaging ${formatINR(monthlyAvg)}/month across ${top.count} entry(ies). Trimming ${top.name} by 15% frees up ~${formatINR(save15)}/month (${formatINR(save15 * 12)}/year).`
    });
  }

  const discretionaryTotal = variableCategories
    .filter((c) => DISCRETIONARY_TYPES.has(c.name))
    .reduce((s, c) => s + c.total, 0);
  if (discretionaryTotal > 0 && totalVar > 0) {
    const share = Math.round((discretionaryTotal / totalVar) * 100);
    const monthlyAvg = discretionaryTotal / Math.max(1, months.length);
    if (share >= 20) {
      insights.push({
        level: 'warn',
        title: `Discretionary lifestyle spend is ${share}% of family additions`,
        detail: `Eating out, Shopping, Travel, and Gifts average ${formatINR(monthlyAvg)}/month. Setting a firm monthly cap of ${formatINR(monthlyAvg * 0.8)} saves ~${formatINR(monthlyAvg * 0.2 * 12)}/year.`
      });
    }
  }

  const cashRow = bankRows.find((b) => b.bank === 'Cash');
  const totalAllBanks = bankRows.reduce((s, b) => s + b.total, 0);
  if (cashRow && totalAllBanks > 0) {
    const cashShare = Math.round((cashRow.total / totalAllBanks) * 100);
    if (cashShare >= 20) {
      insights.push({
        level: 'tip',
        title: `Cash accounts for ${cashShare}% of total outflow (${formatINR(cashRow.total)})`,
        detail: 'High cash usage often hides small impulse purchases. Shifting routine spends to UPI/bank accounts or keeping a weekly cash envelope limit helps prevent untracked leakage.'
      });
    }
  }

  const unconfiguredFixed = fixedItems.filter((f) => Number(f.amount) === 0);
  if (unconfiguredFixed.length > 0) {
    insights.push({
      level: 'info',
      title: `${unconfiguredFixed.length} fixed monthly bill(s) are set to ₹0`,
      detail: `Update ${unconfiguredFixed.map((u) => u.expense_type).join(', ')} in the Fixed Bills panel below so your month-on-month totals reflect true committed outflows.`
    });
  } else if (fixedTotal > 0) {
    const sip = fixedItems.find((f) => f.expense_type.toLowerCase().includes('sip'));
    const sipAmt = sip ? Number(sip.amount) : 0;
    const committedConsumption = fixedTotal - sipAmt;
    insights.push({
      level: 'info',
      title: `Fixed monthly commitment: ${formatINR(fixedTotal)}/month`,
      detail: sipAmt > 0
        ? `Includes ${formatINR(sipAmt)} in wealth-building SIP; true fixed living costs are ${formatINR(committedConsumption)}/month.`
        : 'Review utility, fuel, and recurring bills quarterly to catch silent price creep.'
    });
  }

  // Credit/Debit insights
  const creditTotal = bankRows.reduce((s, b) => s + (b.credit || 0), 0);
  const debitTotal = bankRows.reduce((s, b) => s + (b.debit || 0), 0);
  if (creditTotal > 0 && debitTotal > 0) {
    const savingsRate = ((creditTotal - debitTotal) / creditTotal) * 100;
    if (savingsRate < 20) {
      insights.push({
        level: 'warn',
        title: `Low savings rate: ${savingsRate.toFixed(1)}%`,
        detail: `Total credits: ${formatINR(creditTotal)}, Total debits: ${formatINR(debitTotal)}. Aim for 20%+ savings rate by reducing discretionary spends.`
      });
    } else if (savingsRate >= 30) {
      insights.push({
        level: 'good',
        title: `Healthy savings rate: ${savingsRate.toFixed(1)}%`,
        detail: `You're saving ${formatINR(creditTotal - debitTotal)} of ${formatINR(creditTotal)} total income. Great job!`
      });
    }
  }

  return insights;
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();

    const admin = verifyAdminSession(req);
    if (!admin) {
      return sendJson(res, 401, { error: 'Admin authentication required.' });
    }

    const sql = getSql();

    if (req.method === 'POST') {
      const body = await readJson(req);
      const id = Number(body.id);
      const amount = Number(body.amount);
      const bank = String(body.bank || '').trim();
      const type = TRANSACTION_TYPES.includes(body.type) ? body.type : 'debit';

      if (!Number.isInteger(id) || id <= 0) {
        return sendJson(res, 400, { error: 'Invalid recurring bill ID.' });
      }
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000000) {
        return sendJson(res, 400, { error: 'Enter a valid non-negative amount.' });
      }
      if (!BANKS.includes(bank)) {
        return sendJson(res, 400, { error: 'Invalid bank or Cash selection.' });
      }
      if (!TRANSACTION_TYPES.includes(type)) {
        return sendJson(res, 400, { error: 'Invalid transaction type.' });
      }

      const updated = await sql`
        UPDATE recurring
        SET amount = ${Math.round(amount * 100) / 100}, bank = ${bank}, type = ${type}
        WHERE id = ${id}
        RETURNING id, expense_type, amount::float8 AS amount, type, bank, sort_order
      `;
      if (updated.length === 0) {
        return sendJson(res, 404, { error: 'Fixed bill not found.' });
      }
      return sendJson(res, 200, { recurring: updated[0] });
    }

    if (req.method === 'GET') {
      const selectedMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query?.month || '')
        ? req.query.month
        : 'all';

      const [recurring, monthlyRaw, expenses] = await Promise.all([
        sql`
          SELECT id, expense_type, amount::float8 AS amount, type, bank, sort_order
          FROM recurring
          ORDER BY sort_order ASC, id ASC
        `,
        sql`
          SELECT
            TO_CHAR(spent_on, 'YYYY-MM') AS month,
            COALESCE(SUM(amount) FILTER (WHERE transfer_id IS NULL), 0)::float8 AS variable_total,
            COUNT(*) FILTER (WHERE transfer_id IS NULL)::int AS entry_count
          FROM expenses
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        selectedMonth === 'all'
          ? sql`
              SELECT
                id,
                TO_CHAR(spent_on, 'YYYY-MM') AS month,
                TO_CHAR(spent_on, 'YYYY-MM-DD') AS expense_date,
                expense_type,
                amount::float8 AS amount,
                type,
                bank,
                added_by,
                note,
                transfer_id
              FROM expenses
              ORDER BY spent_on DESC, id DESC
            `
          : sql`
              SELECT
                id,
                TO_CHAR(spent_on, 'YYYY-MM') AS month,
                TO_CHAR(spent_on, 'YYYY-MM-DD') AS expense_date,
                expense_type,
                amount::float8 AS amount,
                type,
                bank,
                added_by,
                note,
                transfer_id
              FROM expenses
              WHERE TO_CHAR(spent_on, 'YYYY-MM') = ${selectedMonth}
              ORDER BY spent_on DESC, id DESC
            `
      ]);

      const fixedTotal = recurring.filter(r => r.type === 'debit').reduce((s, r) => s + Number(r.amount), 0);
      const fixedCredits = recurring.filter(r => r.type === 'credit').reduce((s, r) => s + Number(r.amount), 0);

      const months = monthlyRaw.map((m, idx) => {
        const variableTotal = Number(m.variable_total);
        const total = fixedTotal + variableTotal;
        const prevTotal = idx > 0 ? fixedTotal + Number(monthlyRaw[idx - 1].variable_total) : null;
        const momDiff = prevTotal !== null ? total - prevTotal : null;
        const momPct = prevTotal && prevTotal > 0 ? ((total - prevTotal) / prevTotal) * 100 : null;
        return {
          month: m.month,
          fixedTotal,
          variableTotal,
          total,
          entryCount: Number(m.entry_count),
          momDiff,
          momPct
        };
      });

      // Build category breakdown
      const catMap = new Map();
      for (const e of expenses) {
        if (e.transfer_id) continue;
        const prev = catMap.get(e.expense_type) || {
          name: e.expense_type,
          total: 0,
          debit: 0,
          credit: 0,
          count: 0,
          debitCount: 0,
          creditCount: 0,
          isFixed: false,
          type: e.type
        };
        prev.total += Number(e.amount);
        prev[e.type] += Number(e.amount);
        prev.count += 1;
        prev[`${e.type}Count`] += 1;
        prev.type = e.type;
        catMap.set(e.expense_type, prev);
      }
      const monthCountForFixed = selectedMonth === 'all' ? Math.max(1, months.length) : 1;
      for (const r of recurring) {
        const amt = Number(r.amount) * monthCountForFixed;
        if (amt <= 0) continue;
        const key = `${r.expense_type} (Fixed)`;
        const prev = catMap.get(key) || {
          name: key,
          total: 0,
          debit: 0,
          credit: 0,
          count: 0,
          debitCount: 0,
          creditCount: 0,
          isFixed: true,
          type: r.type
        };
        prev.total += amt;
        prev[r.type] += amt;
        prev.count += monthCountForFixed;
        prev[`${r.type}Count`] += monthCountForFixed;
        prev.type = r.type;
        catMap.set(key, prev);
      }
      const categoryRows = Array.from(catMap.values()).sort((a, b) => b.total - a.total);

      // Build bank breakdown with credit/debit
      const bankMap = new Map(BANKS.map((b) => [b, { bank: b, total: 0, variable: 0, fixed: 0, credit: 0, debit: 0 }]));
      for (const e of expenses) {
        const row = bankMap.get(e.bank) || { bank: e.bank, total: 0, variable: 0, fixed: 0, credit: 0, debit: 0 };
        row.variable += Number(e.amount);
        row.total += Number(e.amount);
        if (e.type === 'credit') {
          row.credit += Number(e.amount);
        } else {
          row.debit += Number(e.amount);
        }
        bankMap.set(e.bank, row);
      }
      for (const r of recurring) {
        const amt = Number(r.amount) * monthCountForFixed;
        const row = bankMap.get(r.bank) || { bank: r.bank, total: 0, variable: 0, fixed: 0, credit: 0, debit: 0 };
        row.fixed += amt;
        row.total += amt;
        if (r.type === 'credit') {
          row.credit += amt;
        } else {
          row.debit += amt;
        }
        bankMap.set(r.bank, row);
      }
      const bankRows = Array.from(bankMap.values()).sort((a, b) => b.total - a.total);

      // Member breakdown
      const memberMap = new Map(MEMBERS.map((m) => [m, { name: m, total: 0, count: 0 }]));
      for (const e of expenses) {
        if (e.transfer_id) continue;
        const row = memberMap.get(e.added_by) || { name: e.added_by, total: 0, count: 0 };
        row.total += Number(e.amount);
        row.count += 1;
        memberMap.set(e.added_by, row);
      }
      const memberRows = Array.from(memberMap.values()).sort((a, b) => b.total - a.total);

      const latestMonth = months.length > 0 ? months[months.length - 1] : null;
      const insights = buildInsights({
        months,
        categoryRows,
        bankRows,
        fixedTotal,
        fixedItems: recurring,
        latestMonth
      });

      return sendJson(res, 200, {
        adminEmail: admin.email,
        selectedMonth,
        availableMonths: months.map((m) => m.month).reverse(),
        fixedTotal,
        fixedCredits,
        recurring,
        months,
        categoryRows,
        bankRows,
        memberRows,
        expenses,
        insights
      });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('dashboard error:', err);
    return sendJson(res, 500, { error: 'Server error' });
  }
};