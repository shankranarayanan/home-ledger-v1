(() => {
  'use strict';

  const BANKS = ['ICICI Bank', 'SBI Bank', 'SBI Bank (Shankra)', 'Indian Bank', 'Indian Overseas Bank', 'Cash'];
  const BANK_CLASS = new Map([
    ['ICICI Bank', 'c-icici'],
    ['SBI Bank', 'c-sbi'],
    ['SBI Bank (Shankra)', 'c-sbi-shankra'],
    ['Indian Bank', 'c-indian'],
    ['Indian Overseas Bank', 'c-iob'],
    ['Cash', 'c-cash']
  ]);

  const $ = (id) => document.getElementById(id);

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

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function showDash(isAdmin) {
    $('adminLoginView').hidden = isAdmin;
    $('dashView').hidden = !isAdmin;
  }

  function renderProgressList(containerEl, items, getLabel, getValue, getMeta, getClass) {
    containerEl.textContent = '';
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No expenses recorded yet for this period.';
      containerEl.appendChild(empty);
      return;
    }

    const maxVal = Math.max(1, ...items.map(getValue));
    const totalVal = items.reduce((s, x) => s + getValue(x), 0);

    for (const item of items) {
      const val = getValue(item);
      const pctOfMax = Math.round((val / maxVal) * 100);
      const share = totalVal > 0 ? Math.round((val / totalVal) * 100) : 0;

      const wrap = document.createElement('div');
      wrap.className = `bank ${getClass ? getClass(item) : ''}`;

      const row = document.createElement('div');
      row.className = 'row';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'name';
      const dot = document.createElement('i');
      dot.className = 'dot';
      nameSpan.appendChild(dot);
      nameSpan.appendChild(document.createTextNode(`${getLabel(item)}${getMeta ? getMeta(item) : ''}`));

      const amtSpan = document.createElement('span');
      amtSpan.className = 'num';
      amtSpan.textContent = `${formatINR(val)} (${share}%)`;

      row.appendChild(nameSpan);
      row.appendChild(amtSpan);

      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${pctOfMax}%`;
      bar.appendChild(fill);

      wrap.appendChild(row);
      wrap.appendChild(bar);
      containerEl.appendChild(wrap);
    }
  }

  function renderExpenseCards(expenses) {
    const container = $('expenseCards');
    container.textContent = '';

    const grouped = new Map();
    for (const bank of BANKS) grouped.set(bank, new Map());
    for (const expense of expenses) {
      if (!grouped.has(expense.bank)) grouped.set(expense.bank, new Map());
      const categories = grouped.get(expense.bank);
      if (!categories.has(expense.expense_type)) categories.set(expense.expense_type, []);
      categories.get(expense.expense_type).push(expense);
    }

    for (const [bank, categories] of grouped) {
      if (categories.size === 0) continue;

      const group = document.createElement('section');
      group.className = `expense-bank-group ${BANK_CLASS.get(bank) || ''}`;
      const heading = document.createElement('h3');
      heading.textContent = bank;
      group.appendChild(heading);

      const cards = document.createElement('div');
      cards.className = 'expense-type-cards';
      for (const [expenseType, entries] of [...categories].sort(([a], [b]) => a.localeCompare(b))) {
        const total = entries.reduce((sum, entry) => sum + Number(entry.amount), 0);
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'expense-type-card';
        card.setAttribute('aria-label', `${expenseType}, ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}, ${formatINR(total)}`);

        const title = document.createElement('strong');
        title.textContent = expenseType;
        const amount = document.createElement('span');
        amount.className = 'num';
        amount.textContent = formatINR(total);
        const count = document.createElement('span');
        count.className = 'muted';
        count.textContent = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;

        card.appendChild(title);
        card.appendChild(amount);
        card.appendChild(count);
        card.addEventListener('click', () => showExpenseDetails(bank, expenseType, entries));
        cards.appendChild(card);
      }

      group.appendChild(cards);
      container.appendChild(group);
    }

    if (container.childElementCount === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No expenses recorded for this period.';
      container.appendChild(empty);
    }
  }

  function renderCategoryCards(categories) {
    const container = $('catBreakdown');
    container.textContent = '';
    if (categories.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No expenses recorded yet for this period.';
      container.appendChild(empty);
      return;
    }

    for (const category of categories) {
      const card = document.createElement('article');
      card.className = 'category-card';

      const title = document.createElement('h3');
      title.textContent = category.name;
      card.appendChild(title);

      for (const [type, label] of [['debit', 'Debit · expense'], ['credit', 'Credit · income']]) {
        const row = document.createElement('div');
        row.className = `category-total ${type}`;
        const typeLabel = document.createElement('span');
        typeLabel.textContent = label;
        const amount = document.createElement('strong');
        amount.className = 'num';
        amount.textContent = formatINR(category[type] || 0);
        row.appendChild(typeLabel);
        row.appendChild(amount);
        card.appendChild(row);
      }

      container.appendChild(card);
    }
  }

  function renderBankCards(bankRows, data) {
    const container = $('dashBanks');
    container.textContent = '';
    if (bankRows.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No account activity recorded yet.';
      container.appendChild(empty);
      return;
    }

    const maxAmount = Math.max(1, ...bankRows.map((row) => Math.max(row.credit || 0, row.debit || 0)));
    for (const bank of bankRows) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `account-card ${BANK_CLASS.get(bank.bank) || ''}`;
      card.setAttribute('aria-label', `${bank.bank}: ${formatINR(bank.credit || 0)} credits and ${formatINR(bank.debit || 0)} debits. Open transaction history.`);

      const heading = document.createElement('span');
      heading.className = 'account-name';
      heading.textContent = bank.bank;
      card.appendChild(heading);

      const netRow = document.createElement('span');
      netRow.className = 'account-net';
      const netLabel = document.createElement('span');
      netLabel.textContent = 'Net (credits − debits)';
      const net = Number(bank.credit || 0) - Number(bank.debit || 0);
      const netAmount = document.createElement('strong');
      netAmount.className = `num ${net >= 0 ? 'positive' : 'negative'}`;
      netAmount.textContent = `${net >= 0 ? '+' : '−'}${formatINR(Math.abs(net))}`;
      netRow.appendChild(netLabel);
      netRow.appendChild(netAmount);
      card.appendChild(netRow);

      const track = document.createElement('span');
      track.className = 'account-track';
      for (const [type, amount] of [['credit', bank.credit || 0], ['debit', bank.debit || 0]]) {
        const fill = document.createElement('i');
        fill.className = type;
        fill.style.width = `${Math.round((amount / maxAmount) * 100)}%`;
        track.appendChild(fill);
      }
      card.appendChild(track);

      const totals = document.createElement('span');
      totals.className = 'account-totals';
      const credit = document.createElement('span');
      credit.className = 'credit';
      credit.textContent = `${bank.bank === 'Cash' ? 'Cash credits' : 'Credits'}  +${formatINR(bank.credit || 0)}`;
      const debit = document.createElement('span');
      debit.className = 'debit';
      debit.textContent = `${bank.bank === 'Cash' ? 'Cash expenses' : 'Debits'}  −${formatINR(bank.debit || 0)}`;
      totals.appendChild(credit);
      totals.appendChild(debit);
      card.appendChild(totals);
      card.addEventListener('click', () => showBankHistory(bank.bank, data));
      container.appendChild(card);
    }
  }

  function showBankHistory(bankName, data) {
    const entries = (data.expenses || [])
      .filter((entry) => entry.bank === bankName)
      .map((entry) => ({
        date: entry.expense_date,
        sortDate: entry.expense_date,
        description: entry.expense_type,
        debit: entry.type === 'debit' ? Number(entry.amount) : 0,
        credit: entry.type === 'credit' ? Number(entry.amount) : 0,
        addedBy: entry.added_by,
        note: entry.note || ''
      }));

    const months = data.selectedMonth === 'all'
      ? [...(data.availableMonths || [])].reverse()
      : [data.selectedMonth];
    for (const recurring of data.recurring || []) {
      if (recurring.bank !== bankName || Number(recurring.amount) <= 0) continue;
      const periods = months.length > 0 ? months : [null];
      for (const month of periods) {
        entries.push({
          date: month ? `${formatMonthLabel(month)} · monthly` : 'Monthly',
          sortDate: month ? `${month}-01` : '',
          description: recurring.expense_type,
          debit: recurring.type === 'debit' ? Number(recurring.amount) : 0,
          credit: recurring.type === 'credit' ? Number(recurring.amount) : 0,
          addedBy: 'Fixed bill',
          note: ''
        });
      }
    }

    entries.sort((a, b) => b.sortDate.localeCompare(a.sortDate));
    $('bankHistoryTitle').textContent = `${bankName} · transaction history`;
    const body = $('bankHistoryBody');
    body.textContent = '';
    for (const entry of entries) {
      const row = document.createElement('tr');
      const values = [
        entry.date.includes('-') && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? formatDate(entry.date) : entry.date,
        entry.description,
        entry.debit ? formatINR(entry.debit) : '—',
        entry.credit ? formatINR(entry.credit) : '—',
        entry.addedBy,
        entry.note || '—'
      ];
      for (const value of values) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.appendChild(cell);
      }
      body.appendChild(row);
    }
    if (entries.length === 0) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.className = 'muted';
      cell.textContent = 'No transactions recorded for this account in the selected period.';
      row.appendChild(cell);
      body.appendChild(row);
    }
    $('bankHistoryDialog').showModal();
  }

  function showExpenseDetails(bank, expenseType, entries) {
    $('expenseDialogTitle').textContent = `${bank} · ${expenseType}`;
    const body = $('expenseDialogBody');
    body.textContent = '';
    for (const entry of entries) {
      const row = document.createElement('tr');
      const values = [
        formatDate(entry.expense_date),
        entry.expense_type,
        formatINR(entry.amount),
        `${entry.bank} · ${entry.type === 'credit' ? 'Credit' : 'Debit'}`,
        entry.added_by
      ];
      for (const value of values) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.appendChild(cell);
      }
      body.appendChild(row);
    }
    $('expenseDialog').showModal();
  }

  function renderDashboard(data) {
    $('adminBadge').textContent = data.adminEmail || 'shankranarayanan@gmail.com';

    const filter = $('periodFilter');
    const prevSel = data.selectedMonth || 'all';
    filter.textContent = '';
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'All months combined';
    filter.appendChild(allOpt);
    for (const ym of data.availableMonths || []) {
      const opt = document.createElement('option');
      opt.value = ym;
      opt.textContent = formatMonthLabel(ym);
      filter.appendChild(opt);
    }
    filter.value = prevSel;

    const months = data.months || [];
    if (months.length > 0) {
      const latest = months[months.length - 1];
      $('kpiLatest').textContent = `${formatINR(latest.total)} (${formatMonthLabel(latest.month)})`;
      if (latest.momPct !== null) {
        const sign = latest.momDiff >= 0 ? '+' : '';
        $('kpiMom').textContent = `${sign}${latest.momPct.toFixed(1)}% (${sign}${formatINR(latest.momDiff)}) vs prior month`;
      } else {
        $('kpiMom').textContent = 'First active month';
      }
      const avgVar = months.reduce((s, m) => s + m.variableTotal, 0) / months.length;
      $('kpiAvgVar').textContent = formatINR(avgVar);
    } else {
      $('kpiLatest').textContent = formatINR(data.fixedTotal);
      $('kpiMom').textContent = 'No family expenses logged yet';
      $('kpiAvgVar').textContent = '₹0';
    }

    // Net position
    const latestMonth = months.length > 0 ? months[months.length - 1] : null;
    const totalFixedCredits = data.fixedCredits || 0;
    const totalFixedDebits = data.fixedTotal || 0;
    const netFixed = totalFixedCredits - totalFixedDebits;
    $('kpiNetFixed').textContent = `${netFixed >= 0 ? '+' : ''}${formatINR(netFixed)}`;
    $('kpiNetFixed').className = netFixed >= 0 ? 'positive' : 'negative';

    const topVar = (data.categoryRows || []).find((c) => !c.isFixed);
    $('kpiTopCat').textContent = topVar ? `${topVar.name} (${formatINR(topVar.total)})` : '—';

    const insightsEl = $('insightsList');
    insightsEl.textContent = '';
    for (const ins of data.insights || []) {
      const card = document.createElement('div');
      card.className = `insight ${ins.level || 'info'}`;
      const h = document.createElement('h3');
      h.textContent = ins.title;
      const p = document.createElement('p');
      p.textContent = ins.detail;
      card.appendChild(h);
      card.appendChild(p);
      insightsEl.appendChild(card);
    }

    const momBars = $('momBars');
    const momBody = $('momTableBody');
    momBars.textContent = '';
    momBody.textContent = '';

    if (months.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No variable expenses recorded yet. Fixed monthly total is ' + formatINR(data.fixedTotal) + '.';
      momBars.appendChild(p);
    } else {
      const maxMonthTotal = Math.max(1, ...months.map((m) => m.total));
      for (const m of months) {
        const row = document.createElement('div');
        row.className = 'mom-bar-row';

        const lbl = document.createElement('span');
        lbl.textContent = formatMonthLabel(m.month);

        const track = document.createElement('div');
        track.className = 'mom-track';
        const fixedBar = document.createElement('div');
        fixedBar.className = 'mom-seg-fixed';
        fixedBar.style.width = `${Math.round((m.fixedTotal / maxMonthTotal) * 100)}%`;
        const varBar = document.createElement('div');
        varBar.className = 'mom-seg-var';
        varBar.style.width = `${Math.round((m.variableTotal / maxMonthTotal) * 100)}%`;
        track.appendChild(fixedBar);
        track.appendChild(varBar);

        const amt = document.createElement('span');
        amt.className = 'num';
        amt.textContent = formatINR(m.total);

        row.appendChild(lbl);
        row.appendChild(track);
        row.appendChild(amt);
        momBars.appendChild(row);
      }

      for (const m of [...months].reverse()) {
        const tr = document.createElement('tr');
        const tdMonth = document.createElement('td');
        tdMonth.textContent = formatMonthLabel(m.month);

        const tdFixed = document.createElement('td');
        tdFixed.className = 'num';
        tdFixed.textContent = formatINR(m.fixedTotal);

        const tdVar = document.createElement('td');
        tdVar.className = 'num';
        tdVar.textContent = `${formatINR(m.variableTotal)} (${m.entryCount})`;

        const tdTot = document.createElement('td');
        tdTot.className = 'num';
        tdTot.textContent = formatINR(m.total);

        const tdMom = document.createElement('td');
        tdMom.className = 'num';
        if (m.momDiff === null) {
          tdMom.textContent = '—';
        } else {
          const sign = m.momDiff >= 0 ? '+' : '';
          tdMom.textContent = `${sign}${formatINR(m.momDiff)} (${sign}${m.momPct.toFixed(1)}%)`;
          tdMom.classList.add(m.momDiff > 0 ? 'delta-up' : 'delta-down');
        }

        tr.appendChild(tdMonth);
        tr.appendChild(tdFixed);
        tr.appendChild(tdVar);
        tr.appendChild(tdTot);
        tr.appendChild(tdMom);
        momBody.appendChild(tr);
      }
    }

    $('catScopeLabel').textContent = prevSel === 'all' ? 'All months' : formatMonthLabel(prevSel);
    renderCategoryCards(data.categoryRows || []);

    renderExpenseCards(data.expenses || []);

    // Bank breakdown with credit/debit
    renderBankCards(data.bankRows || [], data);

    renderProgressList(
      $('memberBreakdown'),
      data.memberRows || [],
      (m) => m.name,
      (m) => m.total,
      (m) => ` · ${m.count} entries`,
      null
    );

    const recEl = $('recurringEditor');
    recEl.textContent = '';
    for (const r of data.recurring || []) {
      const row = document.createElement('div');
      row.className = 'rec-row';

      const name = document.createElement('strong');
      name.textContent = r.expense_type;

      const typeBadge = document.createElement('span');
      typeBadge.className = 'type-badge ' + (r.type === 'credit' ? 'credit' : 'debit');
      typeBadge.textContent = r.type === 'credit' ? 'Credit' : 'Debit';
      typeBadge.style.marginLeft = '8px';
      typeBadge.style.fontSize = '12px';
      typeBadge.style.fontWeight = 'normal';

      const amtInput = document.createElement('input');
      amtInput.type = 'number';
      amtInput.min = '0';
      amtInput.step = '1';
      amtInput.className = 'amt';
      amtInput.value = Number(r.amount);
      amtInput.setAttribute('aria-label', `${r.expense_type} amount`);

      const bankSelect = document.createElement('select');
      bankSelect.setAttribute('aria-label', `${r.expense_type} bank`);
      for (const b of BANKS) {
        const opt = document.createElement('option');
        opt.value = b;
        opt.textContent = b;
        bankSelect.appendChild(opt);
      }
      bankSelect.value = r.bank;

      const typeSelect = document.createElement('select');
      typeSelect.setAttribute('aria-label', `${r.expense_type} type`);
      const debitOpt = document.createElement('option');
      debitOpt.value = 'debit';
      debitOpt.textContent = 'Debit';
      const creditOpt = document.createElement('option');
      creditOpt.value = 'credit';
      creditOpt.textContent = 'Credit';
      typeSelect.appendChild(debitOpt);
      typeSelect.appendChild(creditOpt);
      typeSelect.value = r.type || 'debit';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'secondary';
      saveBtn.textContent = 'Save';
      saveBtn.addEventListener('click', async () => {
        const recStatus = $('recStatus');
        recStatus.className = 'status';
        recStatus.textContent = '';
        saveBtn.disabled = true;
        try {
          await api('/api/dashboard', {
            method: 'POST',
            body: JSON.stringify({
              id: r.id,
              amount: Number(amtInput.value),
              bank: bankSelect.value,
              type: typeSelect.value
            })
          });
          recStatus.textContent = `Updated ${r.expense_type}.`;
          await loadDashboard();
        } catch (err) {
          recStatus.className = 'status err';
          recStatus.textContent = err.message;
        } finally {
          saveBtn.disabled = false;
        }
      });

      row.appendChild(name);
      row.appendChild(typeBadge);
      row.appendChild(amtInput);
      row.appendChild(bankSelect);
      row.appendChild(typeSelect);
      row.appendChild(saveBtn);
      recEl.appendChild(row);
    }
  }

  async function loadDashboard() {
    const month = $('periodFilter').value || 'all';
    try {
      const data = await api(`/api/dashboard?month=${encodeURIComponent(month)}`);
      $('dashErr').hidden = true;
      renderDashboard(data);
    } catch (err) {
      if (err.status === 401) {
        showDash(false);
        return;
      }
      $('dashErr').hidden = false;
      $('dashErr').textContent = err.message;
    }
  }

  function initEvents() {
    $('periodFilter').addEventListener('change', loadDashboard);
    $('closeExpenseDialog').addEventListener('click', () => $('expenseDialog').close());
    $('closeBankHistory').addEventListener('click', () => $('bankHistoryDialog').close());

    $('adminLogout').addEventListener('click', async () => {
      await api('/api/auth?scope=admin', { method: 'DELETE' }).catch(() => {});
      showDash(false);
    });

    $('adminLoginForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = $('adminLoginStatus');
      status.className = 'status';
      status.textContent = '';
      $('adminLoginBtn').disabled = true;

      try {
        await api('/api/auth', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'admin',
            email: $('adminEmail').value,
            password: $('adminPassword').value
          })
        });
        $('adminPassword').value = '';
        showDash(true);
        await loadDashboard();
      } catch (err) {
        status.className = 'status err';
        status.textContent = err.message;
      } finally {
        $('adminLoginBtn').disabled = false;
      }
    });

    // Report generation
    $('genReportBtn').addEventListener('click', () => {
      const month = $('periodFilter').value || 'all';
      window.open(`/api/report?month=${encodeURIComponent(month)}`, '_blank');
    });

    $('genReportCsvBtn').addEventListener('click', () => {
      const month = $('periodFilter').value || 'all';
      window.open(`/api/report?month=${encodeURIComponent(month)}&format=csv`, '_blank');
    });
  }

  async function boot() {
    initEvents();
    try {
      const session = await api('/api/auth');
      if (session.adminAuthenticated) {
        showDash(true);
        await loadDashboard();
      } else {
        showDash(false);
      }
    } catch {
      showDash(false);
    }
  }

  boot();
})();