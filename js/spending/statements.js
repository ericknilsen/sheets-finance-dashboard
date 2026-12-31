// Card statements: reads the PDF on the device, shows every purchase for review, and adds the chosen ones to the Expenses tab.
// The file never leaves the browser. The category comes from earlier expenses at the same store; for the new ones, only their names
// go to a Google Apps Script of the owner (CONFIG.categories), which asks Gemini for a suggestion.
const PDFJS = 'js/vendor/pdfjs/'; // Mozilla's pdf.js, loaded only when a statement is opened
const MONTHS = { jan: 0, feb: 1, fev: 1, mar: 2, apr: 3, abr: 3, may: 4, mai: 4, jun: 5, jul: 6, aug: 7, ago: 7, sep: 8, set: 8, oct: 9, out: 9, nov: 10, dec: 11, dez: 11 };
const DAY = String.raw`(?:(?<name>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s?(?<day>\d{1,2})(?!\d)(?:,?\s(?<year>20\d\d))?|(?<day2>\d{1,2})[- ](?<name2>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[- ](?<year2>20\d\d)|(?<iso>20\d\d-\d\d-\d\d)|(?<a>\d{1,2})\/(?<b>\d{1,2})(?:\/(?<y>20\d\d|\d\d))?(?![\d\/]))`;
const STARTS_WITH_DAY = new RegExp('^' + DAY, 'i');
const AMOUNT = /^(?<open>\()?(?<minus>[-−–])?\s?(?:CA?D?)?\$?\s?(?<minus2>[-−–])?(?<n>\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})\)?\s?(?<after>[-−–]|CR)?$/i;
const PAYMENT = /payment\W*(thank|received)|thank you|paiement|^(online |automatic |auto )?payment\b/i;
// Interest charged by the bank: shown in the review, but unticked, since it is not a purchase.
const INTEREST = /^((purchases?|cash advances?|retail|balance transfers?)\s+)?interest\b/i;
// Figures of the statement's summary, which are not transactions.
const SUMMARY = /^(minimum payment|(new|previous|total|statement|account) balance|payment due|amount due|credit limit|available credit)\b/i;
// Categories that some banks print between the store and the amount.
const BANK_CATEGORIES = /\s+(Retail and Grocery|Restaurants?|Transportation|Home and Office Improvement|Hotel, Entertainment and Recreation|Professional and Financial Services|Health and Education|Personal and Household Expenses|Foreign Currency Transactions)$/i;

async function openPdf(file) {
  const pdfjs = await import(new URL(PDFJS + 'pdf.min.mjs', document.baseURI).href);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(PDFJS + 'pdf.worker.min.mjs', document.baseURI).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, disableFontFace: true });
  try {
    const pdf = await task.promise;
    const lines = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      lines.push(...pageLines((await page.getTextContent()).items, page.getViewport({ scale: 1 }).transform));
    }
    return lines;
  } catch (e) {
    throw errorT(e.name === 'PasswordException' ? '{0} is protected by a password. Save a copy without it and try again.' : 'Could not open {0}. Is it a PDF?', file.name);
  } finally { task.destroy(); }
}

// Each line as a list of cells: pieces of text on the same height, joined when they are close to each other.
// `view` places the text as the page is seen, since some files are saved sideways.
function pageLines(items, view) {
  const pieces = items.filter((i) => i.str?.trim()).map((i) => {
    const [left, bottom] = i.transform.slice(4);
    const x = view[0] * left + view[2] * bottom + view[4];
    return { text: i.str, x, y: -(view[1] * left + view[3] * bottom + view[5]), end: x + i.width, size: Math.abs(i.transform[3]) || i.height || 8 };
  });
  const lines = [];
  pieces.sort((a, b) => b.y - a.y || a.x - b.x).forEach((p) => {
    const line = lines.findLast((l) => Math.abs(l.y - p.y) < Math.min(3, p.size * 0.35));
    if (line) line.pieces.push(p); else lines.push({ y: p.y, pieces: [p] });
  });
  return lines.map(({ y, pieces: list }) => {
    const cells = [];
    const starts = [];
    let last;
    list.sort((a, b) => a.x - b.x).forEach((p) => {
      const gap = last ? p.x - last.end : Infinity;
      if (gap > p.size * 0.9) { cells.push(p.text); starts.push(p.x); }
      else cells[cells.length - 1] += (gap > p.size * 0.15 && !/\s$/.test(cells[cells.length - 1]) ? ' ' : '') + p.text;
      last = p;
    });
    // Where the line is on the page goes along, for names written on two lines.
    return Object.assign(cells.map((c) => c.replace(/\s+/g, ' ').trim()), { y, starts, size: last.size, page: lines });
  });
}

function dayParts(text) {
  const m = STARTS_WITH_DAY.exec(text);
  if (!m) return null;
  const g = m.groups;
  let year = g.year || g.year2 || g.y; let month; let day;
  if (g.iso) [year, month, day] = g.iso.split('-').map(Number);
  else if (g.name || g.name2) { month = MONTHS[(g.name || g.name2).toLowerCase()] + 1; day = Number(g.day || g.day2); }
  else if (Number(g.a) > 12) { month = Number(g.b); day = Number(g.a); } else { month = Number(g.a); day = Number(g.b); }
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
  year = year ? Number(year) + (Number(year) < 100 ? 2000 : 0) : null;
  return { year, month, day, rest: text.slice(m[0].length).trim() };
}

function amountOf(text) {
  const g = AMOUNT.exec(text)?.groups;
  return g ? Number(g.n.replace(/,/g, '')) * (g.open || g.minus || g.minus2 || g.after ? -1 : 1) : null;
}

// The latest full date printed on the statement, to find out the year of "DEC 14".
function statementDate(lines) {
  const limit = Date.now() + 60 * 864e5;
  const found = lines.flatMap((l) => [...l.join(' ').matchAll(new RegExp('\\b' + DAY, 'gi'))]).map((m) => dayParts(m[0])).filter((p) => p?.year).map((p) => new Date(p.year, p.month - 1, p.day)).filter((d) => d <= limit);
  return found.length ? new Date(Math.max(...found)) : new Date();
}

// Some banks write a long store name on two lines, one just above and the other just below the date and the amount.
function nameAround(lines, i, from, to) {
  const { y, size, page } = lines[i];
  return lines.slice(Math.max(0, i - 3), i + 4).filter((l) => l !== lines[i] && l.page === page && Math.abs(l.y - y) < size * 0.9 && !l.some((c) => dayParts(c)))
    .flatMap((l) => l.filter((c, k) => l.starts[k] > from && l.starts[k] < to && amountOf(c) === null)).join(' ');
}

// Lines that start with a date and have an amount. Numbers of card, account or reference are taken out of the store name.
function purchasesIn(lines) {
  const last = statementDate(lines);
  return lines.flatMap((cells, i) => {
    const start = cells.findIndex((c) => dayParts(c));
    // In a transaction the date comes first; after words, as in "Statement date", it belongs to the summary.
    if (start < 0 || cells.slice(0, start).some((c) => /\p{L}{2}/u.test(c))) return [];
    const when = dayParts(cells[start]);
    const rest = [when.rest, ...cells.slice(start + 1)].filter(Boolean);
    // The posting date, when there is one, comes right after.
    const posted = rest.length ? dayParts(rest[0]) : null;
    if (posted) rest.splice(0, 1, ...(posted.rest ? [posted.rest] : []));
    let k = rest.findIndex((c) => amountOf(c) !== null);
    if (k < 0) {
      // The amount may be glued to the end of the store name.
      k = rest.findIndex((c) => /\s\S*\d\.\d{2}\S*$/.test(c) && amountOf(c.slice(c.lastIndexOf(' ') + 1)) !== null);
      if (k < 0) return [];
      const cut = rest[k].lastIndexOf(' ');
      rest.splice(k, 1, rest[k].slice(0, cut), rest[k].slice(cut + 1));
      k++;
    }
    const amount = amountOf(rest[k]);
    const written = rest.slice(0, k).join(' ');
    const amountCell = cells.findIndex((c, n) => n > start && amountOf(c) !== null);
    const store = (/\p{L}{2}/u.test(written) || amountCell < 0 ? written : nameAround(lines, i, cells.starts[start], cells.starts[amountCell])).replace(/[*xX•]{4,}[\s-]*\d*/g, ' ').replace(/\b\d[\d -]{6,}\d\b/g, ' ').replace(BANK_CATEGORIES, '').replace(/^Purchase\s+/i, '').replace(/^[^\p{L}\d]+|[\s–-]+$/gu, '').replace(/\s+/g, ' ').trim();
    if (!amount || !/\p{L}{2}/u.test(store) || SUMMARY.test(store)) return [];
    let date = new Date(when.year || last.getFullYear(), when.month - 1, when.day);
    if (!when.year && date > last) date = new Date(last.getFullYear() - 1, when.month - 1, when.day);
    return [{ date, item: store, amount }];
  });
}

// Card machines print their own short code before the store: "SQ *STORE".
const storeKey = (name) => (name.toUpperCase().replace(/^([A-Z]{2,3}|PAYPAL)\s?\*\s?/, '').normalize('NFD').replace(/[^A-Z ]/g, ' ').match(/[A-Z]{2,}/g) || []).slice(0, 2).join(' ');
// The category used most often for the same store, also when it was typed with a short name ("Fizz"); null if it is new.
// Matching only the first word is less certain (a store may also have a restaurant), so there one category needs two thirds of the uses.
function knownType(name, spending) {
  const key = storeKey(name);
  const mostUsed = (match, part = 0) => {
    const uses = new Map();
    spending.filter((g) => storeKey(g.item) === match).forEach((g) => uses.set(g.type, (uses.get(g.type) || 0) + 1));
    const [type, times] = [...uses].sort((a, b) => b[1] - a[1])[0] || [null, 0];
    return times >= part * [...uses.values()].reduce((s, n) => s + n, 0) ? type : null;
  };
  return key ? mostUsed(key) || mostUsed(key.split(' ')[0], 2 / 3) : null;
}

// Asks for the category of each name. The sign-in goes along so that the script only answers to who can open the spreadsheet.
// Sent as plain text because Apps Script does not answer the browser's preliminary request.
async function suggestTypes(names, again = true) {
  const answer = await fetch(CONFIG.categories, { method: 'POST', body: JSON.stringify({ token: tokenOrError(), stores: names }), signal: AbortSignal.timeout(20000) });
  const { types } = await answer.json();
  if (!Array.isArray(types) || types.length !== names.length) {
    if (again) return suggestTypes(names, false); // an occasional failure usually works the second time
    throw new Error('no suggestions');
  }
  return new Map(names.map((name, i) => [name, Object.hasOwn(EXPENSE_TYPES, types[i]) ? types[i] : '']));
}

function openStatements() {
  const dialog = $('dialog');
  const { spending, shares } = state.spending;
  const close = button('×', 'close', () => dialog.close());
  close.setAttribute('aria-label', t('Close'));
  const person = el('select', '', ...shares.map((p) => new Option(p.name, p.name)));
  person.value = (shares[CONFIG.portfolios.indexOf(portfolio)] || shares[0])?.name || '';
  const input = el('input');
  Object.assign(input, { type: 'file', accept: 'application/pdf,.pdf', multiple: true });
  const status = el('p', 'sub');
  status.setAttribute('role', 'status');
  const read = async (files) => {
    if (!files.length) return;
    input.disabled = true;
    status.textContent = t('Reading on this device…');
    try {
      const found = [];
      for (const file of files) {
        const list = purchasesIn(await openPdf(file));
        if (!list.length) throw errorT('No purchases found in {0}. It must be the PDF downloaded from the bank, not a photo or a scan.', file.name);
        found.push(...list);
      }
      reviewStatements(found, person.value, openStatements);
    } catch (e) {
      status.textContent = e.messageParts ? e.message : t('Could not read the statement.');
      input.disabled = false;
      input.value = '';
    }
  };
  input.onchange = () => read([...input.files]);
  const drop = el('label', 'dropArea', strokes(['M12 16V4', 'M7 9l5-5 5 5', 'M4 16v4h16v-4']), el('span', 'name', t('Choose the PDFs')), el('span', 'sub', t('Credit card statements, several at once')), input);
  dialog.replaceChildren(el('div', 'entry', el('div', 'top', el('h2', '', t('Add card statements')), close),
    el('label', 'field sub', el('span', '', t('Whose card is it?')), person), drop,
    el('p', 'sub', t(CONFIG.categories ? 'The PDF is read on this device and is not sent anywhere. Only the names of new stores go to Gemini, to suggest the category.' : 'The PDF is read on this device and is not sent anywhere. You review every purchase before saving.')), status));
  if (!dialog.open) dialog.showModal();
}

// Adds expenses to trips, creating the new ones in the same request.
async function addToTrips(token, entries, newTrips) {
  const [trips, items] = await Promise.all(['Trips', 'Items'].map((tab) => prepareExpense(token, null, null, tab)));
  const exists = (name) => trips.rows.some((l) => sameName(cellText(l.Trip), name));
  const isNew = (name) => newTrips.some((v) => v.name === name);
  if (entries.some((e) => exists(e.Trip) === isNew(e.Trip))) throw errorT('The sheet has changed since it was last read. Nothing was saved: tap Refresh and try again.');
  await sendExpense(token, [...(newTrips.length ? [appendRows(trips, newTrips.map((v) => v.entry), 'Trips')] : []), appendRows(items, entries, 'Items')], 'Items');
}

// The purchases found, all ticked. What is probably not a new one waits unticked in a closed section, with the reason. Negative amounts are not expenses:
// they stay out of the list, but are named at the end so that a refund is never lost in silence.
function reviewStatements(found, person, back) {
  const dialog = $('dialog');
  const { spending, shares, canBeIndividual } = state.spending;
  const withIndividual = canBeIndividual && shares.length === 2;
  const known = [...spending, ...tripItems().filter((i) => i.date)];
  const seen = new Map();
  const dayOf = (p) => p.date.toLocaleDateString(Language.local(), { day: 'numeric', month: 'short' });
  const negatives = found.filter((p) => p.amount <= 0);
  const rows = found.filter((p) => p.amount > 0).sort((a, b) => a.date - b.date).map((p) => {
    // Two equal purchases on the same day are real; only as many as the sheet already has are repeated.
    const key = toDateInput(p.date) + '|' + p.amount;
    const inSheet = known.filter((g) => g.person === person && g.amount === p.amount && toDateInput(g.date) === toDateInput(p.date)).length;
    // Fixed expenses are entered on the first day of the month, before the statement arrives with the real date.
    const fixed = spending.some((g) => g.person === person && g.amount === p.amount && g.date.getDate() === 1 && g.month === monthOf(p.date) && storeKey(g.item).split(' ')[0] === storeKey(p.item).split(' ')[0]);
    seen.set(key, (seen.get(key) || 0) + 1);
    const reason = PAYMENT.test(p.item) ? 'Card payment' : INTEREST.test(p.item) ? 'Card interest' : seen.get(key) <= inSheet || fixed ? 'Already in the sheet' : '';
    return { ...p, reason, type: knownType(p.item, spending) };
  });
  const summary = el('p', 'name');
  summary.setAttribute('role', 'status');
  const ownSummary = el('p', 'sub');
  const tripSummary = el('p', 'sub');
  const asking = el('p', 'sub asking');
  asking.setAttribute('role', 'status');
  const status = el('p', 'sub');
  status.setAttribute('role', 'status');
  const save = button('', 'signIn', () => add());
  // Trips created here only go to the sheet together with the purchases.
  const newTrips = [];
  const list = rows.map((r) => {
    const tick = el('input');
    Object.assign(tick, { type: 'checkbox', checked: !r.reason });
    tick.setAttribute('aria-label', r.item + ', ' + cadMoney(r.amount, 2));
    // The phone's own list opens on tap; what is seen is the category with its icon.
    const type = el('select');
    type.setAttribute('aria-label', t('Category') + ', ' + r.item);
    const hint = el('span');
    const shown = el('span', 'shown');
    const category = el('span', 'chip category', shown, strokes(['M7 10l5 5 5-5'], 'arrow'), type);
    const individual = button(t('Individual'), 'chip', () => { individual.setAttribute('aria-pressed', individual.getAttribute('aria-pressed') !== 'true'); check(); });
    individual.prepend(strokes(['M12 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4.5 20.5c0-4 3.3-6 7.5-6s7.5 2 7.5 6']));
    individual.setAttribute('aria-pressed', 'false');
    individual.setAttribute('aria-label', t('Individual expense') + ', ' + r.item);
    const trip = el('select');
    trip.setAttribute('aria-label', t('Trip') + ', ' + r.item);
    const tripShown = el('span', 'shown');
    const tripChip = el('span', 'chip trip', tripShown, strokes(['M7 10l5 5 5-5'], 'arrow'), trip);
    const tripForm = el('div', 'newTrip');
    tripForm.hidden = true;
    const chips = el('div', 'chips', category, ...(withIndividual ? [individual] : []), ...(state.trips ? [tripChip] : []), tripForm);
    const box = el('div', 'purchase', el('label', '', tick, el('span', 'text', row(r.item, cadMoney(r.amount, 2), 'name'), el('span', 'sub', dayOf(r) + (r.reason ? ' · ' + t(r.reason) : ''), hint))), chips);
    tick.onchange = () => check();
    // One choice is enough for every purchase at the same new store.
    type.onchange = () => {
      const inTrip = Boolean(trip.value);
      list.filter((o) => o === purchase || (!o.typeChoice.value && Boolean(o.trip.value) === inTrip && storeKey(o.item) === storeKey(r.item))).forEach((o) => { o[inTrip ? 'tripType' : 'type'] = type.value; fillTypes(o); });
      check();
    };
    trip.onchange = () => {
      if (trip.value === NEW_TRIP) askNewTrip(purchase);
      else setTrip(purchase, trip.value);
    };
    const purchase = { ...r, tick, typeChoice: type, individual, category, shown, hint, chips, box, trip, tripChip, tripShown, tripForm, tripType: '' };
    fillTrips(purchase, '');
    fillTypes(purchase);
    return purchase;
  });
  // A trip has categories of its own.
  function fillTypes(r) {
    const value = (r.trip.value ? r.tripType : r.type) || '';
    r.typeChoice.replaceChildren(...[...(value ? [] : [['', t('Choose the category')]]), ...(r.trip.value ? typeOptions() : Object.keys(EXPENSE_TYPES).map((k) => [k, expenseTypeName(k)]))].map(([v, label]) => new Option(label, v)));
    r.typeChoice.value = value;
  }
  // The trips closest to the purchase come first.
  function fillTrips(r, value) {
    const trips = [...newTrips, ...(state.trips?.trips || [])].sort((a, b) => Math.abs(a.date - r.date) - Math.abs(b.date - r.date));
    r.trip.replaceChildren(...[['', t('Not from a trip')], [NEW_TRIP, t('New trip…')], ...trips.map((v) => [v.name, v.name + ' · ' + v.date.toLocaleDateString(Language.local(), { month: 'short', year: 'numeric' })])].map(([v, label]) => new Option(label, v)));
    r.trip.value = value;
  }
  function setTrip(r, name) {
    r.trip.value = name;
    r.tripForm.hidden = true;
    r.tripForm.replaceChildren();
    if (name && !r.tripType) r.tripType = TYPE_IN_TRIP[r.type] || '';
    fillTypes(r);
    check();
  }
  function askNewTrip(r) {
    const name = textInput('', t('Where to?'));
    const date = dateInput(r.date);
    const end = dateInput();
    const problem = el('p', 'sub');
    problem.setAttribute('role', 'status');
    const use = button(t('Use this trip'), 'check', () => {
      const trip = { name: name.value.trim(), date: new Date(date.value + 'T00:00'), entry: { Trip: name.value.trim(), Date: toDateNumber(date.value || '0-0-0'), End: end.value ? toDateNumber(end.value) : '' } };
      problem.textContent = tripProblem(trip.name, date.value) || (newTrips.some((v) => sameName(v.name, trip.name)) ? t('There is already a trip with this name.') : '') || (end.value && end.value < date.value ? t('The end date is before the start.') : '');
      if (problem.textContent) return;
      newTrips.push(trip);
      list.forEach((o) => { if (o !== r) fillTrips(o, o.trip.value); });
      fillTrips(r, trip.name);
      setTrip(r, trip.name);
      r.trip.focus();
    });
    r.tripForm.replaceChildren(el('div', 'grid', tripField(t('Name of the trip'), name, true), tripField(t('Start date'), date), tripField(t('End date (optional)'), end)), problem,
      el('div', 'buttons', button(t('Cancel'), 'action', () => setTrip(r, '')), use));
    r.tripForm.hidden = false;
    fillTypes(r);
    check();
    name.focus();
  }
  const isOwn = (r) => r.individual.getAttribute('aria-pressed') === 'true';
  const chosen = () => list.filter((r) => r.tick.checked && !r.saved);
  const check = () => {
    list.forEach((r) => {
      const type = r.typeChoice.value;
      r.box.classList.toggle('off', !r.tick.checked);
      r.chips.hidden = !r.tick.checked;
      r.category.classList.toggle('missing', !type);
      const trip = r.trip.value;
      r.hint.textContent = type && !trip && type === r.suggested ? ' · ' + t('suggested category') : '';
      r.shown.replaceChildren(...(type ? [trip ? tripIcon(type) : expenseIcon(type)] : []), el('span', '', type ? (trip ? tripTypeName(type) : expenseTypeName(type)) : t('Category')));
      r.tripChip.classList.toggle('chosen', Boolean(trip));
      r.tripShown.replaceChildren(strokes(NAV_ICONS.trips), el('span', '', trip === NEW_TRIP ? t('New trip…') : trip || t('Trip')));
    });
    const picked = chosen();
    const missing = picked.filter((r) => !r.typeChoice.value).length;
    const unfinished = picked.some((r) => r.trip.value === NEW_TRIP);
    const away = picked.filter((r) => r.trip.value && r.trip.value !== NEW_TRIP);
    summary.textContent = t(picked.length === 1 ? '{0} purchase, {1}' : '{0} purchases, {1}', picked.length, cadMoney(sumAmounts(picked), 2));
    const own = picked.filter(isOwn);
    tripSummary.textContent = away.length ? t('{0} on trips: it goes to the Trips screen', cadMoney(sumAmounts(away), 2)) : '';
    ownSummary.textContent = own.length ? t('{0} individual: 100% for {1}, outside the split', cadMoney(sumAmounts(own), 2), person) : withIndividual ? t('Tap Individual on what is only for {0}. The rest is split.', person) : '';
    status.textContent = unfinished ? t('Finish the new trip or cancel it.') : missing ? t(missing === 1 ? '{0} purchase still needs a category.' : '{0} purchases still need a category.', missing) : '';
    save.textContent = t(picked.length === 1 ? 'Add {0} expense' : 'Add {0} expenses', picked.length);
    save.disabled = !picked.length || missing > 0 || unfinished;
  };
  const add = async () => {
    const picked = chosen();
    const away = picked.filter((r) => r.trip.value);
    const home = picked.filter((r) => !r.trip.value);
    const items = away.map((r) => ({ Trip: r.trip.value, Type: r.typeChoice.value, Item: r.item, Value: r.amount, Person: person, Date: toDateNumber(toDateInput(r.date)), Individual: isOwn(r) ? 'Yes' : '' }));
    const entries = home.map((r) => ({ Type: r.typeChoice.value, Item: r.item, Value: r.amount, Person: person, Date: toDateNumber(toDateInput(r.date)), ...(canBeIndividual ? { [INDIVIDUAL]: isOwn(r) ? 'Yes' : '' } : {}) }));
    const controls = [save, ...list.flatMap((r) => [r.tick, r.typeChoice, r.individual, r.trip])].filter((c) => !c.disabled);
    controls.forEach((c) => { c.disabled = true; });
    status.textContent = t('Saving to the sheet…');
    try {
      const token = tokenOrError();
      // Trips are in another spreadsheet, so there are two requests. Both tabs are checked before anything is written.
      const household = home.length ? await prepareExpense(token) : null;
      if (away.length) {
        await addToTrips(token, items, newTrips.filter((v) => away.some((r) => r.trip.value === v.name)));
        away.forEach((r) => { r.saved = true; r.box.hidden = true; });
      }
      if (home.length) await sendExpense(token, [appendRows(household, entries, 'Expenses')], 'Expenses');
    } catch (e) {
      controls.forEach((c) => { c.disabled = false; });
      check();
      const tripsSaved = away.some((r) => r.saved);
      status.textContent = (tripsSaved ? t('The trip purchases were saved, the others were not.') + ' ' : '') + (e.messageParts ? e.message : t('The connection failed. Refresh and check whether the expenses were saved before trying again.'));
      return;
    }
    dialog.close();
    state.month = monthOf((home.at(-1) || picked.at(-1)).date);
    if (away.length) state.lastMove = state.trip = away.at(-1).trip.value;
    state.openTypes.clear();
    goToSection('month');
    await loadSpending();
    notifyExpense(t(picked.length === 1 ? '{0} expense added from the statement.' : '{0} expenses added from the statement.', picked.length) + (away.length ? ' ' + t('On trips: {0}.', away.length) : ''));
  };
  const close = button('×', 'close', () => dialog.close());
  close.setAttribute('aria-label', t('Close'));
  const leftOut = negatives.length ? [el('details', 'leftOut', el('summary', '', t(negatives.length === 1 ? '{0} payment or refund left out' : '{0} payments and refunds left out', negatives.length)),
    ...negatives.map((p) => row(dayOf(p) + ' · ' + p.item, cadMoney(p.amount, 2), 'sub')))] : [];
  // Fills only what is still empty: a choice made while waiting stays.
  const suggest = async () => {
    const names = [...new Set(chosen().filter((r) => !r.typeChoice.value).map((r) => r.item))].slice(0, 60);
    if (!CONFIG.categories || !names.length) return;
    asking.textContent = t('Suggesting the category of the new stores…');
    try {
      const types = await suggestTypes(names);
      if (list.some((r) => r.typeChoice.disabled)) return; // already saving
      list.filter((r) => !r.typeChoice.value && types.get(r.item)).forEach((r) => {
        r.suggested = r.type = types.get(r.item);
        if (r.trip.value && r.trip.value !== NEW_TRIP) r.tripType = TYPE_IN_TRIP[r.type] || '';
        fillTypes(r);
      });
      check();
      asking.textContent = t('Gemini suggested the category of the new stores. Check them before adding.');
    } catch {
      asking.textContent = t('Could not suggest the categories now. Choose them in the list.');
    }
  };
  const fresh = list.filter((r) => !r.reason);
  const repeated = list.filter((r) => r.reason);
  const setAside = repeated.length ? [el('details', 'leftOut', el('summary', '', t(repeated.some((r) => r.reason !== 'Already in the sheet') ? '{0} left unticked' : repeated.length === 1 ? '{0} purchase already in the sheet' : '{0} purchases already in the sheet', repeated.length)),
    ...repeated.map((r) => r.box))] : [];
  check();
  dialog.replaceChildren(el('div', 'entry', el('div', 'top', el('h2', '', t('Review the purchases of {0}', person)), close), summary, ownSummary, tripSummary, asking,
    el('div', 'purchases', ...(fresh.length ? fresh.map((r) => r.box) : [el('p', 'sub', t('Nothing new: every purchase is already in the sheet.'))])), ...setAside, ...leftOut, status, save, button(t('Choose another file'), 'action', back)));
  dialog.scrollTop = 0;
  suggest();
}
