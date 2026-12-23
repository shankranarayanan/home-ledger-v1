const { getSql, ensureSchema, BANKS, TRANSACTION_TYPES } = require('./_db');
const { verifyAdminSession, sendJson } = require('./_auth');

const MEMBERS = ['Kedharam', 'Usha', 'Raji', 'Shankra'];

function formatINR(n) {
  return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

function formatDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function generateCSV(data, selectedMonth) {
  const lines = [];

  // Header
  lines.push('Home Ledger - Monthly Report');
  lines.push(`Generated: ${new Date().toLocaleDateString('en-IN')}`);
  lines.push(`Period: ${selectedMonth === 'all' ? 'All Months' : formatMonthLabel(selectedMonth)}`);
  lines.push('');

  // Summary
  lines.push('SUMMARY');
  lines.push(`Total Fixed Expenses,${formatINR(data.fixedTotal)}`);
  lines.push(`Total Fixed Credits,${formatINR(data.fixedCredits)}`);
  if (data.latestMonth) {
    lines.push(`Latest Month Total,${formatINR(data.latestMonth.total)}`);
    lines.push(`Month-on-Month Change,${data.latestMonth.momDiff !== null ? formatINR(data.latestMonth.momDiff) + ' (' + data.latestMonth.momPct.toFixed(1) + '%)' : 'N/A'}`);
  }
  lines.push('');

  // Month-on-Month
  lines.push('MONTH-ON-MONTH');
  lines.push('Month,Fixed Expenses,Variable Expenses,Total,MoM Change %,Entries');
  for (const m of data.months) {
    const momStr = m.momDiff !== null ? `${m.momDiff >= 0 ? '+' : ''}${formatINR(m.momDiff)} (${m.momPct.toFixed(1)}%)` : '—';
    lines.push(`${formatMonthLabel(m.month)},${formatINR(m.fixedTotal)},${formatINR(m.variableTotal)},${formatINR(m.total)},${momStr},${m.entryCount}`);
  }
  lines.push('');

  // By Category
  lines.push('BY CATEGORY');
  lines.push('Category,Type,Total,Count');
  for (const c of data.categoryRows) {
    lines.push(`${c.name},${c.isFixed ? 'Fixed' : (c.type || 'Variable')},${formatINR(c.total)},${c.count}`);
  }
  lines.push('');

  // By Bank (with credit/debit)
  lines.push('BY BANK');
  lines.push('Bank,Total,Credit,Debit,Net');
  for (const b of data.bankRows) {
    const net = (b.credit || 0) - (b.debit || 0);
    lines.push(`${b.bank},${formatINR(b.total)},${formatINR(b.credit || 0)},${formatINR(b.debit || 0)},${formatINR(net)}`);
  }
  lines.push('');

  // By Member
  lines.push('BY FAMILY MEMBER');
  lines.push('Member,Total,Entries');
  for (const m of data.memberRows) {
    lines.push(`${m.name},${formatINR(m.total)},${m.count}`);
  }
  lines.push('');

  // Detailed Expenses (if specific month)
  if (selectedMonth !== 'all' && data.expenses && data.expenses.length > 0) {
    lines.push('DETAILED EXPENSES');
    lines.push('Date,Type,Category,Amount,Bank,Added By,Note');
    for (const e of data.expenses) {
      lines.push(`${formatDate(e.expense_date)},${e.type},${e.expense_type},${formatINR(e.amount)},${e.bank},${e.added_by},${e.note || ''}`);
    }
  }

  return lines.join('\n');
}

function generateHTMLReport(data, selectedMonth) {
  const monthLabel = selectedMonth === 'all' ? 'All Months' : formatMonthLabel(selectedMonth);
  const latestMonth = data.months.length > 0 ? data.months[data.months.length - 1] : null;

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Home Ledger Report - ${monthLabel}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      margin: 0; padding: 40px; background: #fafafa; color: #1a1a1a;
      line-height: 1.6;
    }
    .container { max-width: 900px; margin: 0 auto; background: white; padding: 40px; border-radius: 12px; box-shadow: 0 2px 10px rgba(0,0,0,0.08); }
    h1 { color: #0F5B4F; margin-bottom: 4px; }
    .meta { color: #666; margin-bottom: 32px; font-size: 14px; }
    .section { margin-bottom: 32px; }
    .section h2 { font-size: 18px; color: #0F5B4F; border-bottom: 2px solid #0F5B4F; padding-bottom: 8px; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 14px; }
    th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid #eee; }
    th { background: #f8f9fa; font-weight: 600; color: #333; }
    tr:hover td { background: #fafafa; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .credit { color: #0a7d2c; font-weight: 500; }
    .debit { color: #c62828; font-weight: 500; }
    .positive { color: #0a7d2c; }
    .negative { color: #c62828; }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
    .kpi-card { background: #f8f9fa; padding: 20px; border-radius: 8px; border-left: 4px solid #0F5B4F; }
    .kpi-label { font-size: 13px; color: #666; text-transform: uppercase; letter-spacing: 0.5px; }
    .kpi-value { font-size: 28px; font-weight: 600; color: #1a1a1a; margin-top: 4px; }
    .insights { background: #fefef8; border: 1px solid #f0e6c0; border-radius: 8px; padding: 16px; }
    .insight { padding: 12px 0; border-bottom: 1px solid #f0e6c0; }
    .insight:last-child { border-bottom: none; }
    .insight-title { font-weight: 600; margin-bottom: 4px; }
    .insight.warn .insight-title { color: #b45309; }
    .insight.good .insight-title { color: #0a7d2c; }
    .insight.info .insight-title { color: #1e40af; }
    .insight.tip .insight-title { color: #6b21a8; }
    @media print {
      body { padding: 0; background: white; }
      .container { box-shadow: none; padding: 0; }
      .no-print { display: none; }
    }
    .btn { display: inline-block; padding: 10px 20px; background: #0F5B4F; color: white; border: none; border-radius: 6px; cursor: pointer; font-size: 14px; margin-right: 8px; text-decoration: none; }
    .btn:hover { background: #0d4a41; }
    .btn-secondary { background: #666; }
    .btn-secondary:hover { background: #555; }
    .actions { margin-bottom: 24px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="actions no-print">
      <button class="btn" onclick="window.print()">🖨 Print / Save as PDF</button>
      <button class="btn btn-secondary" onclick="downloadCSV()">📊 Download CSV</button>
      <a class="btn btn-secondary" href="dashboard.html">← Back to Dashboard</a>
    </div>

    <h1>Home Ledger — Monthly Report</h1>
    <div class="meta">Period: ${monthLabel} • Generated on ${new Date().toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Fixed Monthly Expenses</div>
        <div class="kpi-value">${formatINR(data.fixedTotal)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Fixed Monthly Credits</div>
        <div class="kpi-value credit">${formatINR(data.fixedCredits)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Latest Month Total</div>
        <div class="kpi-value">${latestMonth ? formatINR(latestMonth.total) : '₹0'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Month-on-Month Change</div>
        <div class="kpi-value ${latestMonth && latestMonth.momDiff !== null && latestMonth.momDiff > 0 ? 'negative' : (latestMonth && latestMonth.momDiff !== null && latestMonth.momDiff < 0 ? 'positive' : '')}">
          ${latestMonth && latestMonth.momDiff !== null ? (latestMonth.momDiff >= 0 ? '+' : '') + formatINR(latestMonth.momDiff) + ' (' + latestMonth.momPct.toFixed(1) + '%)' : '—'}
        </div>
      </div>
    </div>

    <section class="section">
      <h2>💡 Savings Insights</h2>
      <div class="insights">
        ${data.insights.map(ins => `
          <div class="insight ${ins.level}">
            <div class="insight-title">${ins.title}</div>
            <div class="insight-detail">${ins.detail}</div>
          </div>
        `).join('')}
      </div>
    </section>

    <section class="section">
      <h2>📅 Month-on-Month Expenses</h2>
      <table>
        <thead>
          <tr><th>Month</th><th class="num">Fixed Expenses</th><th class="num">Variable Expenses</th><th class="num">Total</th><th class="num">MoM Change</th><th class="num">Entries</th></tr>
        </thead>
        <tbody>
          ${data.months.map(m => `
            <tr>
              <td>${formatMonthLabel(m.month)}</td>
              <td class="num">${formatINR(m.fixedTotal)}</td>
              <td class="num">${formatINR(m.variableTotal)}</td>
              <td class="num">${formatINR(m.total)}</td>
              <td class="num ${m.momDiff > 0 ? 'negative' : (m.momDiff < 0 ? 'positive' : '')}">
                ${m.momDiff !== null ? (m.momDiff >= 0 ? '+' : '') + formatINR(m.momDiff) + ' (' + m.momPct.toFixed(1) + '%)' : '—'}
              </td>
              <td class="num">${m.entryCount}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>

    <section class="section">
      <h2>📊 By Category</h2>
      <table>
        <thead>
          <tr><th>Category</th><th>Type</th><th class="num">Total</th><th class="num">Count</th></tr>
        </thead>
        <tbody>
          ${data.categoryRows.map(c => `
            <tr>
              <td>${c.name}</td>
              <td>${c.isFixed ? '<span style="color:#666">Fixed</span>' : (c.type === 'credit' ? '<span class="credit">Credit</span>' : '<span class="debit">Debit</span>')}</td>
              <td class="num">${formatINR(c.total)}</td>
              <td class="num">${c.count}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>

    <section class="section">
      <h2>🏦 By Bank & Cash (Credit/Debit)</h2>
      <table>
        <thead>
          <tr><th>Bank</th><th class="num">Total</th><th class="num">Credits</th><th class="num">Debits</th><th class="num">Net</th></tr>
        </thead>
        <tbody>
          ${data.bankRows.map(b => {
            const net = (b.credit || 0) - (b.debit || 0);
            return `
            <tr>
              <td>${b.bank}</td>
              <td class="num">${formatINR(b.total)}</td>
              <td class="num credit">${formatINR(b.credit || 0)}</td>
              <td class="num debit">${formatINR(b.debit || 0)}</td>
              <td class="num ${net >= 0 ? 'credit' : 'debit'}">${formatINR(net)}</td>
            </tr>
          `}).join('')}
        </tbody>
      </table>
    </section>

    <section class="section">
      <h2>👨‍👩‍👧‍👦 By Family Member</h2>
      <table>
        <thead>
          <tr><th>Member</th><th class="num">Total Added</th><th class="num">Entries</th></tr>
        </thead>
        <tbody>
          ${data.memberRows.map(m => `
            <tr>
              <td>${m.name}</td>
              <td class="num">${formatINR(m.total)}</td>
              <td class="num">${m.count}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>

    ${selectedMonth !== 'all' && data.expenses && data.expenses.length > 0 ? `
    <section class="section">
      <h2>📝 Detailed Expenses (${formatMonthLabel(selectedMonth)})</h2>
      <table>
        <thead>
          <tr><th>Date</th><th>Type</th><th>Category</th><th class="num">Amount</th><th>Bank</th><th>Added By</th><th>Note</th></tr>
        </thead>
        <tbody>
          ${data.expenses.map(e => `
            <tr>
              <td>${formatDate(e.expense_date)}</td>
              <td>${e.type === 'credit' ? '<span class="credit">Credit</span>' : '<span class="debit">Debit</span>'}</td>
              <td>${e.expense_type}</td>
              <td class="num ${e.type === 'credit' ? 'credit' : 'debit'}">${formatINR(e.amount)}</td>
              <td>${e.bank}</td>
              <td>${e.added_by}</td>
              <td>${e.note || '—'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>
    ` : ''}

    <footer style="margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee; color: #666; font-size: 13px; text-align: center;">
      Home Ledger — Private Family Expense Tracker
    </footer>
  </div>

  <script>
    function downloadCSV() {
      const csv = \`${generateCSV(data, selectedMonth).replace(/`/g, '\\`')}\`;
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'home-ledger-report-' + (selectedMonth === 'all' ? 'all-months' : selectedMonth) + '.csv';
      link.click();
    }

    // Embed data for CSV generation
    const data = ${JSON.stringify(data)};
    const selectedMonth = ${JSON.stringify(selectedMonth)};
    const formatINR = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
    const formatMonthLabel = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }); };
    const formatDate = (isoDate) => { const [y, m, d] = isoDate.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); };

    function generateCSV(data, selectedMonth) {
      const lines = [];
      lines.push('Home Ledger - Monthly Report');
      lines.push('Generated: ' + new Date().toLocaleDateString('en-IN'));
      lines.push('Period: ' + (selectedMonth === 'all' ? 'All Months' : formatMonthLabel(selectedMonth)));
      lines.push('');
      lines.push('SUMMARY');
      lines.push('Total Fixed Expenses,' + formatINR(data.fixedTotal));
      lines.push('Total Fixed Credits,' + formatINR(data.fixedCredits));
      if (data.latestMonth) {
        lines.push('Latest Month Total,' + formatINR(data.latestMonth.total));
        lines.push('Month-on-Month Change,' + (data.latestMonth.momDiff !== null ? (data.latestMonth.momDiff >= 0 ? '+' : '') + formatINR(data.latestMonth.momDiff) + ' (' + data.latestMonth.momPct.toFixed(1) + '%)' : 'N/A'));
      }
      lines.push('');
      lines.push('MONTH-ON-MONTH');
      lines.push('Month,Fixed Expenses,Variable Expenses,Total,MoM Change %,Entries');
      for (const m of data.months) {
        const momStr = m.momDiff !== null ? (m.momDiff >= 0 ? '+' : '') + formatINR(m.momDiff) + ' (' + m.momPct.toFixed(1) + '%)' : '—';
        lines.push(formatMonthLabel(m.month) + ',' + formatINR(m.fixedTotal) + ',' + formatINR(m.variableTotal) + ',' + formatINR(m.total) + ',' + momStr + ',' + m.entryCount);
      }
      lines.push('');
      lines.push('BY CATEGORY');
      lines.push('Category,Type,Total,Count');
      for (const c of data.categoryRows) {
        lines.push(c.name + ',' + (c.isFixed ? 'Fixed' : (c.type || 'Variable')) + ',' + formatINR(c.total) + ',' + c.count);
      }
      lines.push('');
      lines.push('BY BANK');
      lines.push('Bank,Total,Credit,Debit,Net');
      for (const b of data.bankRows) {
        const net = (b.credit || 0) - (b.debit || 0);
        lines.push(b.bank + ',' + formatINR(b.total) + ',' + formatINR(b.credit || 0) + ',' + formatINR(b.debit || 0) + ',' + formatINR(net));
      }
      lines.push('');
      lines.push('BY FAMILY MEMBER');
      lines.push('Member,Total,Entries');
      for (const m of data.memberRows) {
        lines.push(m.name + ',' + formatINR(m.total) + ',' + m.count);
      }
      if (selectedMonth !== 'all' && data.expenses && data.expenses.length > 0) {
        lines.push('');
        lines.push('DETAILED EXPENSES');
        lines.push('Date,Type,Category,Amount,Bank,Added By,Note');
        for (const e of data.expenses) {
          lines.push(formatDate(e.expense_date) + ',' + e.type + ',' + e.expense_type + ',' + formatINR(e.amount) + ',' + e.bank + ',' + e.added_by + ',' + (e.note || ''));
        }
      }
      return lines.join('\\n');
    }
  </script>
</body>
</html>
  `;
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();

    const admin = verifyAdminSession(req);
    if (!admin) {
      return sendJson(res, 401, { error: 'Admin authentication required.' });
    }

    const sql = getSql();
    const selectedMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query?.month || '')
      ? req.query.month
      : 'all';
    const format = req.query.format || 'html';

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

    const catMap = new Map();
    for (const e of expenses) {
      if (e.transfer_id) continue;
      const prev = catMap.get(e.expense_type) || { name: e.expense_type, total: 0, count: 0, isFixed: false, type: e.type };
      prev.total += Number(e.amount);
      prev.count += 1;
      prev.type = e.type;
      catMap.set(e.expense_type, prev);
    }
    const monthCountForFixed = selectedMonth === 'all' ? Math.max(1, months.length) : 1;
    for (const r of recurring) {
      const amt = Number(r.amount) * monthCountForFixed;
      if (amt <= 0) continue;
      const key = `${r.expense_type} (Fixed)`;
      catMap.set(key, { name: key, total: amt, count: monthCountForFixed, isFixed: true, type: r.type });
    }
    const categoryRows = Array.from(catMap.values()).sort((a, b) => b.total - a.total);

    const bankMap = new Map(BANKS.map((b) => [b, { bank: b, total: 0, variable: 0, fixed: 0, credit: 0, debit: 0 }]));
    for (const e of expenses) {
      const row = bankMap.get(e.bank) || { bank: e.bank, total: 0, variable: 0, fixed: 0, credit: 0, debit: 0 };
      row.variable += Number(e.amount);
      row.total += Number(e.amount);
      if (e.type === 'credit') row.credit += Number(e.amount);
      else row.debit += Number(e.amount);
      bankMap.set(e.bank, row);
    }
    for (const r of recurring) {
      const amt = Number(r.amount) * monthCountForFixed;
      const row = bankMap.get(r.bank) || { bank: r.bank, total: 0, variable: 0, fixed: 0, credit: 0, debit: 0 };
      row.fixed += amt;
      row.total += amt;
      if (r.type === 'credit') row.credit += amt;
      else row.debit += amt;
      bankMap.set(r.bank, row);
    }
    const bankRows = Array.from(bankMap.values()).sort((a, b) => b.total - a.total);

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

    // Build insights
    const insights = [];
    if (!latestMonth || (latestMonth.variableTotal === 0 && fixedTotal === 0)) {
      insights.push({
        level: 'info',
        title: 'Start logging expenses to unlock tailored savings insights',
        detail: 'Once your family logs expenses across 1–2 months, this section automatically flags month-on-month spikes, top spending categories, and practical monthly caps.'
      });
    } else {
      if (months.length >= 2) {
        const prev = months[months.length - 2];
        const curr = months[months.length - 1];
        if (prev.variableTotal > 0) {
          const diff = curr.variableTotal - prev.variableTotal;
          const pct = (diff / prev.variableTotal) * 100;
          if (pct >= 15) {
            insights.push({ level: 'warn', title: `Variable spending jumped ${pct.toFixed(0)}% in ${curr.month}`, detail: `Family-added expenses rose from ${formatINR(prev.variableTotal)} in ${prev.month} to ${formatINR(curr.variableTotal)} in ${curr.month} (+${formatINR(diff)}).` });
          } else if (pct <= -10) {
            insights.push({ level: 'good', title: `Great control: variable spending dropped ${Math.abs(pct).toFixed(0)}% in ${curr.month}`, detail: `You saved ${formatINR(Math.abs(diff))} compared to ${prev.month}.` });
          }
        }
      }
      // ... (other insights similar to dashboard.js)
      const creditTotal = bankRows.reduce((s, b) => s + (b.credit || 0), 0);
      const debitTotal = bankRows.reduce((s, b) => s + (b.debit || 0), 0);
      if (creditTotal > 0 && debitTotal > 0) {
        const savingsRate = ((creditTotal - debitTotal) / creditTotal) * 100;
        if (savingsRate < 20) {
          insights.push({ level: 'warn', title: `Low savings rate: ${savingsRate.toFixed(1)}%`, detail: `Total credits: ${formatINR(creditTotal)}, Total debits: ${formatINR(debitTotal)}. Aim for 20%+ savings rate.` });
        } else if (savingsRate >= 30) {
          insights.push({ level: 'good', title: `Healthy savings rate: ${savingsRate.toFixed(1)}%`, detail: `You're saving ${formatINR(creditTotal - debitTotal)} of ${formatINR(creditTotal)} total income.` });
        }
      }
    }

    const reportData = {
      fixedTotal,
      fixedCredits,
      recurring,
      months,
      categoryRows,
      bankRows,
      memberRows,
      insights,
      latestMonth,
      expenses: selectedMonth !== 'all' ? expenses : undefined
    };

    if (format === 'csv') {
      const csv = generateCSV(reportData, selectedMonth);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="home-ledger-report-${selectedMonth === 'all' ? 'all-months' : selectedMonth}.csv"`);
      return res.status(200).send(csv);
    }

    const html = generateHTMLReport(reportData, selectedMonth);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  } catch (err) {
    console.error('report error:', err);
    return sendJson(res, 500, { error: 'Server error' });
  }
};