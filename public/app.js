(() => {
  'use strict';

  const BANKS = [
    { name: 'ICICI Bank', cls: 'c-icici' },
    { name: 'SBI Bank', cls: 'c-sbi' },
    { name: 'SBI Bank (Shankra)', cls: 'c-sbi-shankra' },
    { name: 'Indian Bank', cls: 'c-indian' },
    { name: 'Indian Overseas Bank', cls: 'c-iob' },
    { name: 'Cash', cls: 'c-cash' }
  ];
  const BANK_CLASS = new Map(BANKS.map((b) => [b.name, b.cls]));

  const $ = (id) => document.getElementById(id);

  function localTodayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function currentMonthStr() {
    return localTodayISO().slice(0, 7);
  }

  function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const dt = new Date(y, m - 1 + delta, 1);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  }

  function formatMonthLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  }

  function formatShortDate(isoDate) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  function formatINR(n) {
    return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
  }

  let activeMonth = currentMonthStr();
  let pollTimer = null;
  let pendingDeleteId = null;
  let pendingDeleteTimer = null;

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

  function showView(isLoggedIn) {
    $('loginView').hidden = isLoggedIn;
    $('appView').hidden = !isLoggedIn;
    if (isLoggedIn) startPolling();
    else stopPolling();
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && !$('appView').hidden) {
        loadMonth(true);
      }
    }, 20000);
  }

  function renderLedger(data) {
    const fixed = data.recurring || [];
    const extras = data.expenses || [];

    const fixedDebits = fixed.filter(r => r.type === 'debit').reduce((s, r) => s + Number(r.amount), 0);
    const fixedCredits = fixed.filter(r => r.type === 'credit').reduce((s, r) => s + Number(r.amount), 0);
    const extraDebits = extras.filter(e => e.type === 'debit').reduce((s, e) => s + Number(e.amount), 0);
    const extraCredits = extras.filter(e => e.type === 'credit').reduce((s, e) => s + Number(e.amount), 0);

    const totalDebits = fixedDebits + extraDebits;
    const totalCredits = fixedCredits + extraCredits;
    const net = totalCredits - totalDebits;

    $('monthLabel').textContent = formatMonthLabel(activeMonth);
    $('kMonth').textContent = formatMonthLabel(activeMonth);
    $('tTotal').textContent = formatINR(net);
    $('tTotal').className = 'big ' + (net >= 0 ? 'positive' : 'negative');
    $('tFixed').textContent = formatINR(fixedDebits);
    $('tFixedCredits').textContent = formatINR(fixedCredits);
    $('tExtra').textContent = formatINR(extraDebits);
    $('tExtraCredits').textContent = formatINR(extraCredits);
    $('next').disabled = activeMonth >= currentMonthStr();

    const totalsByBank = new Map(BANKS.map((b) => [b.name, { debit: 0, credit: 0, net: 0 }]));
    for (const r of fixed) {
      const cur = totalsByBank.get(r.bank) || { debit: 0, credit: 0, net: 0 };
      if (r.type === 'credit') cur.credit += Number(r.amount);
      else cur.debit += Number(r.amount);
      cur.net = cur.credit - cur.debit;
      totalsByBank.set(r.bank, cur);
    }
    for (const e of extras) {
      const cur = totalsByBank.get(e.bank) || { debit: 0, credit: 0, net: 0 };
      if (e.type === 'credit') cur.credit += Number(e.amount);
      else cur.debit += Number(e.amount);
      cur.net = cur.credit - cur.debit;
      totalsByBank.set(e.bank, cur);
    }

    const maxBank = Math.max(1, ...Array.from(totalsByBank.values()).map(v => Math.max(v.debit, v.credit)));
    const banksEl = $('banks');
    banksEl.textContent = '';

    for (const b of BANKS) {
      const cur = totalsByBank.get(b.name) || { debit: 0, credit: 0, net: 0 };
      const wrap = document.createElement('div');
      wrap.className = `bank ${b.cls}`;

      const row = document.createElement('div');
      row.className = 'row';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'name';
      const dot = document.createElement('i');
      dot.className = 'dot';
      nameSpan.appendChild(dot);
      nameSpan.appendChild(document.createTextNode(b.name));

      const amtSpan = document.createElement('span');
      amtSpan.className = 'num';
      amtSpan.textContent = formatINR(cur.net);
      amtSpan.classList.add(cur.net >= 0 ? 'positive' : 'negative');

      row.appendChild(nameSpan);
      row.appendChild(amtSpan);

      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.round((Math.max(cur.debit, cur.credit) / maxBank) * 100)}%`;
      bar.appendChild(fill);

      // Credit/Debit breakdown
      const breakdown = document.createElement('div');
      breakdown.className = 'bank-breakdown';
      breakdown.innerHTML = `
        <span class="credit">+${formatINR(cur.credit)}</span>
        <span class="debit">-${formatINR(cur.debit)}</span>
      `;

      wrap.appendChild(row);
      wrap.appendChild(bar);
      wrap.appendChild(breakdown);
      banksEl.appendChild(wrap);
    }

    $('extraCount').textContent = `${extras.length} ${extras.length === 1 ? 'entry' : 'entries'}`;
    const extrasEl = $('extras');
    const emptyEl = $('extrasEmpty');
    extrasEl.textContent = '';

    if (extras.length === 0) {
      emptyEl.hidden = false;
      emptyEl.textContent = `No extra expenses added in ${formatMonthLabel(activeMonth)} yet.`;
    } else {
      emptyEl.hidden = true;
      for (const e of extras) {
        const li = document.createElement('li');
        li.className = 'item ' + (e.type === 'credit' ? 'credit-item' : 'debit-item');

        const title = document.createElement('div');
        title.className = 't';
        title.textContent = e.expense_type;

        const meta = document.createElement('div');
        meta.className = 'm';

        const dateSpan = document.createElement('span');
        dateSpan.textContent = formatShortDate(e.expense_date);
        meta.appendChild(dateSpan);

        const chip = document.createElement('span');
        chip.className = `chip ${BANK_CLASS.get(e.bank) || ''}`;
        const dot = document.createElement('i');
        dot.className = 'dot';
        chip.appendChild(dot);
        chip.appendChild(document.createTextNode(e.bank));
        meta.appendChild(chip);

        const whoSpan = document.createElement('span');
        whoSpan.textContent = `by ${e.added_by}`;
        meta.appendChild(whoSpan);

        if (e.note) {
          const noteSpan = document.createElement('span');
          noteSpan.className = 'note';
          noteSpan.textContent = e.note;
          meta.appendChild(noteSpan);
        }

        const amt = document.createElement('div');
        amt.className = 'a num ' + (e.type === 'credit' ? 'credit' : 'debit');
        amt.textContent = (e.type === 'credit' ? '+' : '-') + formatINR(e.amount);

        const actions = document.createElement('div');
        actions.className = 'x';
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = pendingDeleteId === e.id ? 'rm sure' : 'rm';
        rmBtn.textContent = pendingDeleteId === e.id ? 'Tap again to remove' : 'Remove';
        rmBtn.addEventListener('click', () => handleRemove(e.id));
        actions.appendChild(rmBtn);

        li.appendChild(title);
        li.appendChild(meta);
        li.appendChild(amt);
        li.appendChild(actions);
        extrasEl.appendChild(li);
      }
    }

    $('fixedSum').textContent = formatINR(fixedDebits);
    $('fixedSumCredits').textContent = formatINR(fixedCredits);
    const fixedEl = $('fixed');
    fixedEl.textContent = '';
    for (const r of fixed) {
      const li = document.createElement('li');
      li.className = 'item ' + (r.type === 'credit' ? 'credit-item' : 'debit-item');

      const title = document.createElement('div');
      title.className = 't';
      title.textContent = r.expense_type;

      const meta = document.createElement('div');
      meta.className = 'm';
      const chip = document.createElement('span');
      chip.className = `chip ${BANK_CLASS.get(r.bank) || ''}`;
      const dot = document.createElement('i');
      dot.className = 'dot';
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(r.bank));
      meta.appendChild(chip);

      const typeBadge = document.createElement('span');
      typeBadge.className = 'type-badge ' + (r.type === 'credit' ? 'credit' : 'debit');
      typeBadge.textContent = r.type === 'credit' ? 'Credit' : 'Debit';
      meta.appendChild(typeBadge);

      const amt = document.createElement('div');
      amt.className = 'a num ' + (r.type === 'credit' ? 'credit' : 'debit');
      amt.textContent = (r.type === 'credit' ? '+' : '-') + formatINR(r.amount);

      li.appendChild(title);
      li.appendChild(meta);
      li.appendChild(amt);
      fixedEl.appendChild(li);
    }
  }

  async function loadMonth(silent = false) {
    try {
      const data = await api(`/api/ledger?month=${encodeURIComponent(activeMonth)}`);
      $('conn').hidden = true;
      renderLedger(data);
    } catch (err) {
      if (err.status === 401) {
        showView(false);
        return;
      }
      if (!silent) {
        $('conn').hidden = false;
        $('conn').textContent = err.message || 'Could not reach server.';
      }
    }
  }

  async function handleRemove(id) {
    if (pendingDeleteId !== id) {
      pendingDeleteId = id;
      clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = setTimeout(() => {
        pendingDeleteId = null;
        loadMonth(true);
      }, 4000);
      loadMonth(true);
      return;
    }

    pendingDeleteId = null;
    clearTimeout(pendingDeleteTimer);
    try {
      await api(`/api/ledger?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadMonth();
    } catch (err) {
      $('conn').hidden = false;
      $('conn').textContent = err.message;
    }
  }

  function initForm() {
    $('edate').value = localTodayISO();

    const savedWho = localStorage.getItem('hl_who');
    if (savedWho && Array.from($('who').options).some((o) => o.value === savedWho)) {
      $('who').value = savedWho;
    }

    $('who').addEventListener('change', () => {
      if ($('who').value) localStorage.setItem('hl_who', $('who').value);
    });

    function refreshDestinationBanks() {
      const destinationSelect = $('destinationBank');
      const selectedDestination = destinationSelect.value;
      const isBankTransfer = $('etype').value.toLowerCase() === 'bank transfer';
      destinationSelect.textContent = '';

      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose destination bank';
      destinationSelect.appendChild(placeholder);

      if (isBankTransfer) {
        for (const bank of BANKS) {
          if (bank.name === 'Cash' || bank.name === $('bank').value) continue;
          const option = document.createElement('option');
          option.value = bank.name;
          option.textContent = bank.name;
          destinationSelect.appendChild(option);
        }
      }

      destinationSelect.value = BANKS.some((bank) => bank.name === selectedDestination)
        && selectedDestination !== 'Cash'
        && selectedDestination !== $('bank').value
        ? selectedDestination
        : '';
    }

    $('etype').addEventListener('change', () => {
      const isOther = $('etype').value === '__other__';
      $('etypeCustomWrap').hidden = !isOther;
      $('etypeCustom').required = isOther;
      if (isOther) $('etypeCustom').focus();
      else $('etypeCustom').value = '';

      const isCashWithdrawal = $('etype').value.toLowerCase() === 'cash withdrawal';
      const isBankTransfer = $('etype').value.toLowerCase() === 'bank transfer';
      const isAccountTransfer = isCashWithdrawal || isBankTransfer;
      const bankSelect = $('bank');
      const selectedBank = bankSelect.value;
      bankSelect.textContent = '';

      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = isCashWithdrawal
        ? 'Choose bank to withdraw from'
        : isBankTransfer
          ? 'Choose source bank'
          : 'Choose bank or Cash';
      bankSelect.appendChild(placeholder);

      for (const bank of BANKS) {
        if (isAccountTransfer && bank.name === 'Cash') continue;
        const option = document.createElement('option');
        option.value = bank.name;
        option.textContent = bank.name;
        bankSelect.appendChild(option);
      }

      bankSelect.value = BANKS.some((bank) => bank.name === selectedBank)
        && (!isAccountTransfer || selectedBank !== 'Cash')
        ? selectedBank
        : '';
      $('bankLabel').textContent = isCashWithdrawal
        ? 'Withdraw from bank'
        : isBankTransfer
          ? 'Transfer from bank'
          : 'Debited from / Credited to';
      $('destinationBankWrap').hidden = !isBankTransfer;
      $('destinationBank').required = isBankTransfer;
      $('etransactionType').disabled = isAccountTransfer;
      if (isAccountTransfer) $('etransactionType').value = 'debit';
      refreshDestinationBanks();
    });
    $('bank').addEventListener('change', refreshDestinationBanks);

    $('addForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = $('status');
      status.className = 'status';
      status.textContent = '';

      const expenseDate = $('edate').value;
      const amount = Number($('amount').value);
      const etypeVal = $('etype').value;
      const expenseType = etypeVal === '__other__' ? $('etypeCustom').value.trim() : etypeVal;
      const bank = $('bank').value;
      const destinationBank = $('destinationBank').value;
      const who = $('who').value;
      const type = $('etransactionType').value;
      const note = $('enote').value.trim();

      if (!expenseDate || !Number.isFinite(amount) || amount <= 0 || !expenseType || !bank
        || (etypeVal.toLowerCase() === 'bank transfer' && !destinationBank) || !who) {
        status.className = 'status err';
        status.textContent = 'Please complete all fields with a valid amount.';
        return;
      }

      $('save').disabled = true;
      try {
        await api('/api/ledger', {
          method: 'POST',
          body: JSON.stringify({
            expense_date: expenseDate,
            amount,
            expense_type: expenseType,
            bank,
            destination_bank: destinationBank,
            added_by: who,
            type,
            note
          })
        });

        localStorage.setItem('hl_who', who);
        $('amount').value = '';
        $('etype').value = '';
        $('etypeCustom').value = '';
        $('etypeCustomWrap').hidden = true;
        $('etypeCustom').required = false;
        $('etype').dispatchEvent(new Event('change'));
        $('bank').value = '';
        $('enote').value = '';
        $('edate').value = localTodayISO();

        activeMonth = expenseDate.slice(0, 7);
        status.textContent = 'Added to ledger.';
        await loadMonth();
      } catch (err) {
        if (err.status === 401) {
          showView(false);
          return;
        }
        status.className = 'status err';
        status.textContent = err.message;
      } finally {
        $('save').disabled = false;
      }
    });
  }

  function initNavAndAuth() {
    $('prev').addEventListener('click', () => {
      activeMonth = shiftMonth(activeMonth, -1);
      loadMonth();
    });

    $('next').addEventListener('click', () => {
      if (activeMonth < currentMonthStr()) {
        activeMonth = shiftMonth(activeMonth, 1);
        loadMonth();
      }
    });

    $('logout').addEventListener('click', async () => {
      await api('/api/auth?scope=family', { method: 'DELETE' }).catch(() => {});
      $('pin').value = '';
      showView(false);
    });

    $('loginForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = $('loginStatus');
      status.className = 'status';
      status.textContent = '';
      $('loginBtn').disabled = true;

      try {
        await api('/api/auth', {
          method: 'POST',
          body: JSON.stringify({ mode: 'family', pin: $('pin').value })
        });
        $('pin').value = '';
        showView(true);
        await loadMonth();
      } catch (err) {
        status.className = 'status err';
        status.textContent = err.message;
      } finally {
        $('loginBtn').disabled = false;
      }
    });
  }

  async function boot() {
    initForm();
    initNavAndAuth();

    try {
      const session = await api('/api/auth');
      if (session.familyAuthenticated) {
        showView(true);
        await loadMonth();
      } else {
        showView(false);
      }
    } catch {
      showView(false);
    }
  }

  boot();
})();