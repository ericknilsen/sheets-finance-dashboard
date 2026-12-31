// Statements of the brokers: reads the PDFs on the device, compares the quantities with the spreadsheet and shows what differs.
// Nothing changes on its own: every difference starts unticked, and only the ticked ones are saved.
// Known files: Wealthsimple monthly statement, Interactive Brokers Activity Statement and MTM Summary, and the position statement of B3 (all Brazilian brokers).
const CRYPTO = /^(BTC|ETH|SOL|ADA|XRP|DOGE|LTC|DOT|AVAX)$/; // Wealthsimple sends a separate statement for these
const TITLE = {
  tab: 'Títulos', columns: ['Tipo', 'Título', 'Quantidade', 'Valor', 'Total', 'Classe', 'Broker'], verify: [1, 2, 6],
  row: (d, r) => [d.kind === 'cdb' ? 'Renda Fixa' : 'Tesouro Direto', d.name, d.quantity, d.price, f_(`=C${r}*D${r}`), d.index, d.institution],
};
const isFund = (i) => i.type === 'ETFs and crypto' && !CRYPTO.test(i.name);
const incomplete = (name) => errorT('Could not read every asset in {0}: the total does not match. Nothing was compared.', name);
const near = (a, b) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 1e-4);
const plainNumber = (s) => Number(s.replace(/,/g, ''));
const brazilianNumber = (s) => Number(s.replace(/\./g, '').replace(',', '.'));

// "Tesouro IPCA+ 2029" and "IPCA+2029" are the same, and so are "CDB - BANCO X S/A" and "CDB Banco X 1".
const titleKey = (name) => simplify(name).replace(/^(CDB.*\D) \d$/, '$1').replace(/[^A-Z0-9+]/g, '').replace(/TESOURO|DIRETO|APOSENTADORIAEXTRA/g, '').replace('COMJUROS', 'JUROS').replace(/^(CDB.*)SA$/, '$1');
const holdingKey = (i) => (i.type === 'Fixed income' ? titleKey(i.name) : simplify(i.name));

// A name that continues on the lines below, starting at the same point of the page.
const fullName = (first, lines, x) => [first, ...lines.filter((l) => Math.abs(l.starts[0] - x) < 1 && !/^(CAD|USD)$/.test(l[0])).map((l) => l[0])].join(' ');

function readWealthsimple(lines, file) {
  const text = lines.map((l) => l.join(' '));
  const title = text.find((l) => /^Order Execution Only .+ Account$/.test(l)) || '';
  const account = /TFSA|RRSP|LIRA|FHSA|RESP|RRIF|LIF/.exec(title)?.[0] || (/non-registered/i.test(title) ? 'Non-registered' : null);
  const period = text.map((l) => /20\d\d-\d\d-\d\d - (20\d\d)-(\d\d)-(\d\d)/.exec(l)).find(Boolean);
  const usd = Number(/\$1 USD = \$([\d.]+) CAD/.exec(text.join(' '))?.[1]);
  const figure = (label) => plainNumber(new RegExp('^' + label + ' \\$([\\d,.]+)').exec(text.find((l) => l.startsWith(label + ' $')) || '')?.[1] || 'x');
  const positions = [];
  let currency = 'CAD';
  // Symbol, total quantity, the parts kept and on loan, price and value.
  const asset = /(?:^|\s)([A-Z][A-Z0-9.]*) ([\d,]+\.\d{4}) [\d,]+\.\d{4} [\d,]+\.\d{4} \$([\d,.]+)(?: CAD| USD)? \$([\d,.]+)/;
  lines.forEach((l, i) => {
    if (/^US Equities/.test(l[0])) currency = 'USD';
    else if (/^Canadian Equities/.test(l[0])) currency = 'CAD';
    const m = asset.exec(text[i]);
    if (!m) return;
    positions.push({ kind: 'etf', name: m[1], description: fullName(l[0], lines.slice(i + 1, i + 2).filter((n) => !asset.test(n.join(' ')) && !/ Equities and /.test(n[0])), l.starts[0]), quantity: plainNumber(m[2]), step: 1e-4, currency, price: plainNumber(m[3]), value: plainNumber(m[4]), institution: 'Wealthsimple', account });
  });
  const total = positions.reduce((s, p) => s + p.value * (p.currency === 'USD' ? usd : 1), 0);
  if (!account || !period || !near(total, figure('Total Portfolio') - figure('Cash'))) throw incomplete(file);
  return { label: 'Wealthsimple · ' + account, date: new Date(period[1], period[2] - 1, period[3]), positions,
    covers: (i) => isFund(i) && i.institution === 'Wealthsimple' && i.account === account };
}

// The customer type tells the account; one that is not known is refused, so that it is never compared with the wrong account.
const IBKR_ACCOUNTS = [[/Tax.Free Savings/i, 'TFSA'], [/Retirement Savings/i, 'RRSP'], [/First Home/i, 'FHSA'], [/^(Individual|Joint)\b/i, 'Non-registered']];
const CURRENCY = /^(CAD|USD|EUR|GBP|CHF|AUD|JPY|HKD|MXN)$/;

function readInteractiveBrokers(lines, file) {
  const text = lines.map((l) => l.join(' '));
  const customer = (text.find((l) => l.startsWith('Customer Type ')) || '').replace('Customer Type ', '');
  const account = IBKR_ACCOUNTS.find(([pattern]) => pattern.test(customer))?.[1];
  const day = /([A-Z][a-z]+) (\d{1,2}), (20\d\d)$/.exec(text.find((l) => /^[A-Z][a-z]+ \d{1,2}, 20\d\d( - [A-Z][a-z]+ \d{1,2}, 20\d\d)?$/.test(l)) || '');
  const positions = text.includes('Open Positions') ? openPositions(lines, file) : text.includes('MTM Summary') ? summaryPositions(lines, file) : [];
  if (!day || !positions.length) throw errorT('Could not find the assets in {0}. For Interactive Brokers, use the Activity Statement or the MTM Summary.', file);
  if (!account) throw errorT('I do not know the account type in {0}: {1}. Nothing was compared.', file, customer || '?');
  return { label: 'IBKR · ' + account, date: new Date(day[3], MONTHS[day[1].slice(0, 3).toLowerCase()], day[2]),
    positions: positions.map((p) => ({ ...p, kind: 'etf', step: 10 ** -(p.written.split('.')[1] || '').length, quantity: plainNumber(p.written), institution: 'IBKR', account })),
    covers: (i) => isFund(i) && i.institution === 'IBKR' && i.account === account };
}

// Activity Statement: the Open Positions section, with a total for each currency. The names are in another section.
function openPositions(lines, file) {
  const positions = [];
  const start = lines.findIndex((l) => l[0] === 'Open Positions');
  const names = lines.findIndex((l) => l[0] === 'Financial Instrument Information');
  let currency = null;
  let sum = 0;
  for (const l of lines.slice(start + 1)) {
    if (l.length === 1 && CURRENCY.test(l[0])) currency = l[0];
    else if (l.length === 1 && !['Stocks', 'Open Positions'].includes(l[0])) break;
    else if (l[0] === 'Total') {
      if (!near(sum, plainNumber(l[2] || 'x'))) throw incomplete(file);
      sum = 0;
    }
    // Symbol, quantity, multiplier, price and total paid, price now and value.
    const m = /^([A-Z][A-Z0-9. ]*?) ([\d,.]+) 1 [\d,.]+ [\d,.]+ ([\d,.]+) ([\d,.]+) -?[\d,.]+/.exec(l.join(' '));
    if (!m || !currency) continue;
    const at = names < 0 ? -1 : lines.findIndex((n, k) => k > names && n[0] === m[1] && n.length > 3);
    const description = at < 0 ? '' : /^\d+$/.test(lines[at][1]) ? nameAround(lines, at, lines[at].starts[0], lines[at].starts[1]) : lines[at][1];
    positions.push({ name: m[1], description, written: m[2], currency, price: plainNumber(m[3]), value: plainNumber(m[4]) });
    sum += plainNumber(m[4]);
  }
  if (sum) throw incomplete(file); // the total never came
  return positions;
}

// MTM Summary: quantity, price and value, each before and now.
function summaryPositions(lines, file) {
  const start = lines.findIndex((l) => l.length === 1 && l[0] === 'Stocks');
  const end = lines.findIndex((l) => l[0] === 'Total Stocks');
  const positions = [];
  let currency = 'USD';
  lines.slice(start, end).forEach((l, k) => {
    if (l.length === 1 && CURRENCY.test(l[0])) { currency = l[0]; return; }
    // Eleven figures, the last five of profit. The trades below each asset have fewer.
    const figures = l.slice(1).join(' ').split(' ').filter((c, n, all) => all.slice(n).every((x) => /^(-|-?[\d,]*\.?\d+)$/.test(x)));
    if (!/^[A-Z][A-Z0-9. ]*$/.test(l[0]) || figures.length < 11) return;
    const [, quantity, , price, , value] = figures.slice(-11);
    if (!plainNumber(quantity)) return; // sold during the period
    const description = /\p{L}{2}/u.test(l[1]) ? l[1] : nameAround(lines, start + k, l.starts[0], l.starts[1]);
    positions.push({ name: l[0], description, written: quantity, currency, price: plainNumber(price), value: plainNumber(value) });
  });
  // The total mixes currencies when there is more than one.
  const oneCurrency = new Set(positions.map((p) => p.currency)).size < 2;
  if (start < 0 || end < start || (oneCurrency && !near(positions.reduce((s, p) => s + p.value, 0), plainNumber(lines[end][2])))) throw incomplete(file);
  return positions;
}

const B3_SECTIONS = [[/^A[çc][õo]es$/i, 'stock'], [/^ETF/, 'etf'], [/^FII/, 'fii'], [/^CDB/, 'cdb'], [/^Tesouro Direto/, 'treasury']];
const B3_TYPES = { stock: 'Stocks', etf: 'ETFs and crypto', fii: 'REITs', cdb: 'Fixed income', treasury: 'Fixed income' };

function readB3(lines, file) {
  const text = lines.map((l) => l.join(' '));
  const day = /^Data: (\d\d)\/(\d\d)\/(20\d\d)/.exec(text.find((l) => /^Data: \d/.test(l)) || '');
  const everything = ['Tipo de Investimento', 'Instituição', 'Marcações'].every((f) => text.some((l) => l.startsWith(f + ': Todos')));
  const known = [...new Set(state.data.items.map((i) => i.institution))].sort((a, b) => b.length - a.length);
  const institutionIn = (s) => (/^NU\s?INVEST/.test(s) ? 'Nubank' : /^XP\s?INVEST/.test(s) ? 'XP' : known.find((n) => simplify(s).startsWith(simplify(n))) || s.replace(/\s*(INVESTIMENTOS|CORRETORA|CCTVM|CTVM|DTVM|S\.A).*$/, ''));
  const positions = [];
  const skipped = new Set();
  let section = null;
  let sum = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // A heading is a lone text right above the names of the columns.
    if (l.length === 1 && /^\p{L}{3}/u.test(l[0]) && l[0] !== 'Total' && lines.slice(i + 1, i + 3).some((n) => n[0] === 'Produto')) {
      const kind = B3_SECTIONS.find(([pattern]) => pattern.test(l[0]))?.[1] || null;
      if (!section || section.name !== l[0]) { section = { name: l[0], kind }; sum = 0; }
      if (!kind) skipped.add(l[0]);
      continue;
    }
    if (!section?.kind) continue;
    if (l[0] === 'Total') {
      if (!near(sum, brazilianNumber((text[i + 1] || '').replace('R$', '').trim()))) throw incomplete(file);
      section = null;
      continue;
    }
    const start = section.kind === 'cdb' ? /^CDB/ : section.kind === 'treasury' ? /^Tesouro/ : /^([A-Z]{4}\d{1,2})\s?-/;
    if (!start.test(l[0])) continue;
    // Each asset takes one to three lines, up to the next one.
    const next = lines.slice(i + 1).findIndex((n) => start.test(n[0]) || /^(Total|Extrato de Posi|A valoriza)/.test(n[0]));
    const record = lines.slice(i, next < 0 ? i + 4 : i + 1 + next);
    const quantity = record.flat().find((c) => /^(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(c));
    const value = brazilianNumber(record.flat().join(' ').match(/\d{1,3}(?:\.\d{3})*,\d{2}(?!\d)/g)?.at(-1) || 'x');
    if (!quantity || !value) throw incomplete(file);
    sum += value;
    const written = fullName(l[0], record.slice(1), l.starts[0]);
    const n = brazilianNumber(quantity);
    const maturity = record.flat().find((c) => /^\d\d\/\d\d\/20\d\d$/.test(c));
    positions.push({ kind: section.kind, name: start.exec(l[0])[1] || written, description: written.replace(/^[A-Z]{4}\d{1,2}\s?-\s?/, ''), maturity,
      quantity: n, step: quantity.includes(',') ? 0.01 : 1, currency: 'BRL', price: value / n, value, institution: institutionIn(l[1] || ''), account: 'Brazil' });
  }
  if (!day || !positions.length) throw errorT('Could not find the assets in {0}.', file);
  const institutions = new Set(positions.map((p) => p.institution));
  const types = new Set(positions.map((p) => B3_TYPES[p.kind]));
  // With a filter on, what is missing from the statement may just have been left out of it.
  return { label: 'B3 · ' + [...institutions].join(', '), date: new Date(day[3], day[2] - 1, day[1]), positions, skipped: [...skipped],
    covers: (i) => everything && i.country === 'Brazil' && i.quantity !== null && institutions.has(i.institution) && types.has(i.type) };
}

function readHoldings(lines, file) {
  const text = lines.map((l) => l.join(' ')).join('\n');
  if (/^Extrato de Posição$/m.test(text)) return readB3(lines, file);
  if (/^Order Execution Only .+ Account$/m.test(text)) return readWealthsimple(lines, file);
  if (/Interactive Brokers/.test(text)) return readInteractiveBrokers(lines, file);
  throw errorT('I do not know the format of {0}. It works with Wealthsimple, Interactive Brokers and B3 statements.', file);
}

// What differs between a statement and the sheet: { kind: 'change' | 'new' | 'gone', ... }, and how many are the same.
function compareHoldings({ positions, covers }) {
  const differences = [];
  let same = 0;
  const free = new Set(state.data.items.filter((i) => i.source && i.quantity !== null));
  const byValue = (a, b) => (b.value ?? 0) - (a.value ?? 0);
  [...positions].sort(byValue).forEach((p) => {
    const key = p.kind === 'cdb' || p.kind === 'treasury' ? titleKey(p.name) : simplify(p.name);
    const found = [...free].filter((i) => holdingKey(i) === key && i.institution === p.institution && i.account === p.account && i.currency === p.currency)
      .sort((a, b) => (b.cad || 0) - (a.cad || 0))[0];
    if (!found) { differences.push({ kind: 'new', position: p }); return; }
    free.delete(found);
    // A CDB is one unit in the sheet, with its value typed by hand.
    const cdb = p.kind === 'cdb' && found.unit && found.quantity > 0;
    const from = cdb ? found.unit.value : found.quantity;
    const to = cdb ? Number((p.value / found.quantity).toFixed(2)) : p.quantity;
    if (p.kind === 'cdb' && !cdb) return;
    if (Math.abs(from - to) < (cdb ? 0.005 : p.step / 2 + 1e-9)) same++;
    else differences.push({ kind: 'change', item: found, position: p, source: cdb ? found.unit.source : found.source, from, to, isValue: cdb });
  });
  free.forEach((i) => { if (covers(i) && i.quantity > 0) differences.push({ kind: 'gone', item: i, source: i.source, from: i.quantity, to: 0 }); });
  return { differences, same };
}

// The class most likely to fit an ETF that is not in the sheet yet, by its name. It can be changed before saving.
function guessClass(name) {
  const guess = [[/savings|money market/i, 'Cash'], [/bond|treasury|t-bill/i, 'Bond'], [/gold|silver|bitcoin|ether/i, 'Stores of Value'],
    [/emerging|ibov|ibrx|brasil|brazil/i, 'Emerging'], [/s&p|\bu\.?s\.?\b|nasdaq|total stock m|morningstar|mrngst/i, 'U.S.'], [/world|global|all-equity/i, 'Global'], [/developed|canada|europe|eafe/i, 'Developed (ex-US)']].find(([pattern]) => pattern.test(name))?.[1];
  return classNames().includes(guess) ? guess : '';
}
// Classes of the Aggregate tab, or the usual ones while it is empty.
function classNames() {
  const names = state.data.goals.map((g) => g.assetClass).filter((c) => c !== 'Group Retirement');
  return names.length ? names : ['U.S.', 'Global', 'Developed (ex-US)', 'Emerging', 'Bond', 'Stores of Value', 'Cash'];
}

function openHoldingStatements() {
  const dialog = $('dialog');
  const close = button('×', 'close', () => dialog.close());
  close.setAttribute('aria-label', t('Close'));
  const input = el('input');
  Object.assign(input, { type: 'file', accept: 'application/pdf,.pdf', multiple: true });
  const status = el('p', 'sub');
  status.setAttribute('role', 'status');
  input.onchange = async () => {
    const files = [...input.files];
    if (!files.length) return;
    input.disabled = true;
    status.textContent = t('Reading on this device…');
    try {
      const latest = new Map(); // of two statements of the same account, the newer one counts
      for (const file of files) {
        const statement = readHoldings(await openPdf(file), file.name);
        if (!latest.has(statement.label) || latest.get(statement.label).date < statement.date) latest.set(statement.label, statement);
      }
      if (dialog.open) reviewHoldings([...latest.values()]);
    } catch (e) {
      status.textContent = e.messageParts ? e.message : t('Could not read the statement.');
      input.disabled = false;
      input.value = '';
    }
  };
  dialog.replaceChildren(el('div', 'entry', el('div', 'top', el('h2', '', t('Import statements')), close),
    el('label', 'dropArea', strokes(['M12 16V4', 'M7 9l5-5 5 5', 'M4 16v4h16v-4']), el('span', 'name', t('Choose the PDFs')), el('span', 'sub', t('Wealthsimple, Interactive Brokers and B3, several at once')), input),
    el('p', 'sub', t('The PDF is read on this device and is not sent anywhere. You choose what changes in the sheet.')), status));
  if (!dialog.open) dialog.showModal();
}

function reviewHoldings(statements) {
  const dialog = $('dialog');
  const { items } = state.data;
  const status = el('p', 'sub');
  status.setAttribute('role', 'status');
  const all = [];
  const save = button('', 'signIn', () => apply());
  const chosen = () => all.filter((d) => d.tick.checked);
  const missingClass = (d) => d.assetClass && !d.assetClass.value;
  const check = () => {
    all.forEach((d) => { d.box.classList.toggle('off', !d.tick.checked); if (d.fields) d.fields.hidden = !d.tick.checked; });
    const picked = chosen();
    const wrong = picked.find((d) => missingClass(d) || (d.mer?.value.trim() && parseQuantity(d.mer.value) === null));
    status.textContent = wrong ? wrong.title + ': ' + t(missingClass(wrong) ? 'Choose the class.' : 'Enter the MER as a number.') : '';
    save.textContent = t(picked.length === 1 ? 'Apply {0} change' : 'Apply {0} changes', picked.length);
    save.disabled = !picked.length || Boolean(wrong);
  };

  const line = (d) => {
    const { position: p, item } = d;
    const show = (n) => (d.isValue ? money(n, 'BRL', 2) : qty(n));
    const title = d.title = p && d.kind === 'new' ? newName(p) + (d.number ? ' ' + d.number : '') : item.name;
    const about = d.kind === 'new' ? [p.institution, p.account === 'Brazil' ? '' : p.account, p.maturity ? t('matures {0}', p.maturity) : p.kind === 'treasury' || p.kind === 'cdb' ? '' : p.description].filter(Boolean).join(' · ')
      : (d.to > d.from ? '+' : '−') + show(Math.abs(Number((d.to - d.from).toFixed(8)))) + ' · ' + term(item.description) + (item.country === 'Brazil' ? ' · ' + item.institution : '');
    const right = d.kind === 'new' ? show(p.quantity) : show(d.from) + ' → ' + show(d.to);
    const tick = d.tick = el('input');
    tick.type = 'checkbox';
    tick.setAttribute('aria-label', title + ', ' + right);
    tick.onchange = check;
    d.box = el('div', 'purchase', el('label', '', tick, el('span', 'text', row(title, right, 'name'), el('span', 'sub', about))));
    if (d.kind === 'new' && p.kind === 'etf') {
      const held = items.find((i) => i.type === 'ETFs and crypto' && simplify(i.name) === simplify(p.name));
      d.held = held;
      d.assetClass = el('select', '', new Option(t('Choose'), ''), ...classNames().map((c) => new Option(term(c), c)));
      d.assetClass.value = held?.assetClass || guessClass(p.description);
      d.mer = el('input');
      Object.assign(d.mer, { inputMode: 'decimal', autocomplete: 'off', placeholder: fmt(0.2, 2) });
      if (typeof held?.mer === 'number') d.mer.value = held.mer.toLocaleString(Language.local(), { maximumFractionDigits: 4 });
      // One answer is enough for the same asset in several accounts.
      const share = (key) => () => { all.filter((o) => o[key] && o.position.name === p.name).forEach((o) => { o[key].value = d[key].value; }); check(); };
      d.assetClass.onchange = share('assetClass');
      d.mer.oninput = share('mer');
      d.fields = el('div', 'grid', el('label', 'field sub', el('span', '', t('Class')), d.assetClass), el('label', 'field sub', el('span', '', t('MER, in % (optional)')), d.mer));
      d.box.append(d.fields);
    }
    all.push(d);
    return d.box;
  };

  const sections = statements.sort((a, b) => b.date - a.date).map((s) => {
    const { differences, same } = compareHoldings(s);
    // Two CDBs of the same bank are told apart by a number.
    differences.filter((d) => d.kind === 'new' && d.position.kind === 'cdb').forEach((d, k, cdbs) => {
      const alike = cdbs.filter((o) => titleKey(o.position.name) === titleKey(d.position.name));
      if (alike.length > 1) d.number = alike.indexOf(d) + 1;
    });
    const days = Math.floor((Date.now() - s.date) / 864e5);
    const groups = [['change', 'Different quantity or value'], ['new', 'New: in the statement, not in the sheet'], ['gone', 'In the sheet, not in the statement']].flatMap(([kind, label]) => {
      const list = differences.filter((d) => d.kind === kind);
      if (!list.length) return [];
      const boxes = list.map(line);
      const every = button(t('Tick all'), 'action', () => { const on = list.some((d) => !d.tick.checked); list.forEach((d) => { d.tick.checked = on; }); check(); });
      return [el('div', 'differences', el('div', 'row', el('span', 'name', t(label)), ...(list.length > 1 ? [every] : [])),
        ...(kind === 'gone' ? [el('p', 'sub', t('Ticking sets the quantity to zero. The row stays in the sheet.'))] : []), ...boxes)];
    });
    return el('section', 'statement', el('h3', '', s.label),
      el('p', 'sub', t('Statement of {0}', s.date.toLocaleDateString(Language.local(), { day: 'numeric', month: 'long', year: 'numeric' })) + (same ? ' · ' + t(same === 1 ? '{0} asset is the same' : '{0} assets are the same', same) : '')),
      ...(days > 5 && differences.length ? [el('p', 'notice', t('This statement is {0} days old. What you bought or sold since then also shows as a difference, and applying it could undo what you already recorded.', days))] : []),
      ...(s.skipped?.length ? [el('p', 'sub', t('Not compared: {0}.', s.skipped.join(', ')))] : []),
      ...(groups.length ? groups : [el('p', 'name', t('Everything matches.'))]));
  });

  const apply = async () => {
    const picked = chosen();
    const controls = [save, ...all.flatMap((d) => [d.tick, d.assetClass, d.mer])].filter((c) => c && !c.disabled);
    controls.forEach((c) => { c.disabled = true; });
    status.textContent = t('Saving to the sheet…');
    const changes = picked.filter((d) => d.kind !== 'new').map(({ source, from, to }) => ({ source, from, to }));
    try {
      if (changes.length) await saveQuantities(tokenOrError(), changes);
    } catch (e) {
      controls.forEach((c) => { c.disabled = false; });
      check();
      status.textContent = e.messageParts ? e.message : t('The connection failed. Refresh and check the sheet before trying again.');
      return;
    }
    const { inserted, failed } = await insertNew(picked.filter((d) => d.kind === 'new'), status);
    dialog.close();
    await load();
    // The price of a new asset can take a few seconds to appear in the sheet.
    const ready = () => inserted.every(({ type, row, values }) => values.every((_, k) => state.data.items.some((i) => i.source?.tab === type.tab && i.source.row === row + k && i.cad)));
    for (let i = 0; i < 3 && !ready(); i++) { await wait(1500); await load(); }
    showApplied(changes, inserted, failed);
  };

  const close = button('×', 'close', () => dialog.close());
  close.setAttribute('aria-label', t('Close'));
  check();
  const fresh = all.filter((d) => d.kind === 'new');
  const everyNew = button(t('Tick every new asset'), 'action soft addStatements', () => { fresh.forEach((d) => { d.tick.checked = true; }); check(); });
  dialog.replaceChildren(el('div', 'entry', el('div', 'top', el('h2', '', t('Statements and the sheet')), close), ...(statements.length > 1 && fresh.length > 1 ? [everyNew] : []), ...sections, status, ...(all.length ? [save] : []),
    button(t('Choose another file'), 'action', openHoldingStatements)));
  dialog.scrollTop = 0;
}

// The name the asset will have in the sheet, in the way the others are written.
function newName(p) {
  if (p.kind === 'treasury') return p.name.replace(/^Tesouro\s*/i, '').replace(/\bcom\s+/i, '').replace(/\s*Aposentadoria Extra/i, '').replace(/^IPCA\+\s+(?=\d)/, 'IPCA+');
  return p.kind === 'cdb' ? p.name.replace(/^CDB\s*-\s*/, 'CDB ').replace(/\s*S[./]?\s?A\.?$/, '') : p.name;
}

// Google accepts a limited number of requests per minute; a first import can go over it.
async function patiently(status, action) {
  for (let attempt = 0; ; attempt++) {
    try { return await action(); } catch (e) {
      if (e.status !== 429 || attempt === 3) throw e;
      status.textContent = t('Google asked for a pause. Continuing in half a minute…');
      await wait(30000);
    }
  }
}

// What goes in the row of a new asset. The price comes from Google and must be close to the one in the statement: the same ticker may be another company elsewhere.
async function newRow({ position: p, title, assetClass, mer, held }, prices, status) {
  const common = { quantity: p.quantity, institution: p.institution };
  if (p.kind === 'treasury') return [TITLE, { ...common, kind: p.kind, name: title, price: Number(p.price.toFixed(2)), index: /SELIC/i.test(title) ? 'SELIC' : /PREFIX/i.test(title) ? 'PREFIXADO' : 'IPCA' }];
  if (p.kind === 'cdb') return [TITLE, { ...common, kind: p.kind, name: title, quantity: 1, price: p.value, index: '' }];
  const type = HOLDING_TYPES[p.kind];
  for (const ticker of p.currency === 'CAD' ? ['TSE:' + p.name, p.name] : [p.name]) {
    const symbol = type.symbol(ticker);
    if (!prices.has(symbol)) prices.set(symbol, await patiently(status, () => { status.textContent = t('Checking the price of {0}…', title); return lookUpPrice(tokenOrError(), symbol); }));
    const found = prices.get(symbol);
    if (!found || (found.currency && found.currency !== p.currency) || Math.abs(found.price / p.price - 1) > 0.4) continue;
    return [type, { ...common, ticker, currency: p.currency, account: p.account === 'Brazil' ? '' : p.account,
      description: held?.description || found.name || p.description, assetClass: assetClass?.value, mer: mer?.value.trim() ? parseQuantity(mer.value) : '' }];
  }
  throw errorT('Google found no matching price. Add it in the sheet.');
}

// Adds the new assets, all those of a tab in one request. Returns what was saved and what was not, with the reason.
async function insertNew(list, status) {
  const inserted = [];
  const failed = [];
  const fail = (d, e) => failed.push(d.title + ': ' + (e.messageParts ? e.message : t('the connection failed, check the sheet.')));
  const prices = new Map(); // the same asset may be in several accounts
  const tabs = new Map();
  for (const d of list) {
    try {
      const [type, data] = await newRow(d, prices, status);
      tabs.set(type, [...(tabs.get(type) || []), { d, data }]);
    } catch (e) { fail(d, e); }
  }
  for (const [type, rows] of tabs) {
    try {
      inserted.push(await patiently(status, () => { status.textContent = t('Saving to the sheet…'); return insertHoldings(tokenOrError(), type, rows.map((r) => r.data)); }));
    } catch (e) { rows.forEach((r) => fail(r.d, e)); }
  }
  return { inserted, failed };
}

// What was done, above the list of assets, with a way back.
function showApplied(changes, inserted, failed) {
  goToSection('assets');
  const added = inserted.reduce((s, i) => s + i.values.length, 0);
  const done = [changes.length && t(changes.length === 1 ? '{0} asset updated' : '{0} assets updated', changes.length), added && t(added === 1 ? '{0} asset added' : '{0} assets added', added)].filter(Boolean);
  const text = el('span', 'sub', done.join(' · '));
  text.setAttribute('role', 'status');
  const undo = button(t('Undo'), 'action', async () => {
    undo.disabled = true;
    try {
      while (inserted.length) { await removeHoldings(tokenOrError(), inserted.at(-1)); inserted.pop(); }
      if (changes.length) await saveQuantities(tokenOrError(), changes.map(({ source, from, to }) => ({ source, from: to, to: from })));
      $('newHoldingNotice').replaceChildren();
      await load();
    } catch (e) {
      text.textContent = e.messageParts ? e.message : t('The connection failed. Refresh and check the sheet before trying again.');
      undo.disabled = false;
    }
  });
  $('newHoldingNotice').replaceChildren(...(done.length ? [el('div', 'saved', text, undo)] : []), ...failed.map((f) => el('p', 'notice', t('Not added: {0}', f))));
  $('newHoldingNotice').scrollIntoView({ block: 'nearest' });
}
