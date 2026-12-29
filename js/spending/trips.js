// Trips screen: reads and edits the CONFIG.trips spreadsheet, always in CAD. The Trips tab has one row per trip and the Items tab one row
// per expense, with the same columns as the Expenses tab, so an expense can move from Spending to a trip. expense-form.js does the writing.
// On the Spending screen, trips only count in the totals, in the month of each expense, and in the settlement, when the item has a payer.
// Each person's share reaches their average and goal through the Trips tab of the spending spreadsheet, which repeats the split below:
// a new type or another split has to change there too.
// Name in English, in Portuguese, and color. Every expense follows the split of its month.
const TRIP_TYPES = {
  Flights: ['Flights', 'Passagens', 1], Lodging: ['Lodging', 'Hospedagem', 2], Transportation: ['Transportation', 'Transporte', 3],
  Food: ['Food', 'Alimentação', 4], Activities: ['Activities', 'Passeios', 6], Other: ['Other', 'Outros', 5],
};
// Other names that may be in the sheet; on a trip, food includes restaurants.
const TRIP_ALIASES = { Grocery: 'Food', Groceries: 'Food', Restaurants: 'Food', Car: 'Transportation' };
const TRIP_ICONS = {
  Flights: ['M10.5 13.5L3 11l1.5-1.5 7 .5L16 5.5c1-1 2.6-1.4 3.3-.8.6.7.2 2.3-.8 3.3L14 12.5l.5 7L13 21z', 'M8 15l-3 3'],
  Lodging: ['M3 5v14', 'M3 16h18v3', 'M21 16v-3a3 3 0 0 0-3-3h-7v6', 'M7 12v.01'],
  Transportation: EXPENSE_ICONS.Transportation,
  Food: EXPENSE_ICONS.Restaurants,
  Activities: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M15.5 8.5l-2 5-5 2 2-5z'],
  Other: EXPENSE_ICONS.Other,
};
const TRIP_COLUMNS = ['Trip', 'Date', 'End', 'Budget'];
const YEAR_COLUMNS = ['Year', 'Budget'];
const ITEM_COLUMNS = ['Trip', 'Type', 'Item', 'Value', 'Person', 'Date', 'Individual'];
const tripTypeName = (type) => TRIP_TYPES[type][Language.current === 'pt' ? 1 : 0];
const tripIcon = (type) => strokes(TRIP_ICONS[type], 'expenseIcon c' + TRIP_TYPES[type][2]);
const tripMonth = (trip, options = { month: 'long', year: 'numeric' }) => monthName(trip.month, options);
// Days of the trip, counting the first and the last; null without an end date.
const tripDays = (trip) => (trip.end ? Math.round((trip.end - trip.date) / 864e5) + 1 : null);
const daysText = (n) => (n === 1 ? t('1 day') : t('{0} days', n));
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const tripItems = () => (state.trips?.trips || []).flatMap((v) => v.items);
const tripSpending = () => tripItems().map((i) => ({ type: TRIPS, item: '', amount: i.amount, person: i.person, individual: i.individual, date: i.date || i.trip.date, month: i.month, source: i, trip: i.trip }));
const shortDay = (date) => date.toLocaleDateString(Language.local(), { day: 'numeric', month: 'short' });

async function readTrips(token) {
  const range = (...tabs) => '/values:batchGet?' + new URLSearchParams([['valueRenderOption', 'UNFORMATTED_VALUE'], ...tabs.map((a) => ['ranges', "'" + a + "'"])]);
  const [trips, household] = await Promise.all([requestSheet(token, range('Trips', 'Items', 'Budgets'), {}, CONFIG.trips), requestSheet(token, range('Aggregate', 'Trips', 'Salaries'), {}, CONFIG.spending)]);
  return buildTrips(...[...trips.valueRanges, ...household.valueRanges].map((r) => r.values || []));
}

function buildTrips(tripRows, itemRows, yearRows, aggregate, averages, salaryRows) {
  const warnings = [];
  const shares = buildShares(aggregate, salaryRows, warnings);
  const filledIn = (columns) => (l) => columns.some((c) => cellText(l[c]));
  const rawOf = (l, columns) => Object.fromEntries(columns.map((c) => [c, l[c]]));
  let skipped = 0;
  const trips = readTab(tripRows, 'Trips', TRIP_COLUMNS, warnings).filter(filledIn(TRIP_COLUMNS)).flatMap((l) => {
    const date = dateFromSheet(l.Date);
    if (!date || !cellText(l.Trip)) { skipped++; return []; }
    const end = dateFromSheet(l.End);
    if (end && end < date) warnings.push(['The end date of {0} is before the start, so there is no cost per day.', cellText(l.Trip)]);
    return [{ name: cellText(l.Trip), date, end: end && end >= date ? end : null, month: monthOf(date), year: date.getFullYear(), budget: Math.max(0, cellNumber(l.Budget) || 0), items: [], row: l._row, raw: rawOf(l, TRIP_COLUMNS) }];
  }).sort((a, b) => a.date - b.date || a.row - b.row);
  if (skipped) warnings.push(['Trips with no name or date, left out: {0}', skipped]);
  let lost = 0;
  readTab(itemRows, 'Items', ITEM_COLUMNS, warnings).filter(filledIn(ITEM_COLUMNS)).forEach((l) => {
    const trip = trips.find((v) => sameName(v.name, cellText(l.Trip)));
    const amount = cellNumber(l.Value);
    if (!trip || amount === null) { lost++; return; }
    const type = Object.hasOwn(TRIP_ALIASES, cellText(l.Type)) ? TRIP_ALIASES[cellText(l.Type)] : cellText(l.Type);
    const date = dateFromSheet(l.Date);
    trip.items.push({ trip, month: monthOf(date || trip.date), type: Object.hasOwn(TRIP_TYPES, type) ? type : 'Other', item: cellText(l.Item), amount, person: cellText(l.Person), date,
      individual: /^yes$/i.test(cellText(l.Individual)), row: l._row, raw: rawOf(l, ITEM_COLUMNS) });
  });
  if (lost) warnings.push(['Trip expenses with no trip or value, left out: {0}', lost]);
  trips.forEach((v) => { v.total = sumAmounts(v.items); });
  const budgets = new Map(readTab(yearRows, 'Budgets', YEAR_COLUMNS, warnings).map((l) => [cellNumber(l.Year), cellNumber(l.Budget)]).filter(([year, v]) => Number.isInteger(year) && v > 0));
  // The spreadsheet needs permission to read the trips; until then the cell holds an error.
  if (shares.length && averages.slice(1, shares.length + 1).some((l) => cellNumber(l[1]) === null)) {
    warnings.push(['Trips are not in the average or the goal yet: the Trips tab of the spending sheet still needs access.']);
  }
  return { trips, shares, warnings, budgets };
}

// How much of an item is this person's, whoever paid it.
const itemShare = (i, person, shares) => i.amount * (i.individual ? Number(i.person === person.name) : shareIn(person, i.month, shares));
// The splits used in one category of a trip: expenses paid in different months can have different ones.
const tripRatios = (type, trip, shares) => { const items = trip.items.filter((i) => i.type === type && !i.individual); return [...new Set((items.length ? items : [trip]).map((i) => ratioIn(i.month, shares)))].join(', '); };
// What one person pays, of one type or of all; without a person, the whole amount.
const tripAmount = (trip, type, person, shares) => trip.items.filter((i) => !type || i.type === type).reduce((s, i) => s + (person ? itemShare(i, person, shares) : i.amount), 0);

// Reads the trips into the state. Only an expired access is an error for whoever called; the rest shows on the Trips screen.
async function fetchTrips(token) {
  try {
    const trips = await readTrips(token);
    state.tripsError = null;
    state.trips = trips;
  } catch (e) {
    if (e.status === 401) throw e;
    state.trips = null;
    state.tripsError = e.messageParts || [e.message];
  }
}

async function loadTrips(token = Login.token()) {
  if (!token) return load(); // no valid access: signs in again
  state.tripsError = null;
  const first = !state.trips;
  if (first) renderTrips();
  try {
    await fetchTrips(token);
  } catch {
    Login.forget();
    return askSignIn('Your access has expired. Sign in again.');
  }
  renderTrips();
  if (first) animateCharts('#trips');
}

function renderTrips() {
  const box = $('trips');
  const { trips: data, tripsError: error } = state;
  if (error) return box.replaceChildren(el('p', 'notice', t('Could not read the sheet') + '. ' + t(...error)));
  if (!data) return box.replaceChildren(el('p', 'sub', t('Loading the sheet')));
  const navAdd = document.querySelector('.navAdd');
  if (navAdd && state.screen === 'trips') navAdd.disabled = false;
  const top = [...data.warnings.map((a) => el('p', 'notice', t(...a))), ...(state.tripNotice ? [state.tripNotice] : [])];
  if (!data.trips.length) return box.replaceChildren(...top, el('p', 'sub', t('No trips yet.')), button(t('Add trip'), 'action', () => openTrip()));
  const trip = currentTrip();
  state.trip = trip.name;
  box.replaceChildren(...top, ...({ year: yearOfTrips, compare: compareTrips }[state.section.trips] || tripDetails)(data, trip));
}

// Opens the Trips screen on this trip.
function showTrip(trip) {
  state.trip = trip.name;
  state.tripType = null;
  state.section.trips = 'trip';
  $('screens').children[2].click();
}

// The chosen trip; at first, the next one, or the last if there is none ahead.
function currentTrip() {
  const { trips } = state.trips;
  const today = monthOf(new Date());
  return trips.find((v) => sameName(v.name, state.trip || '')) || trips.find((v) => v.month >= today) || trips[trips.length - 1];
}

// Bar split by type; `scale` is the value that fills the whole width.
function tripBar(trip, scale, person, shares) {
  const track = el('div', 'track');
  Object.keys(TRIP_TYPES).forEach((type) => {
    const v = tripAmount(trip, type, person, shares);
    if (v <= 0) return;
    const i = el('i', 'color c' + TRIP_TYPES[type][2]);
    i.style.width = share(v, scale) * 100 + '%';
    i.dataset.tip = tripTypeName(type) + '\n' + cadMoney(v);
    track.append(i);
  });
  return track;
}

function tripDetails({ trips, shares }, trip) {
  const k = trips.indexOf(trip);
  const arrow = (sign, label, to) => {
    const b = button(sign, 'arrow', () => { state.trip = to.name; state.tripNotice = state.tripType = null; state.openTripTypes.clear(); renderTrips(); animateCharts('#trips'); });
    b.setAttribute('aria-label', t(label));
    b.disabled = !to;
    return b;
  };
  const day = new Intl.DateTimeFormat(Language.local(), { day: 'numeric', month: 'long', year: 'numeric' }).formatRange(trip.date, trip.end || trip.date);
  const days = tripDays(trip);
  const heading = el('div', 'month', arrow('‹', 'Previous trip', trips[k - 1]), el('div', 'tripName', el('div', 'name', trip.name), el('div', 'sub', day)), arrow('›', 'Next trip', trips[k + 1]));
  const types = Object.keys(TRIP_TYPES).map((type) => ({ type, amount: tripAmount(trip, type), color: 'c' + TRIP_TYPES[type][2] })).filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount);
  const selected = types.find((p) => p.type === state.tripType);
  const open = (p) => {
    state.tripType = p === selected ? null : p.type;
    renderTrips();
    document.querySelector('#trips [data-share="' + p.type + '"]')?.focus({ preventScroll: true });
  };
  const summary = el('div', 'box tripSummary',
    ...(trip.budget ? [el('div', 'tripBudget ' + budgetTone(trip.total, trip.budget), row(t('Trip budget'), Math.floor(share(trip.total, trip.budget) * 100 + 1e-9) + '%', 'name'), budgetTrack(trip.total, trip.budget), budgetLine(trip.total, trip.budget))] : []),
    types.length ? el('div', 'donut withMarks', ...donutParts(types, selected, open, tripTypeName, tripIcon, t('Total'))) : el('p', 'sub', t('No expenses on this trip yet.')),
    el('div', 'tripPeople', ...shares.map((p) => row(p.name, cadMoney(tripAmount(trip, null, p, shares), 2), 'name')),
      ...(days ? [row(t('Cost per day') + ' · ' + daysText(days), cadMoney(trip.total / days, 2), 'perDay')] : [])),
    button(t('Edit trip'), 'action soft', () => openTrip(trip)));
  const list = el('div', 'box', ...Object.keys(TRIP_TYPES).map((type) => {
    const v = tripAmount(trip, type);
    const items = trip.items.filter((i) => i.type === type).sort((a, b) => (b.date || 0) - (a.date || 0) || b.row - a.row);
    const isOpen = state.openTripTypes.has(type);
    const i = el('i', 'color c' + TRIP_TYPES[type][2]);
    i.style.width = Math.max(0, Math.min(1, share(v, trip.total))) * 100 + '%';
    const header = button('', 'header', () => {
      if (!state.openTripTypes.delete(type)) state.openTripTypes.add(type);
      renderTrips();
      document.querySelector('#trips [data-type="' + type + '"]')?.focus({ preventScroll: true });
    });
    header.dataset.type = type;
    header.setAttribute('aria-expanded', isOpen);
    header.append(row(el('span', 'withIcon', tripIcon(type), el('span', '', tripTypeName(type))), cadMoney(v, 2), 'name'),
      ...(v > 0 ? [el('div', 'track', i)] : []),
      row(t('Split {0}', tripRatios(type, trip, shares)), v > 0 ? pct(share(v, trip.total)) : '', 'sub'));
    return el('div', 'group drawerGroup', header, ...(isOpen ? [el('div', 'items', ...items.map((g) => asButton(() => openItem(g), [row(g.item || tripTypeName(type), cadMoney(g.amount, 2)),
      el('div', 'sub', [...(g.date ? [shortDay(g.date)] : []), g.person || t('No payer'), ...(g.individual ? [t('Individual')] : [])].join(' · '))])),
      button('+ ' + t('Add expense'), 'item action addItem', () => openItem(null, type)))] : []));
  }));
  const back = button(t('Trips in {0}', trip.year), 'action backLink', () => { state.tripYear = trip.year; state.tripNotice = null; goToSection('year'); });
  return [back, el('div', 'twoColumns', el('div', '', el('div', 'monthBar', heading), summary), el('div', '', el('h2', '', t('Categories')), list))];
}

// ---- The year: every trip together, against the budget ----

const budgetText = (v) => fmt(v, Number.isInteger(v) ? 0 : 2);
const isAhead = (trip) => (trip.end || trip.date) >= new Date(new Date().toDateString());
// Same colors as the spending limit: orange from 80% of the budget, red above it.
const budgetTone = (spent, budget) => (spent > budget ? 'over' : spent >= budget * NEAR ? 'near' : 'within');
// The full bar is the budget of that trip, so a cheap trip is as easy to read as an expensive one.
function budgetTrack(spent, budget) {
  const fill = el('i');
  fill.style.width = Math.max(0, Math.min(1, share(spent, budget))) * 100 + '%';
  const track = el('div', 'track', fill);
  track.setAttribute('role', 'img');
  track.setAttribute('aria-label', t('{0}% of the budget of {1}', Math.floor(share(spent, budget) * 100 + 1e-9), cadMoney(budget)));
  return track;
}
const budgetLine = (spent, budget) => row(el('span', spent > budget ? 'down' : '', t(spent > budget ? '{0} over the budget' : '{0} remaining', cadMoney(Math.abs(budget - spent)))), t('Budget {0}', cadMoney(budget)), 'sub');

function whenText(trip) {
  const today = new Date(new Date().toDateString());
  const wait = Math.round((trip.date - today) / 864e5);
  const dates = new Intl.DateTimeFormat(Language.local(), { day: 'numeric', month: 'short' }).formatRange(trip.date, trip.end || trip.date);
  return [dates, ...(tripDays(trip) ? [daysText(tripDays(trip))] : []), ...(wait > 0 ? [wait === 1 ? t('tomorrow') : t('in {0} days', wait)] : isAhead(trip) ? [t('happening now')] : [])].join(' · ');
}

// With no amount for the year, the sum of the trips counts.
const yearBudget = (year, trips, budgets) => budgets.get(year) || trips.filter((v) => v.year === year).reduce((s, v) => s + v.budget, 0);

// The year on screen, the same one in Year and Compare, with the arrows to change it.
function yearPicker(trips, budgets) {
  const thisYear = new Date().getFullYear();
  const years = [...new Set([...trips.map((v) => v.year), ...budgets.keys(), thisYear])].sort();
  const year = years.includes(state.tripYear) ? state.tripYear : thisYear;
  const k = years.indexOf(year);
  const arrow = (sign, label, to) => {
    const b = button(sign, 'arrow', () => { state.tripYear = to; state.yearType = state.tripNotice = null; renderTrips(); animateCharts('#trips'); });
    b.setAttribute('aria-label', t(label));
    b.disabled = !to;
    return b;
  };
  const heading = el('div', 'month', arrow('‹', 'Previous year', years[k - 1]), el('div', 'tripName name', String(year)), arrow('›', 'Next year', years[k + 1]));
  return { year, bar: el('div', 'monthBar', heading) };
}

function yearOfTrips({ trips, shares, budgets }) {
  const { year, bar } = yearPicker(trips, budgets);
  const list = trips.filter((v) => v.year === year);
  const spent = sumAmounts(list.map((v) => ({ amount: v.total })));
  const budget = yearBudget(year, trips, budgets);
  // What is still free: each trip takes its budget, or what it already cost if that is more.
  const free = budget - list.reduce((s, v) => s + Math.max(v.budget, v.total), 0);

  const box = el('div', 'box block overview');
  if (budget) {
    box.classList.add(budgetTone(spent, budget));
    box.append(el('div', 'row headline', el('div', 'total', cadMoney(spent)), el('div', '', el('div', 'usage', Math.floor(share(spent, budget) * 100 + 1e-9) + '%'), el('div', 'sub', t('of the budget')))),
      budgetTrack(spent, budget), row(el('span', 'name' + (spent > budget ? ' down' : ''), t(spent > budget ? '{0} over the budget' : '{0} remaining', cadMoney(Math.abs(budget - spent)))), t('Budget {0}', cadMoney(budget))));
  } else box.append(el('div', 'total', cadMoney(spent)), el('p', 'sub', t('No budget for {0} yet.', year)));
  box.append(el('div', 'tripPeople', ...shares.map((p) => row(p.name, cadMoney(list.reduce((s, v) => s + tripAmount(v, null, p, shares), 0))))),
  button(t(budget ? 'Edit budget' : 'Set budget'), 'action soft', () => openBudget(year, list, budgets)));

  const cards = list.map((trip) => {
    const b = button('', 'header tappable ' + (trip.budget ? 'tripBudget ' + budgetTone(trip.total, trip.budget) : ''), () => { state.trip = trip.name; state.tripType = null; state.openTripTypes.clear(); goToSection('trip'); });
    b.append(row(trip.name, cadMoney(trip.total), 'name'), el('div', 'sub', whenText(trip)),
      ...(trip.budget ? [budgetTrack(trip.total, trip.budget), budgetLine(trip.total, trip.budget)] : [el('div', 'sub', t('No budget'))]));
    return el('div', 'group', b);
  });
  const freeRow = budget && list.length ? [el('div', 'group block', row(t(free < 0 ? 'Trips go over the year by' : 'Free for other trips'), cadMoney(Math.abs(free)), 'name' + (free < 0 ? ' down' : '')))] : [];

  const types = Object.keys(TRIP_TYPES).map((type) => ({ type, amount: list.reduce((s, v) => s + tripAmount(v, type), 0), color: 'c' + TRIP_TYPES[type][2] })).filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount);
  const selected = types.find((p) => p.type === state.yearType);
  const open = (p) => {
    state.yearType = p === selected ? null : p.type;
    renderTrips();
    document.querySelector('#trips [data-share="' + p.type + '"]')?.focus({ preventScroll: true });
  };
  return [el('div', 'twoColumns', el('div', '', bar, box,
    ...(types.length ? [el('h2', 'wideOnly', t('By category')), el('div', 'box donut withMarks wideOnly', ...donutParts(types, selected, open, tripTypeName, tripIcon, t('Total')))] : [])),
  el('div', '', el('h2', '', t('Trips')), list.length ? el('div', 'box', ...cards, ...freeRow) : el('p', 'sub', t('No trips in {0}.', year)),
    button('+ ' + t('Add trip'), 'action soft', () => openTrip()),
    ...(types.length ? [el('h2', 'narrowOnly', t('By category')), el('div', 'box donut withMarks narrowOnly', ...donutParts(types, selected, open, tripTypeName, tripIcon, t('Total')))] : [])))];
}

// Budget of the year and of each trip in one place, with what is left to share out always in sight.
function openBudget(year, list, budgets) {
  const money = (v) => { const e = textInput(v ? budgetText(v) : '', '0'); e.inputMode = 'decimal'; return e; };
  const before = budgets.get(year) || 0;
  const whole = money(before);
  const each = list.map((v) => money(v.budget));
  const valueOf = (e) => (/^\s*0*\s*$/.test(e.value) ? 0 : parseMoney(e.value)); // null when it is not an amount
  const status = el('div', 'budgetStatus');
  const save = el('button', 'signIn', t('Save'));
  let entry;
  const check = () => {
    const values = each.map(valueOf);
    const total = valueOf(whole);
    const invalid = [total, ...values].includes(null);
    const untouched = total === before && values.every((v, i) => v === list[i].budget);
    const sum = values.reduce((s, v, i) => s + Math.max(v || 0, list[i].total), 0); // same rule as the screen
    status.replaceChildren(row(t('Committed to the trips'), cadMoney(sum), 'sub'), ...(total ? [row(t(sum > total ? 'Over the year by' : 'Free for other trips'), cadMoney(Math.abs(total - sum)), 'name' + (sum > total ? ' down' : ''))] : [el('p', 'sub', t('With no amount for the year, the sum of the trips counts.'))]));
    save.disabled = invalid || untouched;
  };
  [whole, ...each].forEach((e) => { e.oninput = check; });
  tripDialog(t('Budget for {0}', year), (notice) => [el('div', 'grid', tripField(t('Whole year, in CAD'), whole, true)),
    ...(list.length ? [el('div', 'budgetList', ...list.map((v, i) => el('label', 'budgetRow', el('span', '', el('span', 'name', v.name), el('span', 'sub', v.total ? t('{0} spent', cadMoney(v.total)) : t('nothing spent yet'))), each[i])))] : []),
    status, notice, save],
  (token) => {
    entry = { total: valueOf(whole), changes: list.map((trip, i) => ({ trip, to: valueOf(each[i]) })).filter((c) => c.to !== c.trip.budget) };
    return saveBudgets(token, year, before, entry.total, entry.changes);
  },
  () => {
    state.tripYear = year;
    const { total, changes } = entry;
    notifyTrip(t('Budget for {0} saved.', year), () => {
      const now = changes.map(({ trip }) => ({ trip: state.trips.trips.find((v) => v.row === trip.row && v.name === trip.name), to: trip.budget }));
      if (now.some((c) => !c.trip)) throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
      return saveBudgets(tokenOrError(), year, total, before, now);
    });
  });
  check();
}

// Writes the year and the trips in one request, only if nothing else changed them since they were read. Zero leaves the budget empty.
async function saveBudgets(token, year, from, to, changes) {
  const [trips, years] = await Promise.all([prepareExpense(token, null, null, 'Trips'), prepareExpense(token, null, null, 'Budgets')]);
  const saved = years.rows.find((l) => cellNumber(l.Year) === year);
  const sameTrip = ({ trip }) => trips.rows.some((l) => l._row === trip.row && TRIP_COLUMNS.every((c) => l[c] === trip.raw[c]));
  if ((cellNumber(saved?.Budget) || 0) !== from || !changes.every(sameTrip)) {
    throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
  }
  const ofYear = to === from ? [] : saved ? cellUpdates(years, saved._row, saved, { ...saved, Budget: to || '' }, 'Budgets') : [appendRows(years, [{ Year: year, Budget: to }], 'Budgets')];
  await sendExpense(token, [...ofYear, ...changes.flatMap(({ trip, to: v }) => cellUpdates(trips, trip.row, trip.raw, { ...trip.raw, Budget: v || '' }, 'Trips'))], 'Trips');
}

// ---- Compare ----

// One column per year, by the date each trip starts; tapping it chooses the year of the list. People share the same scale, so they can be compared.
// The red mark is the budget of each year. For one person, it is their part of it, by the split of the salaries over that year:
// the average of its 12 months, since a salary may change and a trip may be paid at any time.
const yearShare = (person, year, shares) => Array.from({ length: 12 }, (_, i) => shareIn(person, year + '-' + String(i + 1).padStart(2, '0'), shares)).reduce((s, v) => s + v, 0) / 12;
function tripYears(trips, budgets, year, person, shares) {
  const totalOf = (y, p) => trips.filter((v) => v.year === y).reduce((s, v) => s + tripAmount(v, null, p, shares), 0);
  const budgetOf = (y, p) => yearBudget(y, trips, budgets) * (p ? yearShare(p, y, shares) : 1);
  const years = [...new Set([...trips.map((v) => v.year), ...budgets.keys(), year])].sort();
  const maximum = Math.max(...years.flatMap((y) => (person ? shares : [undefined]).flatMap((p) => [budgetOf(y, p), totalOf(y, p)])));
  const chart = columnChart('years', (top) => years.map((y) => {
    const amount = totalOf(y, person);
    const b = button('', 'column', () => {
      state.tripYear = y;
      state.yearType = state.tripNotice = null;
      renderTrips();
      document.querySelector('#trips [data-year="' + y + '"]')?.focus({ preventScroll: true });
    });
    const budget = budgetOf(y, person);
    const column = stem(amount, top);
    if (budget) {
      const mark = el('span', 'budgetMark');
      mark.style.bottom = budget / top * 100 + '%';
      column.append(mark);
    }
    b.append(column, el('span', 'sub', String(y)), el('span', 'yearAmount', cadMoney(amount)));
    b.dataset.year = y;
    b.dataset.tip = y + '\n' + cadMoney(amount) + (budget ? '\n' + t('Budget {0}', cadMoney(budget)) : '');
    b.setAttribute('aria-label', b.dataset.tip.replace(/\n/g, ', '));
    b.setAttribute('aria-pressed', y === year);
    return b;
  }), maximum);
  const budget = budgetOf(year, person);
  const label = person ? t('Their part of the {0} budget ({1})', year, pct(yearShare(person, year, shares), 0)) : t('Budget for {0}', year);
  return el('div', 'box block', chart, budget ? row(el('span', '', el('i', 'swatch limit'), label), cadMoney(budget), 'average') : el('p', 'sub', t('No budget for {0} yet.', year)));
}

// Every bar has the full width and shows how that trip was spent; the size of each trip is in the numbers and in the order.
function compareTrips({ trips, shares, budgets }) {
  const { year, bar } = yearPicker(trips, budgets);
  const list = trips.filter((v) => v.year === year);
  const person = shares.find((p) => p.name === state.tripPerson);
  const pills = (key, options, className) => el('div', 'options ' + className, ...options.map(([k, label]) => {
    const b = button(label, '', () => {
      state[key] = k;
      renderTrips();
      animateCharts('#trips');
      document.querySelector('#trips [data-' + (key === 'tripSort' ? 'sort' : 'person') + '="' + CSS.escape(k) + '"]')?.focus({ preventScroll: true });
    });
    b.dataset[key === 'tripSort' ? 'sort' : 'person'] = k;
    b.setAttribute('aria-pressed', (key === 'tripSort' ? state.tripSort : person?.name || '') === k);
    return b;
  }));
  const rows = list.map((trip) => { const total = tripAmount(trip, null, person, shares); return { trip, total, perDay: tripDays(trip) && total ? total / tripDays(trip) : null }; }).filter((v) => v.total > 0);
  const sorting = el('div', 'scroller', pills('tripSort', [['recent', t('Most recent')], ['cost', t('Highest cost')], ['perDay', t('Cost per day')]], 'periods'));
  const people = shares.length > 1 ? [pills('tripPerson', [['', t('Total')], ...shares.map((p) => [p.name, p.name])], 'periods')] : [];
  const layout = (...content) => [el('div', 'twoColumns', el('div', '', el('h2', '', t('Trips by year')), ...people, tripYears(trips, budgets, year, person, shares)), el('div', '', bar, ...content))];
  if (!list.length) return layout(el('p', 'sub', t('No trips in {0}.', year)));
  if (!rows.length) return layout(el('p', 'sub', t('No expenses on the trips yet.')));
  const order = { recent: (a, b) => b.trip.date - a.trip.date, cost: (a, b) => b.total - a.total, perDay: (a, b) => (b.perDay || 0) - (a.perDay || 0) }[state.tripSort];
  const timed = rows.filter((v) => v.perDay);
  const averageDay = timed.length ? timed.reduce((s, v) => s + v.total, 0) / timed.reduce((s, v) => s + tripDays(v.trip), 0) : null;
  const used = Object.keys(TRIP_TYPES).filter((type) => rows.some((v) => tripAmount(v.trip, type, person, shares) > 0));
  const byDay = state.tripSort === 'perDay';
  const cards = [...rows].sort(order).map(({ trip, total, perDay }) => {
    const b = button('', 'header tappable', () => { state.trip = trip.name; state.tripType = null; state.openTripTypes.clear(); goToSection('trip'); });
    const main = Object.keys(TRIP_TYPES).map((type) => [type, share(tripAmount(trip, type, person, shares), total)]).sort((a, c) => c[1] - a[1]).filter(([, v]) => v > 0).slice(0, 2);
    const day = perDay ? t('{0} per day', cadMoney(perDay)) : t('no end date');
    b.append(row(trip.name, byDay ? day : cadMoney(total), 'name'), row(tripMonth(trip, { month: 'short', year: 'numeric' }) + (tripDays(trip) ? ' · ' + daysText(tripDays(trip)) : ''), byDay ? cadMoney(total) : day, 'sub'),
      tripBar(trip, total, person, shares), el('div', 'sub', main.map(([type, v]) => tripTypeName(type) + ' ' + pct(v, 0)).join(' · ')));
    return el('div', 'group tripShare', b);
  });
  return layout(sorting,
    el('div', 'box', el('div', 'block', el('div', 'tripLegend sub', ...used.map((type) => el('span', '', el('i', 'dot c' + TRIP_TYPES[type][2]), tripTypeName(type))))), ...cards,
      ...(rows.length > 1 ? [el('div', 'group block', row(t('Average per trip'), cadMoney(rows.reduce((s, v) => s + v.total, 0) / rows.length)), ...(averageDay ? [row(t('Average per day'), cadMoney(averageDay))] : []))] : [])));
}

// Shows what was done, with the option to undo.
function notifyTrip(message, onUndo) {
  const text = el('span', 'sub', message);
  text.setAttribute('role', 'status');
  const undo = button(t('Undo'), 'action', async () => {
    undo.disabled = true;
    try {
      await onUndo();
      state.tripNotice = null;
      await loadTrips();
    } catch (e) {
      text.textContent = e.messageParts ? e.message : t('The connection failed. Tap Refresh to see the current state.');
      undo.disabled = false;
    }
  });
  state.tripNotice = el('div', 'saved', text, undo);
  renderTrips();
}

// Dialog shared by the forms below: `onSave` writes to the sheet, `reload` reads it again and `after` shows the result.
function tripDialog(title, content, onSave, after, reload = loadTrips) {
  const dialog = $('dialog');
  const close = button('×', 'close', () => dialog.close());
  close.setAttribute('aria-label', t('Close'));
  const notice = el('p', 'sub');
  notice.setAttribute('role', 'status');
  const form = el('form', 'entry', el('div', 'top', el('h2', '', title), close), ...content(notice));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const controls = [...form.elements].filter((x) => !x.disabled);
    controls.forEach((x) => { x.disabled = true; });
    notice.textContent = t('Saving to the sheet…');
    try {
      await onSave(tokenOrError());
    } catch (error) {
      controls.forEach((x) => { x.disabled = false; });
      notice.textContent = error.messageParts ? error.message : t('The connection failed. Tap Refresh to see the current state.');
      return;
    }
    dialog.close();
    state.tripNotice = null;
    await reload();
    if (state.trips) after();
  };
  dialog.replaceChildren(form);
  dialog.showModal();
  return form;
}

const tripField = (label, control, wide) => el('label', 'field sub' + (wide ? ' wide' : ''), el('span', '', label), control);
const selectOf = (options, value) => { const e = el('select', '', ...options.map(([v, label]) => new Option(label, v))); e.value = value; return e; };
function dateInput(value) {
  const e = el('input');
  e.type = 'date';
  e.value = value ? toDateInput(value) : '';
  return e;
}
function textInput(value, placeholder) {
  const e = el('input');
  e.autocomplete = 'off';
  e.placeholder = placeholder;
  e.value = value;
  return e;
}
const typeOptions = () => Object.keys(TRIP_TYPES).map((k) => [k, tripTypeName(k)]);
const splitHint = (month, individual, person) => t(individual ? '100% for {0}, outside the {1} split.' : 'Split {1}', person, ratioIn(month, state.trips.shares));

// One expense of a trip. Without `item`, adds a new one to the open trip, already in the category `type`.
function openItem(item, type) {
  const { trips, shares } = state.trips;
  if (!trips.length) return openTrip();
  const amount = textInput(item ? fmt(item.amount, 2) : '', fmt(25.9, 2));
  amount.inputMode = 'decimal';
  const name = textInput(item?.item || '', t('What was it?'));
  const trip = selectOf(trips.map((v) => [v.name, v.name]), currentTrip().name);
  const kind = selectOf([...(item || type ? [] : [['', t('Choose')]]), ...typeOptions()], item?.type || type || '');
  const me = (shares[CONFIG.portfolios.indexOf(portfolio)] || shares[0])?.name || '';
  const names = [...new Set([...shares.map((p) => p.name), ...(item?.person ? [item.person] : [])])];
  const person = selectOf([...names.map((p) => [p, p]), ['', t('Nobody yet')]], item ? item.person : me);
  const date = dateInput(item?.date || new Date());
  const individual = el('input');
  individual.type = 'checkbox';
  individual.checked = Boolean(item?.individual);
  const individualHint = el('span', 'sub');
  // Whatever was not touched stays exactly as it is in the sheet.
  const readForm = () => {
    const entry = { Trip: trip.value, Type: kind.value, Item: name.value.trim(), Value: parseMoney(amount.value), Person: person.value, Date: date.value ? toDateNumber(date.value) : '', Individual: individual.checked ? 'Yes' : '' };
    if (item) {
      if (sameName(entry.Trip, currentTrip().name)) entry.Trip = item.raw.Trip;
      if (entry.Type === item.type) entry.Type = item.raw.Type;
      if (entry.Value === Number(item.amount.toFixed(2))) entry.Value = item.raw.Value;
      if (item.date && date.value === toDateInput(item.date)) entry.Date = item.raw.Date;
      if (individual.checked === item.individual) entry.Individual = item.raw.Individual;
    }
    return entry;
  };
  const save = el('button', 'signIn', t(item ? 'Save' : 'Add expense'));
  const hint = el('p', 'sub');
  const check = () => {
    individual.disabled = !person.value;
    if (!person.value) individual.checked = false;
    const entry = readForm();
    hint.textContent = entry.Value === null ? t('Enter the amount, for example {0}', fmt(25.9, 2)) : !entry.Item ? t('Enter the description.')
      : !kind.value ? t('Choose the category.') : !date.value ? t('Choose the date.') : '';
    individualHint.textContent = !person.value ? t('With no payer, it stays out of the settlement.') : kind.value ? splitHint(date.value ? date.value.slice(0, 7) : monthOf(new Date()), individual.checked, person.value) : '';
    save.disabled = Boolean(hint.textContent || (item && ITEM_COLUMNS.every((c) => entry[c] === item.raw[c])));
  };
  amount.oninput = name.oninput = date.oninput = trip.onchange = kind.onchange = person.onchange = individual.onchange = check;
  let entry;
  const form = tripDialog(t(item ? 'Edit expense' : 'Add expense') + ' · ' + currentTrip().name, (notice) => [
    el('div', 'grid', tripField(t('Amount, in CAD'), amount), tripField(t('Date'), date), tripField(t('Description'), name, true), tripField(t('Category'), kind), tripField(t('Paid by'), person),
      ...(trips.length > 1 ? [tripField(t('Trip'), trip, true)] : []),
      el('label', 'toggleField wide', individual, el('span', '', el('span', '', t('Individual expense')), individualHint))),
    hint, notice, save, ...(item ? [button(t('Delete expense'), 'deleteButton', () => confirmDeleteItem(item, form))] : [])],
  (token) => {
    entry = readForm();
    return item ? updateExpense(token, item.row, item.raw, entry, 'Items') : insertExpense(token, entry, 'Items');
  },
  () => {
    const saved = tripItems().findLast((g) => (!item || g.row === item.row) && ITEM_COLUMNS.every((c) => g.raw[c] === entry[c]));
    if (!saved) return;
    state.trip = cellText(entry.Trip);
    state.openTripTypes.add(saved.type);
    if (state.section.trips !== 'trip') goToSection('trip');
    notifyTrip(t(item ? 'Expense updated: {0}.' : 'Expense added: {0}.', saved.item), () => (item
      ? updateExpense(tokenOrError(), saved.row, saved.raw, item.raw, 'Items') : deleteExpense(tokenOrError(), saved.row, saved.raw, 'Items')));
  });
  check();
  if (!item) amount.focus();
}

// Without `trip`, adds a new one.
function openTrip(trip) {
  const name = textInput(trip?.name || '', t('Where to?'));
  const date = dateInput(trip?.date || new Date());
  const end = dateInput(trip?.end);
  const budget = textInput(trip?.budget ? budgetText(trip.budget) : '', '0');
  budget.inputMode = 'decimal';
  const budgetBefore = budget.value;
  // A date that was not touched stays exactly as it is in the sheet.
  const dateOf = (input, before, raw) => (trip && input.value === (before ? toDateInput(before) : '') ? raw : input.value ? toDateNumber(input.value) : '');
  const readForm = () => ({ Trip: name.value.trim(), Date: dateOf(date, trip?.date, trip?.raw.Date), End: dateOf(end, trip?.end, trip?.raw.End),
    Budget: trip && budget.value === budgetBefore ? trip.raw.Budget : budget.value.trim() ? parseMoney(budget.value) : '' });
  const save = el('button', 'signIn', t(trip ? 'Save' : 'Add trip'));
  const hint = el('p', 'sub');
  const check = () => {
    const entry = readForm();
    end.min = date.value;
    hint.textContent = tripProblem(entry.Trip, date.value, trip) || (end.value && end.value < date.value ? t('The end date is before the start.') : '') || (budget.value.trim() && !(parseMoney(budget.value) >= 0) ? t('Check the budget.') : '');
    save.disabled = Boolean(hint.textContent || (trip && TRIP_COLUMNS.every((c) => entry[c] === trip.raw[c])));
  };
  name.oninput = date.oninput = end.oninput = budget.oninput = check;
  let entry;
  const form = tripDialog(t(trip ? 'Edit trip' : 'Add trip'), (notice) => [
    el('div', 'grid', tripField(t('Trip'), name, true), tripField(t('Start date'), date), tripField(t('End date'), end), tripField(t('Budget, in CAD (optional)'), budget, true)), hint, notice, save,
    ...(trip ? [button(t('Delete trip'), 'deleteButton', () => confirmDeleteTrip(trip, form))] : [])],
  (token) => {
    entry = readForm();
    return trip ? updateTrip(token, trip, entry) : insertExpense(token, entry, 'Trips');
  },
  () => {
    const saved = state.trips.trips.find((v) => sameName(v.name, entry.Trip));
    if (!saved) return;
    state.trip = saved.name;
    if (!trip) state.openTripTypes.clear();
    if (state.section.trips !== 'trip') goToSection('trip');
    notifyTrip(t(trip ? 'Trip updated: {0}.' : 'Trip added: {0}.', saved.name), async () => {
      if (!trip) return deleteTrip(tokenOrError(), saved);
      await updateTrip(tokenOrError(), saved, trip.raw);
      state.trip = trip.name;
    });
  });
  check();
  if (!trip) name.focus();
}

// The name links the items to the trip, so it cannot repeat.
function tripProblem(name, date, trip) {
  return !name ? t('Enter the name of the trip.') : state.trips.trips.some((v) => v !== trip && sameName(v.name, name)) ? t('There is already a trip with this name.') : !date ? t('Choose the date.') : '';
}

// Reads both tabs again and returns the rows of this trip's items, if they are still the ones on screen.
async function prepareTrip(token, trip) {
  const [trips, items] = await Promise.all([prepareExpense(token, trip.row, trip.raw, 'Trips'), prepareExpense(token, null, null, 'Items')]);
  const current = items.rows.filter((l) => sameName(cellText(l.Trip), trip.name));
  if (current.length !== trip.items.length || trip.items.some((i) => !current.some((l) => l._row === i.row && ITEM_COLUMNS.every((c) => l[c] === i.raw[c])))) {
    throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
  }
  return { trips, items };
}

// A new name goes to the items as well, in the same request.
async function updateTrip(token, trip, entry) {
  const { trips, items } = await prepareTrip(token, trip);
  await sendExpense(token, [...cellUpdates(trips, trip.row, trip.raw, entry, 'Trips'),
    ...trip.items.flatMap((i) => cellUpdates(items, i.row, i.raw, { ...i.raw, Trip: entry.Trip }, 'Items'))], 'Trips');
}

async function deleteTrip(token, trip) {
  const { trips, items } = await prepareTrip(token, trip);
  // From the bottom up, so the rows still to be removed stay in place.
  await sendExpense(token, [removeRow(trips.sheetId, trip.row), ...trip.items.map((i) => i.row).sort((a, b) => b - a).map((r) => removeRow(items.sheetId, r))], 'Trips');
}

async function restoreTrip(token, trip) {
  const [trips, items] = await Promise.all(['Trips', 'Items'].map((tab) => prepareExpense(token, null, null, tab)));
  await sendExpense(token, [appendRows(trips, [trip.raw], 'Trips'), ...(trip.items.length ? [appendRows(items, trip.items.map((i) => i.raw), 'Items')] : [])], 'Trips');
}

// Replaces the form with a question. Only the red button deletes; Cancel goes back to the form.
function confirmTripDelete(form, question, content, action, message, onUndo) {
  const dialog = $('dialog');
  const cancel = button(t('Cancel'), 'check', () => dialog.replaceChildren(form));
  const notice = el('p', 'sub');
  notice.setAttribute('role', 'status');
  const remove = button(t('Delete'), 'destructive', async () => {
    remove.disabled = cancel.disabled = true;
    notice.textContent = t('Deleting from the sheet…');
    try {
      await action(tokenOrError());
    } catch (error) {
      remove.disabled = cancel.disabled = false;
      notice.textContent = error.messageParts ? error.message : t('The connection failed. Tap Refresh to see the current state.');
      return;
    }
    dialog.close();
    state.tripNotice = null;
    await loadTrips();
    if (state.trips) notifyTrip(message, () => onUndo(tokenOrError()));
  });
  dialog.replaceChildren(el('div', 'entry', el('h2', 'question', question), ...content,
    el('p', 'sub deleteNotice', t('It will also be removed from the sheet.')), notice, el('div', 'buttons', cancel, remove)));
  cancel.focus();
}

const confirmDeleteItem = (item, form) => confirmTripDelete(form, t('Delete this expense?'),
  [el('div', 'name', row(item.item || tripTypeName(item.type), cadMoney(item.amount, 2))), el('div', 'sub', [tripTypeName(item.type), ...(item.person ? [item.person] : [])].join(' · '))],
  (token) => deleteExpense(token, item.row, item.raw, 'Items'), t('Expense deleted: {0}.', item.item), (token) => insertExpense(token, item.raw, 'Items'));

const confirmDeleteTrip = (trip, form) => confirmTripDelete(form, t('Delete this trip?'),
  [el('div', 'name', row(trip.name, cadMoney(trip.total, 2))), el('div', 'sub', tripMonth(trip) + ' · ' + t(trip.items.length === 1 ? '{0} entry' : '{0} entries', trip.items.length))],
  (token) => deleteTrip(token, trip), t('Trip deleted: {0}.', trip.name), async (token) => { await restoreTrip(token, trip); state.trip = trip.name; });

// ---- Moving an expense from the Spending screen to a trip ----

const NEW_TRIP = ' '; // not a possible name: names are trimmed
const TYPE_IN_TRIP = { Grocery: 'Food', Restaurants: 'Food', Transportation: 'Transportation' };

// Replaces the expense form. The payer, date and individual mark go along, so the settlement only changes if the split does.
function openMove(expense, form) {
  const { trips } = state.trips;
  const suggested = trips.find((v) => v.name === state.lastMove) || [...trips].sort((a, b) => Math.abs(a.date - expense.date) - Math.abs(b.date - expense.date))[0];
  const trip = selectOf([...[...trips].reverse().map((v) => [v.name, v.name + ' · ' + tripMonth(v, { month: 'short', year: 'numeric' })]), [NEW_TRIP, t('New trip…')]], suggested?.name || NEW_TRIP);
  const name = textInput('', t('Where to?'));
  const date = dateInput(expense.date);
  const newFields = [tripField(t('Name of the trip'), name), tripField(t('Start date'), date)];
  const kind = selectOf([['', t('Choose')], ...typeOptions()], TYPE_IN_TRIP[expense.type] || '');
  const hint = el('p', 'sub');
  const save = el('button', 'signIn', t('Move'));
  const check = () => {
    const isNew = trip.value === NEW_TRIP;
    newFields.forEach((f) => { f.hidden = !isNew; });
    const problem = (isNew && tripProblem(name.value.trim(), date.value)) || (!kind.value && t('Choose the category.'));
    hint.textContent = problem || splitHint(expense.month, expense.individual, expense.person);
    save.disabled = Boolean(problem);
  };
  trip.onchange = kind.onchange = name.oninput = date.oninput = check;
  let entry;
  tripDialog(t('Move to a trip'), (notice) => [
    el('div', 'name', row(expense.item || expenseTypeName(expense.type), cadMoney(expense.amount, 2))), el('div', 'sub', shortDay(expense.date) + ' · ' + expense.person),
    el('div', 'grid', tripField(t('Trip'), trip, true), ...newFields, tripField(t('Category'), kind, true)), hint, notice, save,
    button(t('Cancel'), 'action cancelMove', () => $('dialog').replaceChildren(form))],
  async (token) => {
    const isNew = trip.value === NEW_TRIP;
    entry = { Trip: isNew ? name.value.trim() : trip.value, Type: kind.value, Item: expense.item, Value: expense.amount, Person: expense.person, Date: toDateNumber(toDateInput(expense.date)), Individual: expense.individual ? 'Yes' : '' };
    await moveToTrip(token, expense, entry, isNew && { Trip: entry.Trip, Date: toDateNumber(date.value), End: '' });
  },
  () => {
    state.lastMove = state.trip = entry.Trip;
    state.openTripTypes = new Set([entry.Type]);
    notifyExpense(t('Moved to {0}: {1}.', entry.Trip, expense.item), async () => {
      const token = tokenOrError();
      await insertExpense(token, expense.raw);
      await removeItem(token, entry);
    });
  }, loadSpending);
  check();
}

// The two spreadsheets cannot be changed in one request: the copy comes first, so nothing is lost if the second step fails.
async function moveToTrip(token, expense, entry, newTrip) {
  await prepareExpense(token, expense.row, expense.raw);
  const [trips, items] = await Promise.all(['Trips', 'Items'].map((tab) => prepareExpense(token, null, null, tab)));
  if (newTrip ? trips.rows.some((l) => sameName(cellText(l.Trip), entry.Trip)) : !trips.rows.some((l) => sameName(cellText(l.Trip), entry.Trip))) {
    throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
  }
  await sendExpense(token, [...(newTrip ? [appendRows(trips, [newTrip], 'Trips')] : []), appendRows(items, [entry], 'Items')], 'Items');
  try {
    await deleteExpense(token, expense.row, expense.raw);
  } catch (e) {
    // Takes the copy back only if the expense is certainly still in Spending.
    try {
      await prepareExpense(token, expense.row, expense.raw);
      await removeItem(token, entry);
    } catch {
      throw errorT('The expense was copied to {0}, but it may still be in Spending too. Tap Refresh and, if it shows twice, delete one of them.', entry.Trip);
    }
    throw e;
  }
}

async function removeItem(token, entry) {
  const { rows } = await prepareExpense(token, null, null, 'Items');
  const row = rows.findLast((l) => ITEM_COLUMNS.every((c) => l[c] === entry[c]));
  if (!row) throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
  await deleteExpense(token, row._row, Object.fromEntries(ITEM_COLUMNS.map((c) => [c, row[c]])), 'Items');
}
