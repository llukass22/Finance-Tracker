import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
function app(stored = null, failSave = false, theme = null, purchases = null) {
  const nodes = new Map(), storage = new Map(), windowHandlers = {};
  const documentElement = { dataset: {} }, themeMeta = {};
  if (stored !== null) storage.set('pocket.purchases.v1', stored);
  if (theme !== null) storage.set('pocket.theme.v1', theme);
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: id === 'category-filter' ? 'all' : '',
      innerHTML: '', textContent: '', hidden: false, children: [], handlers: {},
      querySelectorAll() { return []; },
      attributes: {}, classList: { toggle() {} }, setAttribute(key, value) { this.attributes[key] = value; },
      getAttribute(key) { return this.attributes[key] ?? null; },
      contains(child) { return this === child || this.children.includes(child); }, add() {}, focus() {},
      addEventListener(type, fn) { this.handlers[type] = fn; },
      showModal() { this.open = true; }, close() { this.open = false; }, reset() {},
    });
    return nodes.get(id);
  }
  const context = vm.createContext({
    document: { handlers: {}, documentElement, querySelector() { return themeMeta; }, getElementById: node, addEventListener(type, fn) { this.handlers[type] = fn; } },
    window: { pocketNative: purchases ? { purchases } : undefined, addEventListener(type, fn) { (windowHandlers[type] ||= []).push(fn); } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem(key, value) { if (failSave) throw Error('Full'); storage.set(key, value); } },
    Option: function() {}, setTimeout() { return 1; }, clearTimeout() {}, console,
  });
  vm.runInContext(source, context);
  const run = code => vm.runInContext(code, context);
  function submit(amount, category = 'Food', date = '2026-10-13', note = 'Lunch') {
    node('amount').value = amount; node('purchase-category').value = category;
    node('purchase-date').value = date; node('note').value = note;
    return node('purchase-form').handlers.submit({ preventDefault() {} });
  }
  return { node, run, submit, storage, documentElement, themeMeta, windowHandlers };
}
test('theme toggle saves preference, updates accessibility and restores on reload', async () => {
  const a = app();
  assert.equal(a.documentElement.dataset.theme, 'light');
  a.node('theme-button').handlers.click();
  assert.equal(a.documentElement.dataset.theme, 'dark');
  assert.equal(a.storage.get('pocket.theme.v1'), 'dark');
  assert.equal(a.node('theme-button').attributes['aria-pressed'], 'true');
  assert.equal(a.node('theme-button').attributes['aria-label'], 'Switch to light theme');
  assert.equal(a.themeMeta.content, '#101010');
  const b = app(null, false, a.storage.get('pocket.theme.v1'));
  assert.equal(b.documentElement.dataset.theme, 'dark');
  b.node('theme-button').handlers.click();
  assert.equal(b.storage.get('pocket.theme.v1'), 'light');
  assert.equal(b.node('theme-button').attributes['aria-pressed'], 'false');
});
test('theme still switches if preference cannot be saved', async () => {
  const a = app(null, true);
  a.node('theme-button').handlers.click();
  assert.equal(a.documentElement.dataset.theme, 'dark');
  assert.ok(a.node('toast-message').textContent.includes('may reset'));
});
test('theme follows preference changes from another tab and ignores invalid preferences', async () => {
  const a = app(null, false, 'invalid');
  assert.equal(a.documentElement.dataset.theme, 'light');
  for (const handler of a.windowHandlers.storage) handler({ key: 'pocket.theme.v1', newValue: 'dark' });
  assert.equal(a.documentElement.dataset.theme, 'dark');
  for (const handler of a.windowHandlers.storage) handler({ key: null, newValue: null });
  assert.equal(a.documentElement.dataset.theme, 'light');
});
test('new tracker starts empty and lists all fifteen expense categories', async () => {
  const a = app(); assert.equal(a.run('records.length'), 0);
  assert.equal(a.node('total-spent').textContent, '€0.00');
  assert.equal((a.node('category-list').innerHTML.match(/class="category-row"/g) || []).length, 15);
});
test('renamed categories migrate when purchases load or restore from backup', async () => {
  const bill = { id: 'old-bill', cents: 1250, category: 'Bills', note: 'Internet', date: '2026-10-13', createdAt: 1 };
  const label = { id: 'old-label', cents: 500, category: 'Etsy (shipping labels)', note: 'Parcel', date: '2026-10-14', createdAt: 2 };
  const a = app(JSON.stringify([bill, label]));
  assert.equal(a.run('records[0].category'), 'Subscriptions');
  assert.equal(a.run('records[1].category'), 'Shipping Labels');
  const backup = { app: 'pocket', version: 1, purchases: [{ ...bill, id: 'backup-bill' }, { ...label, id: 'backup-label' }] };
  const file = { size: 100, text: async () => JSON.stringify(backup) };
  await a.node('import-backup').handlers.change({ target: { files: [file], value: 'backup.json' } });
  const saved = JSON.parse(a.storage.get('pocket.purchases.v1'));
  assert.deepEqual(saved.map(({ id, category, cents }) => ({ id, category, cents })), [
    { id: 'old-bill', category: 'Subscriptions', cents: 1250 },
    { id: 'old-label', category: 'Shipping Labels', cents: 500 },
    { id: 'backup-bill', category: 'Subscriptions', cents: 1250 },
    { id: 'backup-label', category: 'Shipping Labels', cents: 500 },
  ]);
});
test('purchase entry accepts decimal comma, saves exact cents and survives reload', async () => {
  const a = app(); await a.submit('12,50'); await a.submit('0.10', 'Drinks');
  assert.equal(a.run('records.reduce((s,r)=>s+r.cents,0)'), 1260);
  assert.equal(a.node('total-spent').textContent, '€12.60');
  const b = app(a.storage.get('pocket.purchases.v1'));
  assert.equal(b.run('records.length'), 2);
});
test('opening a new purchase clears the previous category and requires an explicit choice', async () => {
  const a = app();
  const food = { ...a.node('food-option'), dataset: { category: 'Food' } };
  a.node('category-picker').children = [food];
  a.run("selectCategory('Food')");
  assert.equal(food.attributes['aria-pressed'], true);

  await a.run('document').handlers.click({
    target: { closest: selector => selector === '[data-add]' ? {} : null },
  });
  assert.equal(a.node('purchase-dialog').open, true);
  assert.equal(a.node('purchase-category').value, '');
  assert.equal(food.attributes['aria-pressed'], false);
  await a.submit('12.50', '');
  assert.equal(a.node('form-error').textContent, 'Choose a category.');
  assert.equal(a.run('records.length'), 0);

  await a.submit('12.50', 'Food');
  a.run('openPurchase(records[0])');
  assert.equal(a.node('purchase-category').value, 'Food');
  assert.equal(food.attributes['aria-pressed'], true);
});
test('mobile add menu opens both entry forms and can be dismissed without opening a form', async () => {
  const a = app();
  const button = a.node('mobile-add');
  const options = a.node('mobile-add-options');
  const dialog = a.node('purchase-dialog');
  const handlers = a.run('document.handlers');
  const choose = selector => handlers.click({ target: { closest: value => value === selector ? {} : null } });

  button.handlers.click();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(options.inert, false);
  await choose('[data-add-income]');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(options.inert, true);
  assert.equal(dialog.open, true);
  assert.equal(a.node('form-title').textContent, 'Add income');
  assert.match(a.node('category-picker').innerHTML, /data-category="Salary"/);
  dialog.close();

  button.handlers.click();
  await choose('[data-add]');
  assert.equal(options.inert, true);
  assert.equal(dialog.open, true);
  assert.equal(a.node('form-title').textContent, 'Add expense');
  assert.match(a.node('category-picker').innerHTML, /data-category="Food"/);
  dialog.close();

  button.handlers.click();
  await choose(null);
  assert.equal(options.inert, true);
  assert.equal(dialog.open, false);
  button.handlers.click();
  handlers.keydown({ key: 'Escape' });
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(options.inert, true);
});
test('category disclosures prefer monthly purchase notes and fall back to titles', () => {
  const a = app(JSON.stringify([
    { id: '1', category: 'Food', date: '2026-10-13', note: '<Lunch>', merchant: 'Cafe', cents: 1250, createdAt: 1 },
    { id: '2', category: 'Food', date: '2026-10-14', note: ' ', merchant: 'Bakery', cents: 425, createdAt: 2 },
    { id: '3', category: 'Food', date: '2026-10-15', note: '', cents: 200, createdAt: 3 },
    { id: '4', category: 'Food', date: '2026-09-13', note: 'Last month', cents: 300, createdAt: 4 },
    { id: '5', category: 'Transport', date: '2026-10-15', note: 'Train', cents: 750, createdAt: 5 },
  ]));
  a.run("anchor=parseDate('2026-10-13'); render()");
  const html = a.node('category-list').innerHTML;
  const food = html.match(/<details[^>]+data-category="Food"[^>]*>([\s\S]*?)<\/details>/)[1];
  const rows = [...food.matchAll(/<li>\s*<span>(.*?)<\/span>\s*<strong>(.*?)<\/strong>\s*<\/li>/g)];
  assert.deepEqual(rows.map(match => match.slice(1)), [['Food', '€2.00'], ['Bakery', '€4.25'], ['&lt;Lunch&gt;', '€12.50']]);
  assert.match(html, /<summary class="category-row">/);
});
test('overview categories reorder as monthly spending changes', async () => {
  const a = app();
  const order = () => [...a.node('category-list').innerHTML.matchAll(/data-category="([^"]+)"/g)]
    .map(match => match[1]);

  await a.submit('8.00', 'Food');
  await a.submit('12.00', 'Transport');
  assert.deepEqual(order().slice(0, 3), ['Transport', 'Food', 'House']);

  await a.submit('4.00', 'Food');
  assert.deepEqual(order().slice(0, 3), ['Transport', 'Food', 'House']);

  await a.submit('0.01', 'Food');
  assert.deepEqual(order().slice(0, 3), ['Food', 'Transport', 'House']);

  a.node('previous-period').handlers.click();
  assert.deepEqual(order().slice(0, 3), ['House', 'Investing', 'Paysera']);
});
test('income entries save separately from spending and support history, edits and backups', async () => {
  const a = app();
  await a.run('document').handlers.click({
    target: { closest: selector => selector === '[data-add-income]' ? {} : null },
  });
  assert.equal(a.node('form-title').textContent, 'Add income');
  assert.equal(a.node('purchase-category').value, '');
  assert.match(a.node('category-picker').innerHTML, /data-category="Salary"/);
  assert.match(a.node('category-picker').innerHTML, /data-category="Other"/);
  assert.doesNotMatch(a.node('category-picker').innerHTML, /data-category="Food"/);

  await a.submit('2000', 'Salary', '2026-10-13', 'October salary');
  await a.submit('50', 'Other', '2026-10-13', 'Sold a bookcase');
  await a.submit('12.50', 'Food', '2026-10-13', 'Lunch');
  assert.equal(a.node('total-spent').textContent, '€12.50');
  assert.equal(a.node('total-income').textContent, '€2,050.00');
  assert.match(a.node('income-list').innerHTML, /October salary/);
  assert.match(a.node('income-list').innerHTML, /\+€2,000\.00/);
  assert.doesNotMatch(a.node('category-list').innerHTML, /October salary|Sold a bookcase/);
  assert.doesNotMatch(a.node('spending-chart').innerHTML, /data-chart-category="Salary"/);

  a.node('category-filter').value = 'Salary';
  a.run('renderHistory(filtered())');
  assert.match(a.node('history-list').innerHTML, /October salary/);
  assert.doesNotMatch(a.node('history-list').innerHTML, /Lunch/);
  a.run('openPurchase(records[0])');
  assert.equal(a.node('form-title').textContent, 'Edit income');
  await a.submit('2100', 'Salary', '2026-10-13', 'Updated salary');
  assert.equal(a.node('total-spent').textContent, '€12.50');
  assert.equal(a.node('total-income').textContent, '€2,150.00');

  const restored = app(a.storage.get('pocket.purchases.v1'));
  restored.run("anchor=parseDate('2026-10-13'); render()");
  assert.equal(restored.node('total-spent').textContent, '€12.50');
  assert.equal(restored.node('total-income').textContent, '€2,150.00');
  assert.match(restored.node('income-list').innerHTML, /Updated salary/);

  let csv;
  a.run('window.pocketNative = {}');
  a.run('window').pocketNative.exportFile = async content => { csv = content; };
  await a.node('export-csv').handlers.click();
  assert.match(csv, /"Salary","2100\.00","Updated salary","Income"/);
});
test('monthly balance increases when Other income is saved', async () => {
  const a = app();
  await a.submit('3.00', 'Food', '2026-09-13');
  await a.submit('2000', 'Salary');
  await a.submit('12.50', 'Food');
  await a.submit('7.50', 'Transport');

  assert.equal(a.node('monthly-balance').textContent, '€1,980.00');
  await a.submit('50', 'Other');
  assert.equal(a.node('monthly-balance').textContent, '€2,030.00');
  a.node('previous-period').handlers.click();
  assert.equal(a.node('monthly-balance').textContent, '-€3.00');
  a.node('previous-period').handlers.click();
  assert.equal(a.node('monthly-balance').textContent, '€0.00');
});
test('chart slices show monthly category spending and can return to the total', async () => {
  const a = app();
  await a.submit('12.50', 'Food');
  await a.submit('7.50', 'Transport');
  await a.submit('3.00', 'Food', '2026-09-13');
  await a.submit('2.50', 'Food');
  await a.submit('2000', 'Salary');

  const chart = a.node('spending-chart');
  const click = target => a.node('chart-card').handlers.click({ target });
  assert.match(chart.innerHTML, /data-chart-category="Food"[^>]+aria-label="Food: €15\.00"/);
  const slice = name => ({
    ...a.node(name),
    dataset: { chartCategory: name },
    closest() { return this; },
  });
  const food = slice('Food'), transport = slice('Transport');
  chart.querySelectorAll = () => [food, transport];
  click(food);
  assert.equal(a.node('chart-selection-label').hidden, false);
  assert.equal(a.node('chart-selection-label').textContent, 'Food');
  assert.equal(a.node('purchase-count').hidden, false);
  assert.equal(a.node('purchase-count').textContent, '2 expenses');
  assert.equal(a.node('total-income').hidden, true);
  assert.equal(a.node('total-spent').attributes['aria-label'], 'Food €15.00');
  assert.equal(a.node('total-spent').textContent, '€15.00');
  assert.equal(food.attributes['aria-pressed'], 'true');

  chart.handlers.keydown({ target: transport, key: 'Enter', preventDefault() {} });
  assert.equal(a.node('total-spent').attributes['aria-label'], 'Transport €7.50');
  assert.equal(a.node('total-spent').textContent, '€7.50');
  assert.equal(a.node('chart-selection-label').textContent, 'Transport');
  assert.equal(a.node('purchase-count').textContent, '1 expense');
  assert.equal(food.attributes['aria-pressed'], 'false');
  click({ closest: () => null });
  assert.equal(a.node('total-spent').attributes['aria-label'], 'Expenses €22.50');
  assert.equal(a.node('total-spent').textContent, '€22.50');
  assert.equal(a.node('chart-selection-label').hidden, true);
  assert.equal(a.node('purchase-count').textContent, '3 expenses');
  assert.equal(a.node('total-income').hidden, false);
  assert.equal(a.node('total-income').textContent, '€2,000.00');
  assert.equal(transport.attributes['aria-pressed'], 'false');

  click(food);
  click(food);
  assert.equal(a.node('total-spent').textContent, '€22.50');
  click(food);
  a.node('previous-period').handlers.click();
  assert.equal(a.node('total-spent').attributes['aria-label'], 'Expenses €3.00');
  assert.equal(a.node('total-spent').textContent, '€3.00');
});

test('Other expenses stay separate from existing Other income through edits, reloads and exports', async () => {
  const income = { id: 'other-income', cents: 5000, category: 'Other', note: 'Sold a bookcase', date: '2026-10-13', createdAt: 1 };
  const a = app(JSON.stringify([income]));
  a.run('openPurchase()');
  assert.match(a.node('category-picker').innerHTML, /data-category="Other \(expense\)"[\s\S]*?<span>Other<\/span>/);
  await a.submit('12.50', 'Other (expense)', '2026-10-13', 'Miscellaneous purchase');
  assert.equal(a.node('total-spent').textContent, '€12.50');
  assert.equal(a.node('total-income').textContent, '€50.00');
  assert.match(a.node('category-list').innerHTML, /Miscellaneous purchase/);
  assert.doesNotMatch(a.node('income-list').innerHTML, /Miscellaneous purchase/);
  assert.match(a.node('spending-chart').innerHTML, /aria-label="Other: €12\.50"/);
  a.run("updateChartSelection('Other (expense)')");
  assert.equal(a.node('chart-selection-label').textContent, 'Other');
  a.node('category-filter').value = 'Other (expense)';
  a.node('category-filter').handlers.change();
  assert.match(a.node('history-list').innerHTML, /Miscellaneous purchase/);
  assert.doesNotMatch(a.node('history-list').innerHTML, /Sold a bookcase/);
  a.run("openPurchase(records.find(record => record.category === 'Other (expense)'))");
  assert.equal(a.node('form-title').textContent, 'Edit purchase');
  await a.submit('15.00', 'Other (expense)', '2026-10-13', 'Miscellaneous purchase');
  const b = app(a.storage.get('pocket.purchases.v1'));
  b.run("anchor=parseDate('2026-10-13'); render()");
  assert.equal(b.node('total-spent').textContent, '€15.00');
  assert.equal(b.node('total-income').textContent, '€50.00');
  b.run("openPurchase(records.find(record => record.category === 'Other'))");
  assert.equal(b.node('form-title').textContent, 'Edit income');
  let csv;
  a.run('window.pocketNative = {}');
  a.run('window').pocketNative.exportFile = async content => { csv = content; };
  a.node('category-filter').value = 'all';
  await a.node('export-csv').handlers.click();
  assert.match(csv, /"Other \(expense\)","15\.00","Miscellaneous purchase","Expense"/);
  assert.match(csv, /"Other","50\.00","Sold a bookcase","Income"/);
});
test('rapid chart selections and month changes cancel outdated text transitions', async () => {
  const a = app();
  await a.submit('12.50', 'Food');
  await a.submit('7.50', 'Transport');
  a.run("window.matchMedia = () => ({ matches: false }); globalThis.getComputedStyle = () => ({ opacity: '1', transform: 'none' });");
  let animation;
  a.node('chart-center').animate = () => animation = { cancel() { this.canceled = true; } };

  a.run("updateChartSelection('Food')");
  const first = animation;
  a.run("updateChartSelection('Transport')");
  assert.equal(first.canceled, true);
  first.onfinish();
  assert.equal(a.node('total-spent').textContent, '€20.00');
  animation.onfinish();
  assert.equal(a.node('chart-selection-label').textContent, 'Transport');
  assert.equal(a.node('total-spent').textContent, '€7.50');

  a.run('updateChartSelection(null)');
  const clearing = animation;
  a.node('previous-period').handlers.click();
  assert.equal(clearing.canceled, true);
  clearing.onfinish();
  assert.equal(a.node('total-spent').textContent, '€0.00');
  assert.equal(a.node('chart-selection-label').hidden, true);
});
test('invalid amounts and impossible dates never save', async () => {
  const a = app(); for (const value of ['0','-1','1.234','abc','1e3']) await a.submit(value);
  await a.submit('10', 'Food', '2026-02-30');
  assert.equal(a.run('records.length'), 0);
  assert.ok(a.node('form-error').textContent);
});
test('month navigation updates spending totals across month boundaries', async () => {
  const a = app(); await a.submit('10', 'Food', '2026-10-13'); await a.submit('20', 'Car', '2026-10-12');
  await a.submit('30', 'Subscriptions', '2026-09-30'); await a.submit('40', 'House', '2025-12-31');
  a.run("anchor=parseDate('2026-10-13'); render()");
  assert.equal(a.node('total-spent').textContent, '€30.00');
  a.node('previous-period').handlers.click();
  assert.equal(a.node('period-label').textContent, 'September 2026');
  assert.equal(a.node('total-spent').textContent, '€30.00');
  a.node('next-period').handlers.click();
  a.node('next-period').handlers.click();
  assert.equal(a.node('total-spent').textContent, '€0.00');
});
test('editing replaces the original record and category filtering safely renders notes', async () => {
  const a = app(); await a.submit('10', 'Food', '2026-10-13', '<img src=x onerror=alert(1)>');
  assert.ok(a.node('history-list').innerHTML.includes('&lt;img'));
  a.run('editingId=records[0].id'); await a.submit('15.25', 'Car', '2026-10-13', 'Fuel');
  assert.equal(a.run('records.length'),1); assert.equal(a.run('records[0].cents'),1525);
  a.node('category-filter').value='Car'; a.run('renderHistory(filtered())');
  assert.ok(a.node('history-list').innerHTML.includes('Fuel'));
  a.node('category-filter').value='Food'; a.run('renderHistory(filtered())');
  assert.ok(a.node('history-list').innerHTML.includes('No entries found'));
});
test('storage failure leaves existing state unchanged', async () => {
  const a = app(null,true); await a.submit('10');
  assert.equal(a.run('records.length'),0);
  assert.ok(a.node('form-error').textContent.includes('could not be saved'));
});
test('corrupt storage is preserved instead of overwritten', async () => {
  const a = app('invalid json'); await a.submit('10');
  assert.equal(a.run('records.length'),0);
  assert.equal(a.storage.get('pocket.purchases.v1'),'invalid json');
});
test('undo restores a deleted purchase and updates total', async () => {
  const a = app(); await a.submit('7.99');
  await a.run('(async()=>{deletedRecord=records[0]; await persist([]); render();})()');
  await a.node('undo-delete').handlers.click();
  assert.equal(a.run('records.length'),1); assert.equal(a.node('total-spent').textContent,'€7.99');
});
test('month navigation handles January 31 without skipping February', async () => {
  const a = app(); a.run("anchor=parseDate('2026-01-31'); movePeriod(1)");
  assert.equal(a.run('localDate(anchor)'), '2026-02-01');
});

test('Android backup exports valid saved records through the native bridge', async () => {
  const a = app();
  await a.submit('12.50');
  let exported;
  a.run('window.pocketNative = {}');
  a.run('window').pocketNative.exportFile = async (content, name) => { exported = { content, name }; };
  await a.node('export-backup').handlers.click();
  const backup = JSON.parse(exported.content);
  assert.equal(backup.app, 'pocket');
  assert.equal(backup.purchases[0].cents, 1250);
  assert.match(exported.name, /^pocket-backup-.*\.json$/);
});

test('native export failures are shown without losing purchases', async () => {
  const a = app();
  await a.submit('7.99');
  a.run('window.pocketNative = {}');
  a.run('window').pocketNative.exportFile = async () => { throw new Error('Cannot share'); };
  await a.node('export-backup').handlers.click();
  assert.match(a.node('backup-error').textContent, /could not be completed/);
  await a.node('export-csv').handlers.click();
  assert.match(a.node('toast-message').textContent, /could not be completed/);
  assert.equal(a.run('records[0].cents'), 799);
});

test('Android CSV export retains spreadsheet formula escaping', async () => {
  const a = app();
  await a.submit('1.25', 'Food', '2026-10-13', '=1+1');
  let content;
  a.run('window.pocketNative = {}');
  a.run('window').pocketNative.exportFile = async text => { content = text; };
  await a.node('export-csv').handlers.click();
  assert.ok(content.includes('"1.25"'));
  assert.ok(content.includes('"\'=1+1"'));
});

test('native initialization blocks saves and exports until purchases have loaded', async () => {
  let finish;
  const a = app(null, false, null, { load: () => new Promise(resolve => { finish = resolve; }) });
  await a.submit('10');
  assert.equal(a.run('records.length'), 0);
  await a.node('export-backup').handlers.click();
  assert.match(a.node('backup-error').textContent, /could not be read/);
  finish([]);
  await a.run('purchasesReady');
  assert.equal(a.run('storageReady'), true);
});

test('native CRUD and backup restore use database records without writing localStorage', async () => {
  let saved = [], calls = 0;
  const a = app(null, false, null, {
    load: async () => saved,
    save: async (previous, next) => { calls++; saved = JSON.parse(JSON.stringify(next)); return saved; },
  });
  await a.run('purchasesReady');
  await a.submit('12.50');
  const id = saved[0].id;
  a.run('editingId=records[0].id');
  await a.submit('15', 'Car');
  assert.equal(saved[0].id, id);
  assert.equal(saved[0].cents, 1500);
  const target = { dataset: { delete: id } };
  await a.run('document').handlers.click({ target: { closest: selector => selector === '[data-delete]' ? target : null } });
  assert.equal(saved.length, 0);
  await a.node('undo-delete').handlers.click();
  assert.equal(saved[0].id, id);
  const extra = { ...saved[0], id: 'restored', cents: 700 };
  await a.node('import-backup').handlers.change({ target: { files: [{ size: 100, text: async () => JSON.stringify({ app: 'pocket', version: 1, purchases: [extra] }) }], value: 'backup.json' } });
  assert.equal(saved.length, 2);
  assert.equal(calls, 5);
  assert.equal(a.storage.has('pocket.purchases.v1'), false);
  let backup;
  a.run('window').pocketNative.exportFile = async content => { backup = JSON.parse(content); };
  await a.node('export-backup').handlers.click();
  assert.equal(backup.purchases.length, 2);
});

test('native load errors block writes without falling back to stale browser records', async () => {
  const a = app('[]', false, null, { load: async () => { throw Error('Database unavailable'); }, save: () => { throw Error('Must not save'); } });
  await a.run('purchasesReady');
  await a.submit('10');
  assert.equal(a.run('storageHealthy'), false);
  assert.equal(a.storage.get('pocket.purchases.v1'), '[]');
  assert.equal(a.run('records.length'), 0);
});

test('native write errors preserve records and concurrent writes do not overwrite each other', async () => {
  let finish;
  const a = app(null, false, null, {
    load: async () => [],
    save: (previous, next) => new Promise(resolve => { finish = () => resolve(next); }),
  });
  await a.run('purchasesReady');
  const first = a.submit('10');
  await a.submit('20');
  assert.equal(a.run('records.length'), 0);
  finish(); await first;
  assert.equal(a.run('records.length'), 1);
  assert.equal(a.run('records[0].cents'), 1000);
  a.run('purchaseStorage').save = async () => { throw Error('Disk full'); };
  await a.submit('30');
  assert.equal(a.run('records[0].cents'), 1000);
  assert.match(a.node('form-error').textContent, /could not be saved/);
});

test('background purchases refresh on native changes without writing back a stale list', async () => {
  const imported = { id: 'wallet-import', cents: 350, category: 'Eating Out', note: 'GASTROBARAS +++', date: '2026-10-19', createdAt: 1 };
  const a = app(null, false, null, { load: async () => [], reload: async () => [imported] });
  await a.run('purchasesReady');
  for (const refresh of a.windowHandlers['pocket-purchases-changed']) await refresh();
  assert.equal(a.run('records.length'), 1);
  assert.equal(a.run('records[0].note'), 'GASTROBARAS +++');
  assert.equal(a.storage.has('pocket.purchases.v1'), false);
});

test('an older refresh cannot overwrite a newer manual save', async () => {
  let finishRefresh;
  const a = app(null, false, null, {
    load: async () => [],
    reload: () => new Promise(resolve => { finishRefresh = resolve; }),
    save: async (previous, next) => next,
  });
  await a.run('purchasesReady');
  const refresh = a.run('refreshNativePurchases()');
  await a.submit('12.50');
  finishRefresh([]); await refresh;
  assert.equal(a.run('records.length'), 1);
  assert.equal(a.run('records[0].cents'), 1250);
});

test('vendor edits preserve identity and remember only with explicit consent', async () => {
  const record = { id: 'wallet-test', cents: 350, category: 'Uncategorized', note: 'ABC Shop', merchant: 'ABC Shop', date: '2026-10-27', createdAt: 1 };
  let remembered, saved;
  const purchases = {
    load: async () => [record],
    save: async (previous, next, validate, rememberId) => { saved = next; remembered = rememberId; return next; },
  };
  const a = app(null, false, null, purchases);
  await a.run('purchasesReady');
  a.run('openPurchase(records[0])');
  assert.equal(a.node('remember-category-option').hidden, false);
  assert.equal(a.node('remember-category').checked, false);
  a.node('remember-category').checked = true;
  await a.submit('3.50', 'Food', '2026-10-27', 'A different note');
  assert.equal(saved[0].merchant, 'ABC Shop');
  assert.equal(remembered, 'wallet-test');
  a.run('openPurchase(records[0])');
  assert.equal(a.node('remember-category').checked, false);
  await a.submit('3.50', 'House', '2026-10-27', 'Another note');
  assert.equal(remembered, null);
  a.run('openPurchase()');
  assert.equal(a.node('remember-category-option').hidden, true);
});

test('uncategorized shortcut reviews all dates and recategorization preserves the dashboard month', async () => {
  const records = [
    { id: 'old', category: 'Uncategorized', date: '2025-09-13', note: '<Old shop>', cents: 300, createdAt: 1 },
    { id: 'new', category: 'Uncategorized', date: '2026-10-13', note: 'New shop', cents: 500, createdAt: 2 },
    { id: 'food', category: 'Food', date: '2026-10-13', note: 'Lunch', cents: 1200, createdAt: 3 },
  ];
  const a = app(JSON.stringify(records));
  a.run("anchor=parseDate('2026-11-08'); render()");
  assert.equal(a.node('uncategorized-summary').textContent, '2 uncategorized purchases');
  assert.equal(a.node('review-uncategorized').hidden, false);
  assert.equal(a.node('uncategorized-status').hidden, true);

  a.node('review-uncategorized').handlers.click();
  assert.equal(a.node('overview').hidden, true);
  assert.equal(a.node('history').hidden, true);
  assert.equal(a.node('uncategorized-review').hidden, false);
  assert.equal(a.node('period-control').hidden, true);
  assert.equal(a.node('uncategorized-shortcut').hidden, true);
  const html = a.node('uncategorized-list').innerHTML;
  assert.match(html, /&lt;Old shop&gt;/);
  assert.match(html, /September 2025/);
  assert.match(html, /October 2026/);
  assert.doesNotMatch(html, /Lunch/);
  assert.ok(html.indexOf('New shop') < html.indexOf('&lt;Old shop&gt;'));
  assert.match(html, /<button[^>]+data-edit="old"/);

  await a.run('document').handlers.click({ target: {
    closest: selector => selector === '[data-edit]' ? { dataset: { edit: 'old' } } : null,
  } });
  assert.equal(a.node('form-title').textContent, 'Edit purchase');
  assert.equal(a.node('purchase-category').value, 'Uncategorized');
  await a.submit('3.00', 'Food', '2025-09-13', 'Old shop');
  assert.equal(a.node('uncategorized-summary').textContent, '1 uncategorized purchase');
  assert.doesNotMatch(a.node('uncategorized-list').innerHTML, /Old shop/);
  assert.equal(a.node('period-label').textContent, 'November 2026');

  a.run("openPurchase(records.find(record => record.id === 'new'))");
  await a.submit('5.00', 'House', '2026-10-13', 'New shop');
  assert.match(a.node('uncategorized-list').innerHTML, /All purchases categorized/);
  assert.equal(a.node('review-uncategorized').hidden, true);
  assert.equal(a.node('uncategorized-status').hidden, false);
  assert.equal(a.node('uncategorized-status').textContent, 'All purchases categorized');
  a.node('close-uncategorized').handlers.click();
  assert.equal(a.node('overview').hidden, false);
  assert.equal(a.node('period-control').hidden, false);
  assert.equal(a.node('uncategorized-shortcut').hidden, false);
  a.node('mobile-history').handlers.click();
  assert.equal(a.node('history').hidden, false);
  assert.equal(a.node('uncategorized-review').hidden, true);
});

test('uncategorized review handles native loading, incoming purchases and read failures', async () => {
  let finish;
  const imported = { id: 'import', category: 'Uncategorized', date: '2026-10-13', note: 'Imported shop', cents: 350, createdAt: 1 };
  const a = app(null, false, null, {
    load: () => new Promise(resolve => { finish = resolve; }),
    reload: async () => [imported],
  });
  assert.equal(a.node('review-uncategorized').hidden, true);
  assert.equal(a.node('uncategorized-status').textContent, 'Loading purchases…');
  finish([]);
  await a.run('purchasesReady');
  assert.equal(a.node('uncategorized-status').textContent, 'All purchases categorized');
  await a.run('refreshNativePurchases()');
  assert.equal(a.node('uncategorized-summary').textContent, '1 uncategorized purchase');
  assert.equal(a.node('review-uncategorized').hidden, false);
  const failed = app(null, false, null, { load: async () => { throw Error('Unavailable'); } });
  await failed.run('purchasesReady');
  assert.equal(failed.node('review-uncategorized').hidden, true);
  assert.equal(failed.node('uncategorized-status').textContent, 'Purchase review unavailable.');
});
