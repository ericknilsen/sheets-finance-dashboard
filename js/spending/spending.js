// Spending screen: reads the CONFIG.spending spreadsheet, shared by two people, always in CAD. expense-form.js does the writing.
const EXPENSE_TYPES = {
  Housing: ['Housing', 'Moradia', 1], Grocery: ['Grocery', 'Mercado', 2], Restaurants: ['Restaurants', 'Restaurantes', 7],
  Transportation: ['Transportation', 'Transporte', 3],
  Utilities: ['Utilities', 'Contas', 4], 'Personal Care': ['Personal care', 'Cuidados pessoais', 8], Other: ['Other', 'Outros', 5],
};
// Names the categories had before; a row that still has one counts in the new category.
const OLD_TYPES = { House: 'Housing', Groceries: 'Grocery', Food: 'Grocery', Car: 'Transportation' };
const currentType = (type) => (Object.hasOwn(OLD_TYPES, type) ? OLD_TYPES[type] : type);
// Trips come in as one more category of the totals; their items are only on the Trips screen.
const TRIPS = '(trips)';
const expenseTypeName = (type) => (type === TRIPS ? t('Trips') : Object.hasOwn(EXPENSE_TYPES, type) ? EXPENSE_TYPES[type][Language.current === 'pt' ? 1 : 0] : type);
// Each category has an icon in its own color; the ones not listed use the tag.
const EXPENSE_ICONS = {
  Housing: ['M3 11.5L12 4l9 7.5', 'M5.5 9.5V20h13V9.5', 'M10 20v-5.5h4V20'],
  Grocery: ['M2.5 4h2.6l2.4 11h10.6l2.2-8H6', 'M9 19.5v.01', 'M17 19.5v.01'],
  Restaurants: ['M7 3v18', 'M4 3v5a3 3 0 0 0 6 0V3', 'M17 21v-7h-2.5V7c0-2.5 1-4 2.5-4z'],
  Transportation: ['M3.5 17v-4.5L6 6.5h12l2.5 6V17z', 'M3.5 12.5h17', 'M6.5 17v2.5', 'M17.5 17v2.5'],
  Utilities: ['M13 2.5L5 13.5h6l-1 8 8-11h-6z'],
  'Personal Care': ['M12 20S4 15.2 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15.2 12 20 12 20z'],
  Other: ['M3.5 3.5h8l9 9-8 8-9-9z', 'M8 8v.01'],
};
const expenseColor = (type) => 'c' + (type === TRIPS ? 6 : Object.hasOwn(EXPENSE_TYPES, type) ? EXPENSE_TYPES[type][2] : 0);
function svg(tag, attrs) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}
function strokes(paths, className = '') {
  const e = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: className });
  e.append(...paths.map((d) => svg('path', { d })));
  return e;
}
const expenseIcon = (type) => (type === TRIPS ? strokes(NAV_ICONS.trips, 'expenseIcon ' + expenseColor(type)) : strokes(EXPENSE_ICONS[Object.hasOwn(EXPENSE_ICONS, type) ? type : 'Other'], 'expenseIcon ' + expenseColor(type)));
// The extra payment reduces the house debt: it is money saved, not consumption.
const isExtra = (g) => /^mortgage extra$/i.test(g.item);
const cadMoney = (v, casas = 0) => (state.concealed ? '••••' : money(v, 'CAD', casas));
const sumAmounts = (list) => list.reduce((s, g) => s + g.amount, 0);
const monthOf = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
const monthToDate = (month) => new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1);
const monthName = (month, options = { month: 'long', year: 'numeric' }) => monthToDate(month).toLocaleDateString(Language.local(), options);

// The person paid for something of their own: it counts as their spending, but is not split or settled.
const INDIVIDUAL = 'Individual';
const splitRatio = (shares) => shares.map((p) => fmt(p.share * 100, 0)).join('/');

// The sheet sends the date as a number of days; if it was typed as text, it comes as day/month/year.
function dateFromSheet(v) {
  if (typeof v === 'number' && v > 0) return new Date(1899, 11, 30 + Math.floor(v));
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(cellText(v));
  const d = m && new Date(m[3], m[2] - 1, m[1]);
  return d && d.getMonth() === m[2] - 1 ? d : null;
}

async function readSpending(token) {
  const tabs = ['Expenses', 'Income', 'Paid', 'Aggregate', 'Salaries'];
  const p = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE' });
  tabs.forEach((a) => p.append('ranges', "'" + a + "'"));
  const ranges = (await requestSheet(token, '/values:batchGet?' + p, {}, CONFIG.spending)).valueRanges;
  return buildSpending(Object.fromEntries(tabs.map((a, i) => [a, ranges[i].values || []])));
}

function buildSpending(tabs) {
  const warnings = [];
  const read = (name, columns) => readTab(tabs[name], name, columns, warnings);
  // Optional column: without it, every expense is shared.
  const canBeIndividual = tabs.Expenses.some((l) => ['Type', 'Item', 'Value', 'Person', 'Date', INDIVIDUAL].every((c) => l.map(cellText).includes(c)));
  let skipped = 0;
  const withDate = (l) => {
    const amount = cellNumber(l.Value);
    const date = dateFromSheet(l.Date);
    if (amount === null || !date) { skipped++; return []; }
    return [{ type: currentType(cellText(l.Type)) || 'Other', item: cellText(l.Item), person: cellText(l.Person), amount, date, month: monthOf(date), individual: /^yes$/i.test(cellText(l[INDIVIDUAL])),
      row: l._row, raw: { Type: l.Type, Item: l.Item, Value: l.Value, Person: l.Person, Date: l.Date, [INDIVIDUAL]: l[INDIVIDUAL] } }];
  };
  const filledIn = (l) => cellText(l.Item) || cellText(l.Value);
  const spending = read('Expenses', ['Type', 'Item', 'Value', 'Person', 'Date', ...(canBeIndividual ? [INDIVIDUAL] : [])]).filter(filledIn).flatMap(withDate);
  const payments = read('Paid', ['Person', 'Item', 'Value', 'Date']).filter(filledIn).flatMap(withDate);
  const incomes = new Map(); // for each person
  read('Income', ['Person', 'Value']).forEach((l) => incomes.set(cellText(l.Person), (incomes.get(cellText(l.Person)) || 0) + (cellNumber(l.Value) || 0)));
  const income = [...incomes.values()].reduce((s, v) => s + v, 0);
  const shares = buildShares(tabs.Aggregate, tabs.Salaries, warnings);
  if (skipped) warnings.push(['Entries with no value or date, left out: {0}', skipped]);
  return { spending, payments, income, incomes, shares, canBeIndividual, warnings };
}

// ---- Split by salary: each month has its own proportion ----
const SALARY_COLUMNS = ['Month', 'Person', 'Salary'];

// The fixed proportion of each person, from the Aggregate tab, with the salaries of each month from the Salaries tab in `salaries`:
// month -> person -> amount. Both screens use it, and the Split tab of the spreadsheet repeats the rule below.
function buildShares(aggregate, salaryRows, warnings) {
  const shares = readTab(aggregate, 'Aggregate', ['Person', 'Proportion'], warnings).map((l) => ({ name: cellText(l.Person), share: cellNumber(l.Proportion) }))
    .filter((l) => l.name && l.share !== null);
  shares.salaries = new Map();
  readTab(salaryRows, 'Salaries', SALARY_COLUMNS, warnings).forEach((l) => {
    const date = dateFromSheet(l.Month);
    const amount = cellNumber(l.Salary);
    if (!date || amount === null || amount < 0) return;
    const ofMonth = shares.salaries.get(monthOf(date)) || new Map();
    shares.salaries.set(monthOf(date), ofMonth.set(cellText(l.Person), (ofMonth.get(cellText(l.Person)) || 0) + amount));
  });
  return shares;
}

// What the person earns per paycheque, every two weeks: a value applies from its month on, until a newer one. Null while there is none. Zero is valid.
function salaryIn(name, month, shares) {
  const since = [...shares.salaries.keys()].filter((m) => m <= month && shares.salaries.get(m).has(name)).sort().pop();
  return since ? shares.salaries.get(since).get(name) : null;
}
// The proportion of a month: by salary once both are filled in; until then, the fixed one.
function sharesIn(month, shares) {
  if (shares.length !== 2) return { list: shares };
  const salaries = shares.map((p) => salaryIn(p.name, month, shares));
  const total = salaries.reduce((s, v) => s + (v || 0), 0);
  const ready = salaries.every((v) => v !== null) && total > 0;
  return { salaries, ready, list: ready ? shares.map((p, i) => ({ ...p, share: salaries[i] / total })) : shares };
}
const shareIn = (person, month, shares) => sharesIn(month, shares).list.find((p) => p.name === person.name).share;
const ratioIn = (month, shares) => splitRatio(sharesIn(month, shares).list);
function splitBar(list) {
  const track = el('div', 'track splitBar', ...list.map((p, i) => { const b = el('i', 'color c' + (i ? 3 : 1)); b.style.width = p.share * 100 + '%'; b.dataset.tip = p.name + '\n' + pct(p.share); return b; }));
  track.setAttribute('role', 'img');
  track.setAttribute('aria-label', list.map((p) => p.name + ' ' + pct(p.share, 0)).join(', '));
  return track;
}

// Split of the month: the proportion and the salaries behind it.
function splitCard(month, shares) {
  const { list, salaries, ready } = sharesIn(month, shares);
  const box = el('div', 'box block splitCard', row(t('Split of {0}', monthName(month, { month: 'long' })), splitRatio(list), 'name'), splitBar(list));
  if (!ready) box.append(el('p', 'sub', t(salaries.every((v) => v === 0) ? 'With no salaries, the {0} split applies.' : 'The {0} split applies until both salaries are filled in.', splitRatio(shares))));
  list.forEach((p, i) => box.append(el('div', 'splitPerson', row(el('span', '', el('i', 'dot c' + (i ? 3 : 1)), p.name), salaries[i] === null ? t('to fill in') : cadMoney(salaries[i]), salaries[i] === null ? 'sub' : 'name'))));
  box.append(button(t(salaries.includes(null) ? 'Enter salaries' : 'Change salaries'), 'action soft', () => openSalaries(month, shares)));
  return box;
}

// Salaries from this month on: only a change needs to be typed, such as a new job.
function openSalaries(month, shares) {
  const dialog = $('dialog');
  const close = button('×', 'close', () => dialog.close());
  close.setAttribute('aria-label', t('Close'));
  const money = (n) => fmt(n, n % 1 ? 2 : 0);
  const status = el('p', 'sub');
  status.setAttribute('role', 'status');
  const fields = shares.map((p) => {
    const input = el('input');
    const from = salaryIn(p.name, month, shares);
    Object.assign(input, { type: 'text', inputMode: 'decimal', autocomplete: 'off', value: from === null ? '' : money(from) });
    input.oninput = () => check();
    return { name: p.name, input, from, own: shares.salaries.get(month)?.get(p.name) ?? null };
  });
  // null = left empty; NaN = not an amount.
  const read = (f) => (f.input.value.trim() ? parseDebt(f.input.value.trim()) ?? NaN : null);
  const save = button(t('Save'), 'signIn', async () => {
    const changes = fields.map((f) => ({ name: f.name, from: f.from, own: f.own, to: read(f) })).filter((c) => c.to !== c.from);
    save.disabled = true;
    status.textContent = t('Saving to the sheet…');
    fields.forEach((f) => { f.input.disabled = true; });
    try {
      await saveSalaries(tokenOrError(), month, changes);
      dialog.close();
      await loadSpending();
    } catch (e) {
      status.textContent = e.messageParts ? e.message : t('The connection failed. Tap Refresh to see the current state.');
      save.disabled = false;
      fields.forEach((f) => { f.input.disabled = false; });
    }
  });
  const check = () => {
    const values = fields.map(read);
    const wrong = values.some((v, i) => Number.isNaN(v) || (v === null && fields[i].from !== null));
    save.disabled = wrong || values.every((v, i) => v === fields[i].from);
    const total = values.reduce((s, v) => s + (v || 0), 0);
    status.textContent = wrong ? t('Type only the amount.') : t('Split: {0}', splitRatio(values.includes(null) || !total ? shares : shares.map((p, i) => ({ ...p, share: values[i] / total }))));
  };
  check();
  dialog.replaceChildren(el('div', 'entry', el('div', 'top', el('h2', '', t('Salaries from {0} on', monthName(month, { month: 'long' }))), close),
    el('div', 'grid', ...fields.map((f) => el('label', 'field sub', el('span', '', f.name), f.input))),
    el('p', 'sub', t('Amount of one paycheque, every two weeks, in CAD. It applies until the next change. Use 0 for who has no salary.')), status, save));
  dialog.showModal();
}

// Writes only the salaries that changed, if the sheet still has the values that were on screen.
async function saveSalaries(token, month, changes) {
  const tab = await prepareExpense(token, null, null, 'Salaries');
  const updates = changes.map(({ name, own, to }) => {
    const rows = tab.rows.filter((l) => cellText(l.Person) === name && dateFromSheet(l.Month) && monthOf(dateFromSheet(l.Month)) === month);
    const filled = rows.filter((l) => cellNumber(l.Salary) !== null);
    if ((filled.length ? filled.reduce((s, l) => s + cellNumber(l.Salary), 0) : null) !== own || rows.length > 1) {
      throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
    }
    const [row] = rows;
    return row ? cellUpdates(tab, row._row, row, { ...row, Salary: to ?? '' }, 'Salaries')
      : [appendRows(tab, [{ Month: toDateNumber(month + '-01'), Person: name, Salary: to }], 'Salaries')];
  });
  await sendExpense(token, updates.flat(), 'Salaries');
}

// When the split changed: only a new salary changes it, so there is one line per change and not per month.
function splitHistory(shares, current) {
  if (shares.length !== 2) return [];
  const changes = [...shares.salaries.keys()].filter((m) => m <= current).sort().map((m) => ({ month: m, ...sharesIn(m, shares) }))
    .filter((s, i, all) => !i || s.ready !== all[i - 1].ready || s.list[0].share !== all[i - 1].list[0].share);
  if (!changes.length) return [];
  return [el('h2', '', t('Split over time')), el('div', 'box block', el('div', 'tripLegend sub', ...shares.map((p, i) => el('span', '', el('i', 'dot c' + (i ? 3 : 1)), p.name))),
    ...changes.reverse().map((s) => el('div', 'splitMonth', row(t('Since {0}', monthName(s.month)), splitRatio(s.list) + (s.ready ? '' : ' · ' + t('no salaries')), 'name'), splitBar(s.list))))];
}

// Same calculation as the Aggregate tab: what each one spent and paid to the other, against their share in the month of each expense.
// Individual expenses are left out. Trip items with a payer count too, each with its own split.
// Returns who owes, to whom and how much; null if the split is not between two people.
function settlement(spending, payments, shares, items = []) {
  if (shares.length !== 2) return null;
  const sumOf = (list, name) => sumAmounts(list.filter((g) => g.person === name && !g.individual));
  const [a, b] = shares.map((p) => p.name);
  const net = spending.filter((g) => !g.individual && (g.person === a || g.person === b)).reduce((s, g) => s + (g.person === a ? g.amount : 0) - g.amount * shareIn(shares[0], g.month, shares), 0)
    + sumOf(payments, a) - sumOf(payments, b)
    + items.filter((i) => i.person && !i.individual).reduce((s, i) => s + (i.person === a ? i.amount : 0) - itemShare(i, shares[0], shares), 0);
  return net < 0 ? { debtor: a, creditor: b, amount: -net } : { debtor: b, creditor: a, amount: net };
}

// Each screen is split into sections, so nothing important is far down the page.
const SECTIONS = {
  investments: [['overview', 'Overview'], ['assets', 'Assets'], ['plan', 'Planning']],
  spending: [['month', 'Month'], ['history', 'History']],
  trips: [['year', 'Year'], ['compare', 'Compare']],
};
const NAV_ICONS = {
  investments: ['M4 19.5h16', 'M4.5 15l5-5 3.5 3.5 6.5-7', 'M15 6.5h4.5V11'],
  spending: ['M6 3h12v18l-3-2-3 2-3-2-3 2z', 'M9.5 8.5h5', 'M9.5 12.5h5'],
  trips: ['M4 8h16v11.5H4z', 'M9 8V4.5h6V8', 'M8.5 8v11.5', 'M15.5 8v11.5'],
  add: ['M12 5.5v13', 'M5.5 12h13'],
};

// The donut spins into place while the ring closes. Only when a view opens: tapping a slice does not replay it.
let reveals = 0;
function spinRing() {
  const drawing = [...document.querySelectorAll('.ring > svg')].find((s) => s.getClientRects().length);
  if (!drawing || drawing.classList.contains('spin') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const side = drawing.viewBox.baseVal.width;
  const id = 'reveal' + ++reveals;
  const circle = svg('circle', { cx: side / 2, cy: side / 2, r: side / 3, pathLength: 100, class: 'reveal', transform: `rotate(-90 ${side / 2} ${side / 2})` });
  circle.style.strokeWidth = side * 2 / 3;
  const mask = svg('mask', { id, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: side, height: side });
  mask.append(circle);
  const content = svg('g', { mask: `url(#${id})` });
  content.append(...drawing.childNodes);
  drawing.append(mask, content);
  drawing.classList.add('spin');
  drawing.addEventListener('animationend', (e) => {
    if (e.target !== drawing) return;
    drawing.classList.remove('spin');
    drawing.replaceChildren(...content.childNodes);
  });
}

// Charts draw themselves when a view opens: bars fill, columns rise, the line is traced and the donut closes.
// `selector` is the part of the screen that changed; the movement itself is in style.css.
function animateCharts(selector) {
  const area = document.querySelector(selector);
  if (!area) return;
  clearTimeout(area.drawing);
  area.classList.remove('drawing');
  void area.offsetWidth; // so it starts over if it was still running
  area.classList.add('drawing');
  area.drawing = setTimeout(() => area.classList.remove('drawing'), 1500);
  if (area.querySelector('.ring')) spinRing();
}

function goToSection(section) {
  state.section[state.screen] = section;
  showScreen();
  scrollTo(0, 0);
  animateCharts('main');
}

function showScreen() {
  const { screen } = state;
  document.querySelector('main').dataset.screen = screen;
  document.querySelector('main').dataset.section = state.section[screen];
  $('screens').hidden = false;
  $('sections').hidden = screen === 'trips' && state.section.trips === 'trip'; // one trip has its own way back
  const items = [['investments', 'Investments'], ['spending', 'Spending'], ['trips', 'Trips']].map(([k, label]) => {
    const b = button('', 'navItem', () => {
      if (k === screen) return k === 'trips' && state.section.trips === 'trip' ? goToSection('year') : scrollTo(0, 0);
      state.screen = k;
      state.expenseNotice = state.settlementNotice = state.paymentNotice = state.tripNotice = null;
      sessionStorage.setItem('screen', k);
      showScreen();
      scrollTo(0, 0);
      animateCharts('main');
      if (k === 'spending' && !state.spending) loadSpending();
      if (k === 'trips' && !state.trips) loadTrips();
    });
    b.append(strokes(NAV_ICONS[k]), el('span', '', t(label)));
    if (k === screen) b.setAttribute('aria-current', 'page');
    return b;
  });
  // The main action of the screen, always within reach of the thumb.
  const [label, open, ready] = { investments: ['Add holding', () => openNewHolding(), state.data], spending: ['Add expense', () => openExpense(), state.spending],
    trips: state.section.trips === 'trip' && state.trips?.trips.length !== 0 ? ['Add expense', () => openItem(), state.trips] : ['Add trip', () => openTrip(), state.trips] }[screen];
  const add = button('', 'navAdd', open);
  add.append(strokes(NAV_ICONS.add), el('span', '', t(label)));
  add.disabled = !ready;
  $('screens').replaceChildren(...items, add);
  $('sections').replaceChildren(...SECTIONS[screen].map(([k, label]) => {
    const b = button(t(label), '', () => goToSection(k));
    b.setAttribute('aria-pressed', state.section[screen] === k);
    return b;
  }));
  if (screen === 'spending') renderSpending();
  else if (screen === 'trips') renderTrips();
  else if (state.data) { showActiveTab(); renderTrend(); renderExtras(); } // measurements that need the screen to be visible
}

async function loadSpending(token = Login.token()) {
  if (!token) return load(); // no valid access: signs in again
  state.spendingError = null;
  const first = !state.spending;
  if (first) renderSpending();
  try {
    // The settlement needs the trips as well.
    [state.spending] = await Promise.all([readSpending(token), fetchTrips(token)]);
  } catch (e) {
    if (e.status === 401) { Login.forget(); return askSignIn('Your access has expired. Sign in again.'); }
    state.spending = null;
    state.spendingError = e.messageParts || [e.message];
  }
  renderSpending();
  if (first) animateCharts('#spending');
  renderExtras();
}

function renderSpending() {
  const box = $('spending');
  const { spending: data, spendingError: error } = state;
  if (error) return box.replaceChildren(el('p', 'notice', t('Could not read the sheet') + '. ' + t(...error)));
  if (!data) return box.replaceChildren(el('p', 'sub', t('Loading the sheet')));
  const warnings = [...data.warnings, ...(state.tripsError ? [['Trips are left out of the amounts: could not read that sheet.']] : [])].map((a) => el('p', 'notice', t(...a)));
  const today = new Date();
  const current = monthOf(today);
  // Trip expenses count in the month of their own date; the ones still ahead wait for their month.
  const all = [...data.spending, ...tripSpending().filter((g) => g.month <= current)];
  const months = [...new Set(all.map((g) => g.month))].sort();
  const addButton = button(t('Add expense'), 'action', () => openExpense());
  const notice = state.expenseNotice ? [state.expenseNotice] : [];
  if (!months.length) return box.replaceChildren(...warnings, ...notice, el('p', 'sub', t('No spending in the sheet.')), addButton);

  // A month with only payments can be opened too, but it does not count in the spending averages.
  const withPayments = [...new Set([...months, ...data.payments.map((p) => p.month)])].sort();
  if (!withPayments.includes(state.month)) state.month = withPayments.includes(current) ? current : withPayments[withPayments.length - 1];
  const { month } = state;
  const k = withPayments.indexOf(month);
  const goTo = (m) => { state.month = m; state.expenseNotice = state.paymentNotice = null; state.openTypes.clear(); renderSpending(); animateCharts('.monthLayout'); };
  const ofMonth = all.filter((g) => g.month === month);
  // For one person: their individual expenses plus their part of the shared ones, trips included.
  const person = chosenPerson(data.shares);
  const ofPerson = (list) => (person ? splitSpending({ spending: list, shares: data.shares }).filter((g) => g.person === person.name && g.amount) : list);
  const consumption = ofPerson(ofMonth.filter((g) => !isExtra(g)));
  const total = sumAmounts(consumption);

  const arrow = (sign, label, m) => {
    const b = button(sign, 'arrow', () => goTo(m));
    b.setAttribute('aria-label', t(label));
    b.disabled = !m;
    return b;
  };
  const [monthLabel, monthsPanel] = calendar(month, withPayments, current, goTo);
  const heading = el('div', 'month', arrow('‹', 'Previous month', withPayments[k - 1]), monthLabel, arrow('›', 'Next month', withPayments[k + 1]));

  // The same average as the dashed line in the chart.
  const { average } = lastTwelve(ofPerson(all), months, current);
  const navAdd = document.querySelector('.navAdd');
  if (navAdd && state.screen === 'spending') navAdd.disabled = false;
  if (state.section.spending === 'history') {
    return box.replaceChildren(...warnings, el('div', 'twoColumns', el('div', '', ...spendingTrend({ ...data, spending: all }, months, current, goTo)),
      el('div', '', el('h2', '', t('Spending by type') + (person ? ' · ' + person.name : '')), ...spendingDonut(ofPerson(all), months, current), ...splitHistory(data.shares, current))));
  }
  const parts = partsOf(consumption);
  const overview = monthOverview(total, (person ? data.incomes.get(person.name) || 0 : data.income) * LIMIT, average, month === current, parts);
  // What each color of the bar is worth; the three lines add up to the total.
  if (person || parts.individual > 0 || parts.trips > 0) {
    const others = person ? t('Part of the shared expenses ({0})', pct(shareIn(person, month, data.shares), 0)) : t(data.shares.length === 2 ? 'Shared expenses' : 'Everyday expenses');
    overview.append(el('div', 'tripPeople', ...partLines(total, parts, others, person, 2)));
  }
  const summary = [...(data.shares.length === 2 ? [el('div', 'scroller', tabsFor('spendingPerson', [['', 'Total'], ...data.shares.map((p) => [p.name, p.name])]))] : []), overview];
  const balance = settlement(data.spending, data.payments, data.shares, tripItems());
  if (balance) {
    const settled = balance.amount < 0.005;
    summary.push(el('div', 'box block balance',
      ...(settled ? [el('div', 'name', t('All settled'))] : transferLinks(balance.amount, t('{0} owes {2} {1}', balance.debtor, cadMoney(balance.amount, 2), balance.creditor))), ...(state.settlementNotice ? [state.settlementNotice] : []),
      button(t('Record payment'), 'action soft', () => openPayment(balance))));
  }
  if (data.shares.length === 2) summary.push(splitCard(month, data.shares));
  box.replaceChildren(...warnings, el('div', 'monthBar', heading, monthsPanel), el('div', 'monthLayout',
    el('div', 'monthSummary', ...summary),
    el('div', 'monthCategories', el('h2', '', t('Categories')), ...notice, button(t('Add card statements'), 'action soft addStatements', () => openStatements()), consumption.length ? categoryList(consumption, total) : el('p', 'sub', t('No expenses this month.'))),
    el('div', 'monthPayments', el('h2', '', t('Payments')), ...(state.paymentNotice ? [state.paymentNotice] : []), monthPayments(data.payments.filter((p) => p.month === month)))));
}

// The month name opens a calendar: one year at a time, with only the months that have spending.
function calendar(month, months, current, goTo) {
  const panel = el('div', 'box block calendar');
  panel.id = 'calendar';
  panel.hidden = true;
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  let year;
  const display = (a) => {
    year = a;
    const i = years.indexOf(year);
    const arrow = (sign, label, to) => {
      const b = button(sign, 'arrow', () => {
        display(to);
        const [before, after] = panel.querySelectorAll('.arrow');
        const same = sign === '‹' ? before : after;
        (same.disabled ? (same === before ? after : before) : same).focus();
      });
      b.setAttribute('aria-label', t(label));
      b.disabled = !to;
      return b;
    };
    const yearLabel = el('span', 'name', year);
    yearLabel.setAttribute('role', 'status');
    panel.replaceChildren(el('div', 'month', arrow('‹', 'Previous year', years[i - 1]), yearLabel, arrow('›', 'Next year', years[i + 1])),
      el('div', 'monthGrid', ...Array.from({ length: 12 }, (_, n) => {
        const m = year + '-' + String(n + 1).padStart(2, '0');
        const b = button(monthName(m, { month: 'short' }).replace('.', ''), m === current ? 'thisMonth' : '', () => {
          goTo(m);
          document.querySelector('.monthLabel').focus();
        });
        b.setAttribute('aria-label', monthName(m));
        b.setAttribute('aria-pressed', m === month);
        b.disabled = !months.includes(m);
        return b;
      })));
  };
  const open = (show) => {
    if (show) display(month.slice(0, 4));
    panel.hidden = !show;
    name.setAttribute('aria-expanded', show);
  };
  const name = button(monthName(month), 'name monthLabel', () => open(panel.hidden));
  name.setAttribute('aria-controls', 'calendar');
  name.setAttribute('aria-expanded', false);
  panel.onkeydown = name.onkeydown = (e) => {
    if (e.key !== 'Escape' || panel.hidden) return;
    open(false);
    name.focus();
  };
  return [name, panel];
}

// The mobile address opens the bank's app; if it is not installed, nothing useful shows up. That is why the tip links to the website.
// On a phone the link opens the app; on a computer, the bank's website.
const BANKS = [
  { name: 'RBC', app: 'https://mobile.rbcroyalbank.com/', site: 'https://secure.royalbank.com/statics/login-service-ui/index#/full/signin?LANGUAGE=ENGLISH',
    steps: 'In RBC, tap Move Money, then Send an Interac e-Transfer.' },
  { name: 'Wealthsimple', app: 'https://app.wealthsimple.com/74rd/', site: 'https://my.wealthsimple.com/app/login',
    steps: 'In Wealthsimple, open your chequing account, then tap Interac e-Transfer.' },
  { name: 'Tangerine', app: 'https://www.tangerine.ca/applink', site: 'https://www.tangerine.ca/app/',
    steps: 'In Tangerine, choose Interac e-Transfer.' },
  // Nubank works in reais: the amount goes converted. The payment is still recorded in Canadian dollars.
  { name: 'Nubank', app: 'https://nubank.com.br/payment/', site: 'https://app.nubank.com.br/', currency: 'BRL',
    steps: 'In Nubank, send it by Pix.' },
];

// Some browsers block the modern copy, others the old one: one working is enough.
// The old one goes first because it is immediate, before the bank takes over the screen.
async function copyText(text) {
  const focused = document.activeElement;
  const field = el('textarea', '');
  field.value = text;
  field.readOnly = true;
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.setSelectionRange(0, text.length);
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* tries the modern one */ }
  field.remove();
  focused?.focus?.({ preventScroll: true });
  try { await navigator.clipboard.writeText(text); copied = true; } catch { /* the old one counts */ }
  return copied;
}

// Who owes whom, with a round icon per bank: it copies the amount and opens the bank. The person sends the money there.
function transferLinks(amount, summary) {
  const external = (content, className, href) => {
    const a = el('a', className, content);
    Object.assign(a, { href, target: '_blank', rel: 'noopener noreferrer' });
    return a;
  };
  const mobile = /iPhone|iPad|Android/.test(navigator.userAgent);
  const tip = el('p', 'sub');
  tip.setAttribute('role', 'status');
  const options = BANKS.map((bank) => {
    const open = external(state.data && iconSrc(bank.name) ? icon(bank.name) : bank.name, 'openBank', mobile ? bank.app : bank.site);
    open.title = t('Transfer with {0}', bank.name);
    open.setAttribute('aria-label', open.title);
    open.onclick = async () => {
      const rate = bank.currency ? state.data?.rates?.[bank.currency] : 1;
      const value = rate ? (amount * rate).toFixed(2) : '';
      const shown = bank.currency && rate ? (state.concealed ? '••••' : money(Number(value), bank.currency, 2)) : cadMoney(amount, 2);
      const copied = value && await copyText(bank.currency === 'BRL' ? value.replace('.', ',') : value);
      tip.replaceChildren((copied ? t('Amount copied: {0}.', shown) : value ? t('Could not copy. The amount is {0}.', shown) : t('Without the exchange rate, nothing was copied. The amount is {0} Canadian dollars.', shown))
        + (bank.currency && rate ? ' ' + t('It is {0} at 1 CAD = {1}.', cadMoney(amount, 2), money(rate, bank.currency, 4)) : '') + ' ' + t(bank.steps),
        ...(mobile ? [' ', external(t('App did not open? Use the website.'), '', bank.site)] : []));
    };
    return open;
  });
  return [el('div', 'transfer', el('div', '', el('div', 'name', summary), el('p', 'sub', t('Transfer with'))), el('div', 'banks', ...options)), tip];
}

// One entry; tapping it opens the edit form.
function tappable(g, ...content) {
  return asButton(() => openExpense(g.whole || g), content); // the part of one person opens the whole expense
}

function asButton(onTap, content) {
  const b = button('', 'item tappable', onTap);
  b.append(...content);
  return b;
}

// One row per category; tapping it opens the entries of the month.
// What each person sent the other in the month, from the Paid tab. Each person is a drawer that starts closed, showing only the total.
function monthPayments(payments) {
  if (!payments.length) return el('p', 'sub', t('No payments this month.'));
  const people = [...new Set(payments.map((p) => p.person))];
  return el('div', 'box', ...people.map((name) => {
    const list = payments.filter((p) => p.person === name).sort((a, b) => b.date - a.date || b.row - a.row);
    const isOpen = state.openPayers.has(name);
    const header = button('', 'header', () => {
      if (!state.openPayers.delete(name)) state.openPayers.add(name);
      renderSpending();
      document.querySelector('#spending [data-payer="' + CSS.escape(name) + '"]')?.focus({ preventScroll: true });
    });
    header.dataset.payer = name;
    header.setAttribute('aria-expanded', isOpen);
    header.append(row(t('{0} paid', name), cadMoney(sumAmounts(list), 2), 'name'));
    return el('div', 'group payments', header, ...(isOpen ? [el('div', 'items', ...list.map((p) => asButton(() => openPayment(null, p), [row(p.item || t('Payment'), cadMoney(p.amount, 2)),
        el('div', 'sub', p.date.toLocaleDateString(Language.local(), { day: 'numeric', month: 'short' }))])))] : []));
  }));
}

// The trips behind an amount, most expensive first; tapping one opens it on the Trips screen.
// When part of a trip was paid in another period, its whole cost goes along.
function tripTotals(list) {
  const byTrip = new Map();
  list.forEach((g) => byTrip.set(g.trip, (byTrip.get(g.trip) || 0) + g.amount));
  return el('div', 'items tripTotals', ...[...byTrip].sort((a, b) => b[1] - a[1]).map(([trip, amount]) => {
    const b = asButton(() => showTrip(trip), [row(trip.name, cadMoney(amount, 2)),
      el('div', 'sub', whenText(trip) + (Math.abs(trip.total - amount) > 0.005 ? ' · ' + t('{0} in the whole trip', cadMoney(trip.total, 2)) : ''))]);
    b.dataset.trip = trip.name;
    return b;
  }));
}

function categoryList(spending, total) {
  const groups = new Map();
  spending.forEach((g) => groups.set(g.type, [...(groups.get(g.type) || []), g]));
  return el('div', 'box', ...[...groups].map(([type, list]) => [type, list, sumAmounts(list)]).sort((a, b) => b[2] - a[2]).map(([type, list, v]) => {
    const isOpen = state.openTypes.has(type);
    const i = el('i', 'color ' + expenseColor(type));
    i.style.width = Math.max(0, Math.min(1, share(v, total))) * 100 + '%';
    const header = button('', 'header', () => {
      if (!state.openTypes.delete(type)) state.openTypes.add(type);
      renderSpending();
      document.querySelector('#spending [data-type="' + CSS.escape(type) + '"]')?.focus({ preventScroll: true });
    });
    header.dataset.type = type;
    header.setAttribute('aria-expanded', isOpen);
    header.append(row(el('span', 'withIcon', expenseIcon(type), el('span', '', expenseTypeName(type))), cadMoney(v), 'name'), el('div', 'track', i),
      row(t(list.length === 1 ? '{0} entry' : '{0} entries', list.length), pct(share(v, total)), 'sub'));
    const items = !isOpen ? [] : type === TRIPS ? [tripTotals(list)] : [el('div', 'items', ...[...list].sort((a, b) => b.date - a.date || b.amount - a.amount).map((g) => tappable(g,
      row(g.item || expenseTypeName(type), cadMoney(g.amount, 2)),
      el('div', 'sub', g.date.toLocaleDateString(Language.local(), { day: 'numeric', month: 'short' }) + ' · ' + (g.whole ? t('{0} in total, paid by {1}', cadMoney(g.whole.amount, 2), g.whole.person) : g.person) + (g.individual ? ' · ' + t('Individual') : '')))))];
    return el('div', 'group', header, ...items);
  }));
}

// Period tabs of a chart; `field` keeps the choice in `state`.
function tabsFor(field, pairs) {
  return el('div', 'options periods', ...pairs.map(([k, label]) => {
    const id = field + '-' + k;
    const b = button(t(label), '', () => {
      state[field] = k;
      renderSpending();
      if (field === 'typePeriod') spinRing();
      else animateCharts('#spendingTrend');
      document.querySelector('#spending [data-tab="' + id + '"]')?.focus({ preventScroll: true });
    });
    b.dataset.tab = id;
    b.setAttribute('aria-pressed', state[field] === k);
    return b;
  }));
}
const MONTH_OR_YEAR = [['month', 'Last 12 months'], ['year', 'By year']];

// Donut with spending by type: the period total, or the average of the same closed months as the dashed line. Tapping a type shows its share in the center.
function spendingDonut(spending, months, current) {
  const averaged = state.typePeriod === 'average';
  const twelve = lastTwelve(spending, months, current);
  const dialog = state.typePeriod === 'tudo' ? months : averaged ? twelve.closed : twelve.list.map((m) => m.month).filter((m) => m >= months[0]);
  const tabs = el('div', 'scroller', tabsFor('typePeriod', [['tudo', 'All'], ['twelve', 'Last 12 months'], ['average', 'Monthly average']]));
  const groups = new Map();
  spending.filter((g) => dialog.includes(g.month) && !isExtra(g)).forEach((g) => groups.set(g.type, (groups.get(g.type) || 0) + g.amount / (averaged ? dialog.length : 1)));
  const shares = [...groups].map(([type, amount]) => ({ type, amount, color: expenseColor(type) })).filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = shares.reduce((s, p) => s + p.amount, 0);
  if (!total) return [tabs, el('p', 'sub', t('No expenses in this period.'))];
  const selected = shares.find((p) => p.type === state.donutType);
  const open = (p) => {
    state.donutType = p === selected ? null : p.type;
    renderSpending();
    document.querySelector('#spending [data-share="' + CSS.escape(p.type) + '"]')?.focus({ preventScroll: true });
  };
  const parts = donutParts(shares, selected, open, expenseTypeName, expenseIcon, t(averaged ? 'per month' : 'Total'));
  // In the average the trips keep their own totals, since a trip does not happen every month.
  if (selected?.type === TRIPS) parts[1].querySelector('[data-share="' + TRIPS + '"]').after(tripTotals(spending.filter((g) => g.type === TRIPS && dialog.includes(g.month))));
  const shortLabel = (m) => monthName(m, { month: 'short', year: 'numeric' });
  return [tabs, el('div', 'box donut withMarks', ...parts),
    el('p', 'sub', dialog.length > 1 ? t('{0} to {1}', shortLabel(dialog[0]), shortLabel(dialog[dialog.length - 1])) : shortLabel(dialog[0]))];
}

// Ring and list of a donut: one slice per type, the total or the chosen slice in the center, and the share of each type beside it.
function donutParts(shares, selected, open, nameOf, iconOf, caption) {
  const total = sumAmounts(shares);
  const drawing = svg('svg', { viewBox: '0 0 180 180', 'aria-hidden': 'true' });
  let start = 0;
  shares.forEach((p) => {
    const size = share(p.amount, total) * 100;
    const arc = svg('circle', { cx: 90, cy: 90, r: 74, pathLength: 100, class: p.color + (selected && p !== selected ? ' dimmed' : ''),
      'stroke-dasharray': Math.max(0.3, size - 0.5) + ' 100', 'stroke-dashoffset': -start, transform: 'rotate(-90 90 90)' });
    arc.dataset.tip = nameOf(p.type) + '\n' + cadMoney(p.amount) + ' · ' + pct(share(p.amount, total));
    arc.onclick = () => open(p);
    drawing.append(arc);
    start += size;
  });
  const center = el('div', 'center', el('div', 'name', selected ? pct(share(selected.amount, total)) : cadMoney(total)), el('div', 'sub', selected ? nameOf(selected.type) : caption));
  const list = el('div', '', ...shares.map((p) => {
    const b = button('', 'share', () => open(p));
    b.append(iconOf(p.type), el('span', '', nameOf(p.type)), el('span', '', cadMoney(p.amount)), el('span', 'name', pct(share(p.amount, total))));
    b.dataset.share = p.type;
    b.setAttribute('aria-pressed', p === selected);
    return b;
  }));
  return [el('div', 'ring', drawing, center), list];
}

// Column of a chart; the parts in a color of their own go on top: trips and, below them, individual expenses.
function stem(amount, largest, { trips = 0, individual = 0 } = {}) {
  const part = (v, className) => {
    const i = el('i', className);
    i.style.height = Math.max(0, v / largest) * 100 + '%';
    return i;
  };
  return el('span', 'stem', ...(trips > 0 ? [part(trips, 'part onTrips')] : []), ...(individual > 0 ? [part(individual, 'part onIndividual')] : []), part(amount - trips - individual, ''));
}
// An individual expense of a trip counts as trip, so that no amount is in two parts.
const partsOf = (list) => ({ trips: sumAmounts(list.filter((g) => g.type === TRIPS)), individual: sumAmounts(list.filter((g) => g.individual && g.type !== TRIPS)) });
const partsTip = (label, m) => label + '\n' + cadMoney(m.amount) + (m.individual > 0 ? '\n' + t('Individual expenses') + ': ' + cadMoney(m.individual) : '') + (m.trips > 0 ? '\n' + t('Trips') + ': ' + cadMoney(m.trips) : '');
// What each color of a bar is worth; the lines add up to the total.
function partLines(total, { trips, individual }, others, person, decimals) {
  const line = (swatch, label, v) => row(el('span', '', el('i', 'swatch ' + swatch), label), cadMoney(v, decimals));
  return [line('toneSwatch', others, total - individual - trips), ...(person || individual > 0 ? [line('individualSwatch', t('Individual expenses'), individual)] : []),
    ...(trips > 0 ? [line('tripsSwatch', t('Trips'), trips)] : [])];
}
// Legend of the parts, only of those there are.
const partsLegend = (list) => [['individual', 'individualSwatch', 'Individual expenses in the period'], ['trips', 'tripsSwatch', 'Trips in the period']].filter(([part]) => list.some((m) => m[part] > 0))
  .map(([part, swatch, label]) => row(el('span', '', el('i', 'swatch ' + swatch), t(label)), cadMoney(list.reduce((s, m) => s + m[part], 0)), 'average'));

// Columns with the scale on the left, starting at zero, and the reference lines on top.
function columnChart(className, columns, maximum, lines = []) {
  const raw = Math.max(maximum, 1) / 4;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * base >= raw) * base;
  const top = Math.ceil(maximum / step) * step || step;
  const at = (e, v) => { e.style.bottom = v / top * 100 + '%'; return e; };
  const backdrop = el('div', 'scale');
  for (let v = 0; v <= top + step / 2; v += step) {
    backdrop.append(at(el('div', 'level', el('span', '', state.concealed ? '' : v.toLocaleString(Language.local(), { notation: 'compact', maximumFractionDigits: 2 }))), v));
  }
  const overlay = el('div', 'scale', ...lines.map((l) => at(el('i', 'reference ' + l.color), l.amount)));
  return el('div', 'chart' + (state.concealed ? ' noScale' : ''), backdrop, el('div', 'columns ' + className, ...columns(top)), overlay);
}

// Salary of a period: 26 paycheques a year, spread over its months, so a change counts from its month on. Months before the first one
// in the sheet are left out, like their spending. Null while the salaries are not filled in.
const monthsOfYear = (year) => Array.from({ length: 12 }, (_, i) => year + '-' + String(i + 1).padStart(2, '0'));
function periodSalary(period, people, shares, first) {
  const counted = period.filter((m) => m >= first);
  const paid = counted.map((m) => people.map((p) => salaryIn(p.name, m, shares)));
  if (!paid.length || !people.length || paid.flat().includes(null)) return null;
  return { amount: paid.flat().reduce((s, v) => s + v, 0) * 26 / 12, months: counted.length };
}
// What is left of it to invest, after the spending and the extra mortgage payments. A period in progress is estimated to its end
// by the average of its closed months.
function periodLeft(period, salary, spending, extras, months, current) {
  if (!salary) return null;
  const within = (list) => list.filter((g) => period.includes(g.month));
  const going = period.includes(current);
  const closed = months.filter((m) => period.includes(m) && m < current).length;
  if (going && !closed) return null;
  // Estimated person by person, never below what they already spent, so the total is always the sum of the two.
  const estimate = (list) => Math.max(sumAmounts(list), sumAmounts(list.filter((g) => g.month < current)) / closed * salary.months);
  const whole = (list) => (going ? [...new Set(within(list).map((g) => g.person))].reduce((s, name) => s + estimate(within(list).filter((g) => g.person === name)), 0) : sumAmounts(within(list)));
  const [spent, extra] = [whole(spending), whole(extras)];
  return { going, spent, extra, left: salary.amount - spent - extra, end: period[period.length - 1] };
}
// In the chart by year the salary and the limit have a mark, and the spending of the year is already above; the twelve months have neither.
function salaryLines(salary, rest, limit, byYear) {
  const marked = (color, label) => (byYear ? el('span', '', el('i', 'swatch ' + color), label) : label);
  const limitRow = limit > 0 ? [row(marked('limit', salary?.months < 12 ? t('Limit of {0} months', salary.months) : t(byYear ? 'Limit of the year' : 'Limit in the period')), cadMoney(limit))] : [];
  if (!salary) return limitRow.length ? [el('div', 'yearDetail salaryDetail', ...limitRow)] : [];
  const label = salary.months < 12 ? t('Salary of {0} months', salary.months) : t(byYear ? 'Salary of the year' : 'Salary in the period');
  const lines = [row(marked('salary', label), cadMoney(salary.amount)), ...limitRow];
  if (rest) lines.push(...(rest.going ? [row(t('Estimated spending by {0}', monthName(rest.end, { month: 'long' })), cadMoney(rest.spent))] : byYear ? [] : [row(t('Spending in the period'), cadMoney(rest.spent))]),
    ...(rest.extra > 0 ? [row(t('Extra mortgage payments'), cadMoney(rest.extra))] : []),
    row(t(rest.left < 0 ? 'Over the salary' : rest.going ? 'Estimated left to invest' : 'Left to invest'), cadMoney(Math.abs(rest.left)), 'name' + (rest.left < 0 ? ' down' : '')));
  return [el('div', 'yearDetail salaryDetail', ...lines)];
}

// One column per year; tapping it shows the figures of that year below. The average uses only closed months, so an incomplete year can be compared.
// In a chart for one person, `all` are the months in the sheet: a month with no spending of theirs also counts in the average.
function byYear(spending, current, others, salaryOf, leftOf, limitOf, all = null, maximum = 0) {
  const list = [...new Set((all || spending.map((g) => g.month)).map((m) => m.slice(0, 4)))].sort().map((year) => {
    const ofYear = spending.filter((g) => g.month.startsWith(year) && !isExtra(g));
    const closed = ofYear.filter((g) => g.month < current);
    const months = all ? all.filter((m) => m.startsWith(year) && m < current).length : new Set(closed.map((g) => g.month)).size;
    return { year, amount: sumAmounts(ofYear), ...partsOf(ofYear), average: months ? sumAmounts(closed) / months : null };
  });
  const chosen = list.find((a) => a.year === (state.spendingYear || state.month.slice(0, 4))) || list[list.length - 1];
  const columns = columnChart('years', (top) => list.map((a) => {
    const b = button('', 'column', () => {
      state.spendingYear = a.year;
      renderSpending();
      document.querySelector('#spendingTrend [data-year="' + a.year + '"]')?.focus({ preventScroll: true });
    });
    const column = stem(a.amount, top, a);
    const salary = salaryOf(a.year);
    const limit = limitOf(a.year);
    [[limit, 'budgetMark'], [salary?.amount, 'budgetMark salaryMark']].filter(([v]) => v > 0).forEach(([v, name]) => {
      const mark = el('span', name);
      mark.style.bottom = v / top * 100 + '%';
      column.append(mark);
    });
    b.append(column, el('span', 'sub', a.year));
    b.dataset.year = a.year;
    b.dataset.tip = partsTip(a.year, a) + (salary ? '\n' + t('Salary') + ': ' + cadMoney(salary.amount) : '') + (limit > 0 ? '\n' + t('Limit') + ': ' + cadMoney(limit) : '');
    b.setAttribute('aria-label', b.dataset.tip.replace(/\n/g, ', '));
    b.setAttribute('aria-pressed', a === chosen);
    return b;
  }), Math.max(maximum, ...list.map((a) => Math.max(a.amount, limitOf(a.year), salaryOf(a.year)?.amount || 0))));
  return el('div', 'box block', columns, ...(chosen ? [el('div', 'yearDetail', row(chosen.year, cadMoney(chosen.amount), 'name'), ...partLines(chosen.amount, chosen, others, all, 0),
    ...(chosen.average !== null ? [row(t('Monthly average'), cadMoney(chosen.average))] : [])), ...salaryLines(salaryOf(chosen.year), leftOf(chosen.year), limitOf(chosen.year), true)] : []));
}

// The 12 months up to the last one in the sheet. The average uses only the closed ones.
function lastTwelve(spending, months, current) {
  const end = monthToDate(months[months.length - 1]);
  const list = Array.from({ length: 12 }, (_, i) => monthOf(new Date(end.getFullYear(), end.getMonth() - 11 + i, 1)))
    .map((month) => {
      const ofMonth = spending.filter((g) => g.month === month && !isExtra(g));
      return { month, amount: sumAmounts(ofMonth), ...partsOf(ofMonth) };
    });
  // The average uses the last 12 closed months, like the Cash Flow tab. The month in progress is left out.
  const latest = months.findLast((m) => m < current);
  const since = latest && monthOf(new Date(monthToDate(latest).getFullYear(), monthToDate(latest).getMonth() - 11, 1));
  const closed = latest ? months.filter((m) => m >= since && m <= latest) : [];
  const sum = sumAmounts(spending.filter((g) => closed.includes(g.month) && !isExtra(g)));
  return { list, closed, average: closed.length ? sum / closed.length : null };
}

const LIMIT = 0.7; // share of the income
const NEAR = 0.8; // share of the limit from which the bar turns orange

// Top of the screen: what was spent, how much of the limit that is, and how much is left. The full bar is the limit; the tick is the average.
function monthOverview(total, limit, average, inProgress, { trips = 0, individual = 0 } = {}) {
  const box = el('div', 'box block overview');
  const amount = el('div', 'total', cadMoney(total));
  if (limit > 0) {
    const usage = total / limit;
    const howMuch = Math.floor(usage * 100 + 1e-9);
    const over = total > limit;
    box.classList.add(over ? 'over' : usage >= NEAR ? 'near' : 'within');
    // Same parts and colors as the columns of the chart. Over the limit the bar is full and keeps the proportions.
    const fill = (v, className) => {
      const i = el('i', className);
      i.style.width = Math.max(0, v / Math.max(total, limit)) * 100 + '%';
      return i;
    };
    const track = el('div', 'track', ...(total - trips - individual > 0.005 ? [fill(total - trips - individual, '')] : []), ...(individual > 0 ? [fill(individual, 'part onIndividual')] : []), ...(trips > 0 ? [fill(trips, 'part onTrips')] : []));
    if (average !== null && average < limit) {
      const tick = el('span', 'target');
      tick.style.left = average / limit * 100 + '%';
      track.append(tick);
    }
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', t('{0}% of the {1} limit', howMuch, cadMoney(limit)));
    const left = over ? t('{0} over the limit', cadMoney(total - limit)) : t(inProgress ? '{0} left' : '{0} below the limit', cadMoney(limit - total));
    box.append(el('div', 'row headline', amount, el('div', '', el('div', 'usage', howMuch + '%'), el('div', 'sub', t('of the limit')))),
      track, row(el('span', 'name' + (over ? ' down' : ''), left), t('Limit {0}', cadMoney(limit))));
  } else box.append(amount);
  if (average !== null) {
    const label = el('span', '', ...(limit > 0 && average < limit ? [el('i', 'tick')] : []), t('Monthly average {0}', cadMoney(average)));
    box.append(row(label, t(total > average ? '{0} more' : '{0} less', cadMoney(Math.abs(total - average))), 'sub'));
  }
  return box;
}

// One column per month; tapping it moves the screen to that month.
function twelveMonths({ spending, income }, months, current, goTo, maximum = 0) {
  const { list, average } = lastTwelve(spending, months, current);
  const lines = [];
  if (income > 0) lines.push({ color: 'limit', amount: income * LIMIT, label: t('Limit ({0}% of income)', LIMIT * 100) });
  if (average !== null) lines.push({ color: 'monthAverage', amount: average, label: t('Monthly average') });
  const columns = columnChart('', (top) => list.map((m) => {
    const b = button('', 'column', () => goTo(m.month));
    b.append(stem(m.amount, top, m), el('span', 'sub', monthName(m.month, { month: 'narrow' })));
    b.setAttribute('aria-pressed', m.month === state.month);
    b.dataset.tip = partsTip(monthName(m.month), m);
    b.setAttribute('aria-label', b.dataset.tip.replace(/\n/g, ', '));
    b.disabled = !months.includes(m.month);
    return b;
  }), Math.max(maximum, ...list.map((m) => m.amount), ...lines.map((l) => l.amount)), lines);
  return el('div', 'box block', columns, ...partsLegend(list),
    ...lines.map((l) => row(el('span', '', el('i', 'swatch ' + l.color), l.label), cadMoney(l.amount), 'average')));
}

// The person chosen in the tabs, the same one in Month and History; without a split between two people, there is only the total.
const chosenPerson = (shares) => (shares.length === 2 && shares.find((p) => p.name === state.spendingPerson)) || null;

// Each person's share: shared spending split by the proportion of its month, no matter who paid or when they settled up.
// Individual expenses go entirely to the person who paid.
// Without a split between two people, who paid is what counts.
function splitSpending({ spending, shares }) {
  const consumption = spending.filter((g) => !isExtra(g));
  return shares.length === 2 ? consumption.flatMap((g) => g.individual ? [g] : shares.map((p) => ({ ...g, whole: g, person: p.name, amount: g.type === TRIPS ? itemShare(g.source, p, shares) : g.amount * shareIn(p, g.month, shares) }))) : consumption;
}

// Spending over time: everyone's or one person's. People share the same scale, so they can be compared.
function spendingTrend(data, months, current, goTo) {
  const consumption = splitSpending(data);
  const people = [...new Set([...data.shares.map((p) => p.name), ...consumption.map((g) => g.person)])]
    .map((name) => ({ name, spending: consumption.filter((g) => g.person === name), income: data.incomes.get(name) || 0 })).filter((p) => p.name && p.spending.length);
  const several = people.length > 1;
  const person = several && people.find((p) => p.name === state.spendingPerson);
  if (!person) state.spendingPerson = '';
  const year = state.spendingPeriod === 'year';
  const { list } = lastTwelve(consumption, months, current);
  const slices = year ? [...new Set(months.map((m) => m.slice(0, 4)))] : list.map((m) => m.month);
  const salaryFor = (period, who = person) => periodSalary(period, who ? [who] : data.shares, data.shares, months[0]);
  const salaryOf = (y, who) => salaryFor(monthsOfYear(y), who);
  const extras = data.spending.filter(isExtra).flatMap((g) => (data.shares.length !== 2 || g.individual ? [g] : data.shares.map((p) => ({ ...g, person: p.name, amount: g.amount * shareIn(p, g.month, data.shares) }))))
    .filter((g) => !person || g.person === person.name);
  const maximum = person ? Math.max(...(year ? people.flatMap((p) => slices.map((y) => Math.max(salaryOf(y, p)?.amount || 0, p.income * LIMIT * 12))) : []), ...people.flatMap((p) => [year ? 0 : p.income * LIMIT, ...slices.map((f) => sumAmounts(p.spending.filter((g) => g.month.startsWith(f))))])) : 0;
  // Changing the month changes the height of what is above: the screen follows the tapped chart.
  const keepInView = (m) => {
    const before = box.getBoundingClientRect().top;
    goTo(m);
    scrollBy(0, $('spendingTrend').getBoundingClientRect().top - before);
  };
  const source = person || { spending: data.spending.filter((g) => !isExtra(g)), income: data.income };
  // The monthly limit times the months that count, the same ones as the salary.
  const limitFor = (period, income = source.income) => income * LIMIT * period.filter((m) => m >= months[0]).length;
  const leftIn = (period) => periodLeft(period, salaryFor(period), person ? person.spending : consumption, extras, months, current);
  const box = year ? byYear(source.spending, current, t(person ? 'Part of the shared expenses' : data.shares.length === 2 ? 'Shared expenses' : 'Everyday expenses'), (y) => salaryOf(y), (y) => leftIn(monthsOfYear(y)), (y) => limitFor(monthsOfYear(y)), person ? months : null, maximum) : twelveMonths(source, months, current, keepInView, maximum);
  box.id = 'spendingTrend';
  // The chosen month opens in the Month section.
  if (!year) {
    const open = button('', 'tappable openMonth', () => goToSection('month'));
    const ofMonth = source.spending.filter((g) => g.month === state.month);
    const { trips, individual } = partsOf(ofMonth);
    const notes = [...(individual > 0 ? [t('{0} individual', cadMoney(individual))] : []), ...(trips > 0 ? [t('{0} on trips', cadMoney(trips))] : [])];
    open.append(row(monthName(state.month), cadMoney(sumAmounts(ofMonth))), ...(notes.length ? [el('div', 'sub', notes.join(' · '))] : []));
    box.append(...salaryLines(salaryFor(slices), leftIn(slices), limitFor(slices), false), open);
  }
  return [el('h2', '', t('Spending over time')),
    ...(several ? [el('div', 'scroller', tabsFor('spendingPerson', [['', 'Total'], ...people.map((p) => [p.name, p.name])]))] : []),
    tabsFor('spendingPeriod', MONTH_OR_YEAR), box,
    ...(person && data.shares.length === 2 ? [el('p', 'sub', t('Their part of shared spending and trips, by the split of each month, plus individual expenses'))] : [])];
}
