'use strict';
const KEY = 'mishkat-db-v1';
const SERVER = 'https://amrojgtxjbqcoobugajd.supabase.co/functions/v1/push';
const EMPTY = { tasks: [], notes: [], claims: [], projects: [], parties: [], receipts: [], estates: [], promises: [], habits: [] };
const CATS = ['مهمة', 'مكالمة', 'اجتماع', 'رسالة', 'زيارة', 'مالية'];
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
let db, broken = false;
try {
  db = { ...EMPTY, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
} catch (e) { broken = true; db = { ...EMPTY }; } // never overwrite data we could not read
db.settings = { nagMinutes: 10, nagTimes: 3, theme: '', calls: {}, mood: 0, ...db.settings };
let tab = 'today', claimDir = 'due', openClaim = '', archived = false, query = '', alertCat = '', calDay = 0, cashDay = 7, dialSel = '', estateKind = 'عقار', promiseKind = 'وعد لي';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const digits = (s) => String(s).replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c));
const num = (s) => Number(digits(s).replace(/[^0-9.]/g, '')) || 0;
const money = (n) => Number(n).toLocaleString('en-US');
const paid = (c) => c.payments.filter((p) => !p.cancelled).reduce((a, p) => a + p.amount, 0);
const unit = (c) => (c === 'IQD' ? 'د.ع' : '$');
const pad = (n) => String(n).padStart(2, '0');
const when = (ms) => { const d = new Date(ms); return `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1} · ${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'ص' : 'م'}`; };
const localValue = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// builds elements without innerHTML, so typed text is never read as HTML
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) el[k] = v;
    else if (k === 'class') el.className = v;
    else if (v !== undefined && v !== false) { if (k.includes('-')) el.setAttribute(k, v); else el[k] = v; }
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
const btn = (label, onclick, cls = '') => h('button', { type: 'button', class: cls, onclick }, label);
const card = (...k) => h('div', { class: 'card' }, k);
const muted = (t) => h('span', { class: 'muted' }, t);
function field(label, value = '', props = {}) {
  const input = h(props.multi ? 'textarea' : 'input', { ...props, multi: undefined });
  input.value = value;
  return { input, el: h('label', {}, label, input) };
}
function select(label, value, options) {
  const input = h('select', {}, options.map(([v, t]) => h('option', { value: v }, t)));
  input.value = value;
  return { input, el: h('label', {}, label, input) };
}

function save() {
  if (broken) return;
  try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { alert('تعذّر الحفظ: مساحة المتصفح ممتلئة'); }
}
function commit() { save(); render(); syncSoon(); }

// ---- notifications: the phone sends the server only the reminder titles and times
let pushState = localStorage.getItem('mishkat-push') || 'off', syncTimer, syncing = Promise.resolve();
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function secret() {
  let s = localStorage.getItem('mishkat-secret');
  if (!s) { s = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('mishkat-secret', s); }
  return s;
}
async function call(body) {
  const r = await fetch(SERVER, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.status);
  return data;
}
function queue() {
  const out = [], now = Date.now();
  for (const t of db.tasks) {
    if (t.done || t.demo) continue;
    const add = (at, title) => { if (at > now) out.push({ id: t.id, at, title }); };
    add(t.at, t.title);
    if (t.before) add(t.at - t.before * 864e5, `${t.before === 1 ? 'باچر' : 'بعد 3 أيام'}: ${t.title}`);
    for (let i = 1; i <= db.settings.nagTimes; i++) add(t.at + i * db.settings.nagMinutes * 60000, 'لم تنجز بعد: ' + t.title);
    if (t.repeat !== 'none') { let at = t.at; for (let i = 0; i < 30; i++) { at = step(at, t.repeat, t.day); add(at, t.title); } }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 200);
}
function syncSoon() {
  if (pushState !== 'on' || broken) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncing = syncing.then(async () => {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) { pushState = 'off'; localStorage.removeItem('mishkat-push'); return render(); }
      await call({ action: 'sync', secret: secret(), subscription: sub.toJSON(), items: queue() });
      localStorage.removeItem('mishkat-dirty');
    }).catch(() => localStorage.setItem('mishkat-dirty', '1')); // retried when back online
  }, 300);
}
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return alert('على الآيفون: أضف التطبيق للشاشة الرئيسية من Safari وافتحه من الأيقونة، ثم فعّل الإشعارات. ويحتاج iOS 16.4 أو أحدث.');
  try {
    if (await Notification.requestPermission() !== 'granted') return alert('لم تسمح بالإشعارات. فعّلها من إعدادات الموبايل.');
    const { publicKey } = await call({ action: 'key' });
    const reg = await navigator.serviceWorker.ready;
    const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
    await call({ action: 'test', secret: secret(), subscription: sub.toJSON() });
    pushState = 'on'; localStorage.setItem('mishkat-push', 'on'); render(); syncSoon();
  } catch (e) { alert('تعذّر تفعيل الإشعارات: ' + e.message); }
}
const pushCard = () => pushState === 'on' ? null : card(h('b', {}, 'الإشعارات غير مفعّلة'), muted(standalone() ? 'اضغط للتفعيل، وسيصلك إشعار تجربة.' : 'أضف التطبيق للشاشة الرئيسية أولاً، ثم فعّلها من داخله.'), btn('فعّل الإشعارات 🔔', enablePush));
const put = (list, x) => { const i = db[list].findIndex((y) => y.id === x.id); if (i < 0) db[list].unshift(x); else db[list][i] = x; };
const drop = (list, id) => { db[list] = db[list].filter((x) => x.id !== id); };

const sheet = document.getElementById('sheet');
function open(title, ...kids) {
  sheet.replaceChildren(h('div', {}, h('div', { class: 'row' }, h('h1', {}, title), h('div', { style: 'flex:0' }, btn('إغلاق', close, 'line'))), kids));
  sheet.hidden = false;
}
function close() { sheet.hidden = true; sheet.replaceChildren(); }

function step(ms, repeat, day) {
  const d = new Date(ms);
  if (repeat === 'daily') d.setDate(d.getDate() + 1);
  if (repeat === 'weekly') d.setDate(d.getDate() + 7);
  if (repeat === 'monthly') { d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
  return d.getTime();
}
function finish(t) {
  const k = localValue(Date.now()).slice(0, 10); db.settings.doneLog = db.settings.doneLog || {}; db.settings.doneLog[k] = (db.settings.doneLog[k] || 0) + 1;
  if (t.repeat === 'none') t.done = true;
  else { do { t.at = step(t.at, t.repeat, t.day); } while (t.at <= Date.now()); t.alerted = 0; }
  commit(); cheer('أحسنت، أنجزتها');
}
function snooze(t, minutes) { t.at = Date.now() + minutes * 60000; t.alerted = 0; commit(); }

// phone calendar file: rings at the right time even when the app is closed, with no server
function toCalendar(t) {
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/([,;])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const rule = { daily: 'RRULE:FREQ=DAILY', weekly: 'RRULE:FREQ=WEEKLY', monthly: 'RRULE:FREQ=MONTHLY' }[t.repeat];
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mishkat//AR', 'BEGIN:VEVENT', `UID:${t.id}@mishkat`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(t.at)}`, `DTEND:${stamp(t.at + 900000)}`,
    `SUMMARY:${esc(t.title)}`, rule, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(t.title)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].filter(Boolean);
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
  const a = h('a', { href: url, download: 'mishkat.ics' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function taskForm(t, preset = {}) {
  const base = t || { id: uid(), title: '', at: Date.now() + 3600000, repeat: 'none', done: false, urgent: false, ...preset };
  const title = field('العنوان', base.title);
  const at = field('الموعد', localValue(base.at), { type: 'datetime-local' });
  const repeat = select('التكرار', base.repeat, [['none', 'مرة واحدة'], ['daily', 'يومي'], ['weekly', 'أسبوعي'], ['monthly', 'شهري']]);
  const urgent = select('الأهمية', base.urgent ? '1' : '', [['', 'عادي'], ['1', 'عاجل']]);
  const cat = select('النوع', base.cat || 'مهمة', CATS.map((c) => [c, c]));
  const read = () => {
    const ms = new Date(at.input.value).getTime();
    if (!title.input.value.trim() || !ms) { alert('اكتب العنوان والموعد'); return null; }
    const x = { ...base, title: title.input.value.trim(), at: ms, day: ms === base.at && base.day ? base.day : new Date(ms).getDate(), repeat: repeat.input.value, urgent: !!urgent.input.value, cat: cat.input.value, done: false, alerted: 0 };
    put('tasks', x); return x;
  };
  open(t ? 'تعديل التذكير' : 'تذكير جديد', title.el, at.el, repeat.el, h('div', { class: 'row' }, cat.el, urgent.el),
    btn('حفظ', () => { if (read()) { close(); commit(); } }),
    btn('حفظ وإضافة لتقويم الموبايل', () => { const x = read(); if (x) { close(); commit(); toCalendar(x); } }, 'light'),
    muted('التقويم احتياط إضافي. إذا عدّلت أو أنجزت المهمة، عدّلها بالتقويم أيضاً.'),
    t && btn('حذف', () => { if (confirm('حذف التذكير؟')) { drop('tasks', t.id); close(); commit(); } }, 'line'));
}

function understand(text) {
  const t = digits(text);
  const m = t.match(/(\d+)\s*(مليون|ملايين|الف|ألف|آلاف)/);
  const amount = m ? Number(m[1]) * (m[2].startsWith('مل') ? 1e6 : 1e3) : 0;
  let off = null;
  if (/(عگب|عقب) باچر|بعد باچر|بعد غد/.test(t)) off = 2;
  else if (/باچر|باجر|غدا|غداً/.test(t)) off = 1;
  else if (/اليوم|هسه/.test(t)) off = 0;
  else { const i = DAYS.findIndex((d) => t.includes(d)); if (i >= 0) off = (i - new Date().getDay() + 7) % 7 || 7; }
  const m2 = t.match(/الساعة\s*(\d{1,2})(?::(\d{2}))?/);
  let hour = m2 ? Number(m2[1]) : null;
  if (hour !== null && hour < 12 && /العصر|المغرب|الليل|مساء/.test(t)) hour += 12;
  let at = null;
  if (off !== null && hour !== null) { const d = new Date(); d.setDate(d.getDate() + off); d.setHours(hour, Number(m2[2] || 0), 0, 0); at = d.getTime(); }
  const dir = /يطلبني|يطالبني/.test(t) ? 'owe' : /أطالب|اطالب/.test(t) ? 'due' : null;
  const party = (t.match(/^(.+?)\s+(?:يطلبني|يطالبني)/) || [])[1] || '';
  return { amount, at, dir, party };
}

function quickNote() {
  const text = field('اكتب، أو استخدم مايك لوحة المفاتيح', '', { multi: true, rows: 3, placeholder: 'ذكرني باچر الساعة 10 أتصل بأحمد' });
  const out = h('div', { class: 'card' });
  const show = () => {
    const v = text.input.value.trim(), u = understand(v);
    out.replaceChildren(...[h('h2', {}, 'فهمتُ التالي، راجعه'),
      h('span', {}, u.at ? when(u.at) : 'لم يتحدد اليوم والساعة'),
      u.amount ? h('span', {}, `المبلغ: ${money(u.amount)} دينار`) : null,
      u.dir ? h('span', {}, (u.dir === 'owe' ? 'التزام عليّ ' : 'مستحق لي ') + u.party) : null,
      btn('أنشئ تذكيراً', () => taskForm(null, { title: v, ...(u.at ? { at: u.at } : {}) })),
      u.amount && u.dir ? btn('سجّلها بالمالية', () => claimForm({ dir: u.dir, party: u.party, amount: u.amount, reason: v }), 'light') : null].filter(Boolean));
  };
  text.input.oninput = show; show();
  open('ملاحظة سريعة', text.el, out, btn('احفظها ملاحظة فقط', () => {
    const v = text.input.value.trim(); if (!v) return;
    put('notes', { id: uid(), title: v.slice(0, 40), body: v, archived: false, at: Date.now() }); close(); tab = 'notes'; commit();
  }, 'line'));
}

function noteForm(n) {
  const title = field('العنوان', n?.title), body = field('النص', n?.body, { multi: true, rows: 6 });
  const keep = (extra) => { put('notes', { id: n?.id || uid(), at: n?.at || Date.now(), archived: n?.archived || false, title: title.input.value.trim(), body: body.input.value, ...extra }); close(); commit(); };
  open('ملاحظة', title.el, body.el, btn('حفظ', () => keep()),
    n && btn(n.archived ? 'استرجاع' : 'أرشفة', () => keep({ archived: !n.archived }), 'light'),
    n && btn('حذف', () => { if (confirm('حذف الملاحظة؟')) { drop('notes', n.id); close(); commit(); } }, 'line'));
}


// ---------- shared pieces
const svg = (tag, attrs, ...kids) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; };
function ring(pct, label, size = 92, track = '#4A3F61', color = '#B9A6E8', text = '#fff') {
  const r = 36, c = 2 * Math.PI * r;
  const t = svg('text', { x: 44, y: 51, 'text-anchor': 'middle', 'font-size': 19, 'font-weight': 700, fill: text, direction: 'ltr' }); t.textContent = label;
  return svg('svg', { width: size, height: size, viewBox: '0 0 88 88', role: 'img', 'aria-label': label }, svg('circle', { cx: 44, cy: 44, r, fill: 'none', stroke: track, 'stroke-width': 8 }),
    svg('circle', { cx: 44, cy: 44, r, fill: 'none', stroke: color, 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-dasharray': `${Math.max(0.01, c * pct / 100)} ${c}`, transform: 'rotate(-90 44 44)' }), t);
}
function cheer(text) {
  document.getElementById('cheer')?.remove();
  const el = h('div', { id: 'cheer', role: 'status' }, h('div', {}, '✓ ' + text));
  document.body.append(el); setTimeout(() => el.remove(), 1400);
}
const go = (k) => { tab = k; close(); render(); scrollTo(0, 0); };
const header = (title, back = 'more', extra) => h('div', { class: 'top' }, h('h1', { class: 'grow' }, title), extra, btn('رجوع', () => go(back), 'line'));
const chips = (options, value, pick) => h('div', { class: 'chips' }, options.map(([v, t]) => btn(t, () => pick(v), 'chip' + (v === value ? ' sel' : ''))));
const tile = (title, sub, onclick, cls = '') => h('button', { type: 'button', class: 'tile ' + cls, onclick }, h('b', {}, title), h('small', {}, sub));
const empty = (t) => card(muted(t));
const dayStart = (off = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + off); return d.getTime(); };
const dateValue = (ms) => (ms ? localValue(ms).slice(0, 10) : '');
const fromDate = (v) => (v ? new Date(v + 'T09:00').getTime() : 0);
const todo = () => db.tasks.filter((t) => !t.done).sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || a.at - b.at);
const dueToday = () => todo().filter((t) => t.at < dayStart(1));
const doneToday = () => Object.values(db.settings.doneLog || {}).length && (db.settings.doneLog[dateValue(Date.now())] || 0);
const sum = (dir, cur) => db.claims.filter((c) => c.dir === dir && c.currency === cur).reduce((a, c) => a + c.amount - paid(c), 0);
const taskCard = (t) => {
  const el = card(h('div', { class: 'top' }, h('button', { type: 'button', class: 'dot', 'aria-label': 'أنجز ' + t.title, onclick: () => finish(t) }, '✓'),
    h('button', { type: 'button', class: 'plain grow', onclick: () => taskForm(t) }, h('span', {}, h('b', {}, t.title), h('br'), h('span', { class: t.at < Date.now() || t.urgent ? 'red' : 'muted' }, (t.at < Date.now() ? 'متأخرة · ' : t.urgent ? 'عاجل · ' : '') + when(t.at))))),
    h('div', { class: 'g3' }, btn('10 دقائق', () => snooze(t, 10), 'chip'), btn('ساعة', () => snooze(t, 60), 'chip'), btn('باچر', () => snooze(t, 1440), 'chip')));
  // swipe: right = done, left = postpone 15 minutes
  let x0 = null; el.style.touchAction = 'pan-y';
  el.onpointerdown = (e) => { x0 = e.clientX; };
  el.onpointerup = (e) => { if (x0 === null) return; const d = e.clientX - x0; x0 = null; if (d > 110) finish(t); else if (d < -110) snooze(t, 15); };
  return el;
};

// ---------- fixed monthly dates (salaries, rent, bills)
function nextMonthly(day, hour = 9) {
  const make = (m) => { const n = new Date(); const d = new Date(n.getFullYear(), n.getMonth() + m, 1, hour, 0, 0, 0); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d.getTime(); };
  return make(0) > Date.now() ? make(0) : make(1);
}
const daysLeft = (ms) => Math.round((new Date(ms).setHours(0, 0, 0, 0) - dayStart()) / 864e5);
const leftText = (n) => (n < 0 ? `متأخر ${-n} يوم` : n === 0 ? 'اليوم' : n === 1 ? 'باچر' : n === 2 ? 'بعد يومين' : n <= 10 ? `بعد ${n} أيام` : `بعد ${n} يوماً`);
const fixedList = () => db.tasks.filter((t) => t.fixed).sort((a, b) => a.at - b.at);
function fixedForm(x, preset = {}) {
  const name = field('الاسم', x?.title || preset.title), day = field('يوم الشهر (1 إلى 31)', x?.day || preset.day || '', { inputMode: 'numeric' });
  const amount = field('المبلغ بالدينار (اختياري)', x?.amount || '', { inputMode: 'numeric' });
  const before = select('ذكرني قبلها', String(x?.before ?? 1), [['0', 'بنفس اليوم فقط'], ['1', 'قبل يوم'], ['3', 'قبل 3 أيام']]);
  open(x ? 'تعديل الموعد الثابت' : 'موعد ثابت كل شهر', name.el, day.el, amount.el, before.el, btn('حفظ', () => {
    const d = num(day.input.value);
    if (!name.input.value.trim() || d < 1 || d > 31) return alert('اكتب الاسم واليوم من 1 إلى 31');
    put('tasks', { ...x, id: x?.id || uid(), title: name.input.value.trim(), day: d, at: nextMonthly(d), repeat: 'monthly', cat: 'مالية', fixed: true, done: false, urgent: false, amount: num(amount.input.value), before: num(before.input.value), demo: false });
    close(); commit(); cheer('ثبّتناه كل شهر');
  }), x && btn('حذف', () => { if (confirm('حذف الموعد الثابت؟')) { drop('tasks', x.id); close(); commit(); } }, 'line'));
}
const fixedCard = (t) => {
  const n = daysLeft(t.at);
  return card(h('div', { class: 'top' }, h('div', { style: `width:58px;height:58px;flex:none;border-radius:18px;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1;background:${n <= 3 ? '#B3261E' : '#3B2470'};color:#fff` }, h('b', { style: 'font-size:22px' }, String(new Date(t.at).getDate())), h('small', {}, `شهر ${new Date(t.at).getMonth() + 1}`)),
    h('button', { type: 'button', class: 'plain grow', onclick: () => fixedForm(t) }, h('span', {}, h('b', {}, t.title), h('br'), h('span', { class: n <= 3 ? 'red' : 'muted' }, leftText(n) + (t.amount ? ` · ${money(t.amount)} د.ع` : ''))))),
    h('div', { class: 'row' }, btn('تم هذا الشهر ✓', () => { if (confirm(`تأكيد إنجاز «${t.title}» لهذا الشهر؟`)) finish(t); }, 'ok'), btn('تعديل', () => fixedForm(t), 'line')));
};
// one-time starting entry the manager asked for: salaries on the 12th
if (!db.settings.seeded && !broken) {
  db.settings.seeded = true;
  if (!db.tasks.some((t) => t.fixed)) db.tasks.push({ id: 'salaries', title: 'موعد الرواتب', day: 12, at: nextMonthly(12), repeat: 'monthly', cat: 'مالية', fixed: true, done: false, before: 1, amount: 0 });
  save();
}

// ---------- forms
function claimForm(p = {}) {
  const party = field('الشخص أو الشركة', p.party), amount = field('المبلغ', p.amount || '', { inputMode: 'decimal' });
  const cur = select('العملة', 'IQD', [['IQD', 'دينار'], ['USD', 'دولار']]);
  const dir = select('النوع', p.dir || claimDir, [['due', 'مستحقات لي (أستلمها)'], ['owe', 'التزام عليّ (أسدده)']]);
  const date = field('موعد الاستحقاق (اختياري)', '', { type: 'date' });
  const reason = field('السبب', p.reason);
  open('مبلغ جديد', dir.el, party.el, h('div', { class: 'row' }, amount.el, cur.el), date.el, reason.el, btn('حفظ', () => {
    if (!party.input.value.trim() || !(num(amount.input.value) > 0)) return alert('اكتب الاسم والمبلغ');
    const c = { id: uid(), party: party.input.value.trim(), amount: num(amount.input.value), currency: cur.input.value, dir: dir.input.value, reason: reason.input.value, due: fromDate(date.input.value), payments: [] };
    put('claims', c);
    if (c.due > Date.now()) put('tasks', { id: uid(), title: (c.dir === 'owe' ? 'تسديد ' : 'استلام من ') + c.party, at: c.due, day: new Date(c.due).getDate(), repeat: 'none', cat: 'مالية', done: false });
    claimDir = c.dir; tab = 'money'; close(); commit(); cheer('انحفظ');
  }));
}
const statement = (c) => [`كشف حساب: ${c.party}`, `الأصل: ${money(c.amount)} ${unit(c.currency)}`, ...c.payments.map((p) => `${when(p.at)}: ${money(p.amount)}${p.cancelled ? ' (ملغاة)' : ''}`), `المتبقي: ${money(c.amount - paid(c))} ${unit(c.currency)}`].join('\n');
function claimCard(c) {
  const left = c.amount - paid(c), pct = Math.round(100 * paid(c) / c.amount) || 0;
  const head = h('button', { type: 'button', class: 'plain', onclick: () => { openClaim = openClaim === c.id ? '' : c.id; render(); } },
    h('span', { class: 'grow', style: 'flex:1' }, h('b', {}, c.party), h('br'), muted(left === 0 ? 'مسدد بالكامل ✓' : c.due ? 'يستحق ' + when(c.due).split(' · ')[0] : c.reason || 'بدون موعد')),
    h('span', { class: 'mid ' + (c.dir === 'owe' ? 'red' : 'green') }, `${money(left)} ${unit(c.currency)}`));
  const bar = h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` }));
  if (openClaim !== c.id) return card(head, bar);
  const pay = field('المبلغ', '', { inputMode: 'decimal' });
  return card(head, bar, h('div', { class: 'pre muted' }, statement(c)), pay.el,
    btn(c.dir === 'owe' ? 'سجّل دفعة' : 'سجّل قبض', () => {
      const n = num(pay.input.value);
      if (!(n > 0) || n > left) return alert('المبلغ يجب ألا يتجاوز المتبقي');
      if (confirm(`تأكيد ${money(n)} ${unit(c.currency)}؟`)) { c.payments.push({ id: uid(), amount: n, at: Date.now() }); commit(); cheer(c.dir === 'owe' ? 'سُجّلت الدفعة' : 'سُجّل القبض'); }
    }, 'ok'),
    h('a', { class: 'btn light', href: 'https://wa.me/?text=' + encodeURIComponent(statement(c)) }, 'أرسل الكشف بواتساب'),
    h('div', { class: 'row' }, c.payments.some((p) => !p.cancelled) && btn('إلغاء آخر حركة', () => { if (confirm('إلغاء آخر حركة؟')) { [...c.payments].reverse().find((p) => !p.cancelled).cancelled = true; commit(); } }, 'line'),
      !c.payments.length && btn('حذف', () => { if (confirm('حذف هذا المبلغ؟')) { drop('claims', c.id); commit(); } }, 'line')));
}
const SECTIONS = ['فقرات BOQ', 'المستخلصات', 'المقاولون', 'الموردون', 'أوامر التغيير', 'أعمال إضافية', 'التأخيرات', 'محاضر الاستلام', 'العقود والملاحظات'];
function projectForm(p) {
  const f = { name: field('اسم المشروع', p?.name), place: field('الموقع والشركة المنفذة', p?.place), value: field('قيمة العقد', p?.value || '', { inputMode: 'numeric' }), received: field('المستلم', p?.received || '', { inputMode: 'numeric' }), spent: field('المصروف', p?.spent || '', { inputMode: 'numeric' }), progress: field('نسبة الإنجاز %', p?.progress || '', { inputMode: 'numeric' }), start: field('المباشرة', dateValue(p?.start), { type: 'date' }), days: field('المدة بالأيام', p?.days || '', { inputMode: 'numeric' }) };
  open('بيانات المشروع', Object.values(f).map((x) => x.el), btn('حفظ', () => {
    if (!f.name.input.value.trim()) return alert('اكتب اسم المشروع');
    put('projects', { ...p, id: p?.id || uid(), sections: p?.sections || {}, name: f.name.input.value.trim(), place: f.place.input.value, value: num(f.value.input.value), received: num(f.received.input.value), spent: num(f.spent.input.value), progress: Math.min(100, num(f.progress.input.value)), start: fromDate(f.start.input.value), days: num(f.days.input.value) });
    close(); commit();
  }), p && btn('حذف المشروع', () => { if (confirm('حذف المشروع؟')) { drop('projects', p.id); close(); commit(); } }, 'line'));
}
function projectView(p) {
  p.sections = p.sections || {};
  const timePct = p.start && p.days ? Math.max(0, Math.min(100, Math.round((Date.now() - p.start) / (p.days * 864e5) * 100))) : null;
  const meter = (name, v, color) => [h('div', { class: 'top' }, h('span', { class: 'grow' }, name), h('b', {}, v + '%')), h('div', { class: 'bar' }, h('i', { style: `width:${v}%;background:${color}` }))];
  const box = (t, v, cls = '') => card(muted(t), h('span', { class: 'mid ' + cls }, money(v)));
  open(p.name, h('div', { class: 'card deep' }, h('div', { class: 'top' }, h('div', { class: 'grow' }, muted(p.place || 'بدون موقع'), h('div', {}, 'العقد: ' + money(p.value || 0))), ring(Number(p.progress) || 0, (p.progress || 0) + '%'))),
    h('div', { class: 'g2' }, box('المستلم', p.received || 0, 'green'), box('المصروف', p.spent || 0, 'red'), box('بيدك', (p.received || 0) - (p.spent || 0)), box('باقي على المالك', Math.max(0, (p.value || 0) - (p.received || 0)))),
    timePct !== null && card(meter('المدة المنقضية', timePct, '#7C5CC4'), meter('الإنجاز', Number(p.progress) || 0, '#1E6B47'), timePct > p.progress && h('span', { class: 'red' }, `متأخر ${timePct - p.progress} نقطة عن المدة`)),
    h('div', { class: 'g3' }, SECTIONS.map((name) => btn(`${name}${(p.sections[name] || []).length ? ' · ' + p.sections[name].length : ''}`, () => sectionView(p, name), 'chip'))),
    btn('تعديل البيانات', () => projectForm(p), 'light'), btn('استلمت من المالك', () => { close(); tab = 'owner'; render(); }, 'ok'));
}
function sectionView(p, name) {
  const list = (p.sections[name] = p.sections[name] || []);
  const text = field('أضف سطر', '', { placeholder: 'الوصف والمبلغ أو الكمية' });
  const again = () => { save(); render(); sectionView(p, name); };
  open(name, btn('← ' + p.name, () => projectView(p), 'line'), text.el, btn('إضافة', () => { if (text.input.value.trim()) { list.push({ id: uid(), text: text.input.value.trim(), done: false, at: Date.now() }); again(); } }),
    list.length ? list.map((x, i) => card(h('div', { class: 'top' }, h('button', { type: 'button', class: 'dot' + (x.done ? ' done' : ''), 'aria-label': 'تم', onclick: () => { x.done = !x.done; again(); } }, x.done ? '✓' : String(i + 1)), h('span', { class: 'grow' + (x.done ? ' done-text' : '') }, x.text), btn('حذف', () => { if (confirm('حذف السطر؟')) { list.splice(i, 1); again(); } }, 'line')))) : empty('لا توجد سطور بعد.'));
}
function partyForm(p) {
  const name = field('الاسم', p?.name), phone = field('الهاتف', p?.phone, { type: 'tel' }), job = field('نوع العمل', p?.job);
  const kind = select('الصنف', p?.kind || 'مقاول', ['مقاول', 'مورد', 'مستثمر', 'مالك', 'شخص'].map((k) => [k, k]));
  open('جهة', name.el, kind.el, phone.el, job.el, btn('حفظ', () => { if (!name.input.value.trim()) return alert('اكتب الاسم'); put('parties', { id: p?.id || uid(), name: name.input.value.trim(), phone: phone.input.value, job: job.input.value, kind: kind.input.value }); close(); commit(); }),
    p && btn('حذف', () => { if (confirm('حذف الجهة؟')) { drop('parties', p.id); close(); commit(); } }, 'line'));
}
function estateForm(x) {
  const kind = select('النوع', x?.kind || estateKind, ['عقار', 'إيجار', 'قسط', 'فرصة'].map((k) => [k, k]));
  const name = field('الاسم', x?.name), amount = field('المبلغ', x?.amount || '', { inputMode: 'numeric' }), share = field('حصتك %', x?.share || '', { inputMode: 'numeric' }), date = field('موعد الاستحقاق', dateValue(x?.date), { type: 'date' }), note = field('المساحة، الشركاء، ملاحظات', x?.note, { multi: true, rows: 3 });
  open('عقار أو استثمار', kind.el, name.el, amount.el, share.el, date.el, note.el, btn('حفظ', () => {
    if (!name.input.value.trim()) return alert('اكتب الاسم');
    const e = { id: x?.id || uid(), kind: kind.input.value, name: name.input.value.trim(), amount: num(amount.input.value), share: num(share.input.value), date: fromDate(date.input.value), note: note.input.value };
    put('estates', e);
    drop('tasks', 'estate-' + e.id);
    if (e.date > Date.now()) put('tasks', { id: 'estate-' + e.id, title: `${e.kind}: ${e.name}`, at: e.date, day: new Date(e.date).getDate(), repeat: e.kind === 'إيجار' ? 'monthly' : 'none', cat: 'مالية', done: false });
    estateKind = e.kind; close(); commit();
  }), x && btn('حذف', () => { if (confirm('حذف؟')) { drop('estates', x.id); drop('tasks', 'estate-' + x.id); close(); commit(); } }, 'line'));
}
function promiseForm() {
  const kind = select('النوع', promiseKind, ['وعد لي', 'وعدي', 'قرار'].map((k) => [k, k]));
  const who = field('المكلّف أو صاحب الوعد'), text = field('الوعد أو القرار'), date = field('موعد المتابعة', dateValue(dayStart(1)), { type: 'date' });
  open('وعد أو قرار', kind.el, who.el, text.el, date.el, btn('حفظ', () => {
    if (!text.input.value.trim()) return alert('اكتب النص');
    const p = { id: uid(), kind: kind.input.value, who: who.input.value.trim(), text: text.input.value.trim(), date: fromDate(date.input.value), state: '' };
    put('promises', p);
    if (p.date > Date.now()) put('tasks', { id: 'promise-' + p.id, title: `متابعة: ${p.who} ${p.text}`, at: p.date, day: new Date(p.date).getDate(), repeat: 'none', cat: 'مهمة', done: false });
    promiseKind = p.kind; close(); commit();
  }));
}

// ---------- backup, reports
function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const csv = (rows) => '\ufeff' + rows.map((r) => r.map((v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; }).join(',')).join('\r\n');
const backup = () => download('mishkat-backup.json', 'application/json', JSON.stringify(db));
function restore(e) {
  const file = e.target.files[0]; if (!file) return;
  file.text().then((t) => {
    const d = JSON.parse(t);
    if (!['tasks', 'notes', 'claims', 'projects', 'parties'].every((k) => Array.isArray(d[k]))) throw new Error('bad');
    if (confirm('ستُستبدل كل البيانات الحالية. متأكد؟')) { db = { ...EMPTY, ...d, settings: { ...db.settings, ...d.settings } }; broken = false; commit(); }
  }).catch(() => alert('الملف ليس نسخة صالحة'));
}

// ---------- sample data, clearly marked and removable; never sends notifications
const hasDemo = () => Object.keys(EMPTY).some((k) => db[k].some((x) => x.demo));
function fillDemo() {
  const at = (off, hr) => dayStart(off) + hr * 36e5, d = { demo: true };
  const add = (list, items) => items.forEach((x) => db[list].push({ ...d, id: uid(), ...x }));
  add('tasks', [['تسديد مستحقات المقاول', 0, 9, 'مالية', true], ['مكالمة أحمد', 0, 10, 'مكالمة'], ['اجتماع المستثمر', 0, 11, 'اجتماع'], ['مراجعة عقد الأرض', -1, 12, 'مهمة', true], ['زيارة موقع المشروع', 1, 16, 'زيارة']].map(([title, o, hr, cat, urgent]) => ({ title, at: at(o, hr), alerted: at(o, hr), day: 1, repeat: 'none', cat, urgent: !!urgent, done: false })));
  add('claims', [{ party: 'شركة النور', amount: 20000000, currency: 'IQD', dir: 'due', due: at(3, 9), reason: 'دفعة مشروع', payments: [{ id: uid(), amount: 5000000, at: at(-5, 10) }] }, { party: 'أبو علي (مقاول)', amount: 8000000, currency: 'IQD', dir: 'owe', due: at(1, 9), reason: 'أعمال الهيكل', payments: [] }]);
  add('projects', [{ name: 'مجمع الياسمين', place: 'بغداد', value: 450000000, received: 180000000, spent: 142000000, progress: 48, start: at(-146, 9), days: 240, sections: {} }, { name: 'دار السيد كريم', place: 'كربلاء', value: 120000000, received: 90000000, spent: 70000000, progress: 75, sections: {} }]);
  add('notes', [{ title: 'تابع مع المقاول', body: 'بخصوص الأعمال الإضافية', archived: false, at: Date.now() }]);
  add('parties', [{ name: 'أبو علي', phone: '', job: 'هيكل خرساني', kind: 'مقاول' }]);
  add('estates', [{ kind: 'عقار', name: 'أرض الشارع العام', amount: 150000000, share: 60, note: '300 متر' }, { kind: 'إيجار', name: 'محل الكرادة', amount: 1500000, date: at(6, 9) }]);
  add('promises', [{ kind: 'وعد لي', who: 'أبو علي', text: 'يكمل الصب', date: at(0, 9), state: '' }, { kind: 'وعدي', who: 'مورد الحديد', text: 'تسديد الدفعة', date: at(4, 9), state: '' }]);
  add('habits', [{ name: 'متابعة المقاول', marks: {} }, { name: 'مراجعة المقبوضات', marks: {} }]);
  commit(); cheer('امتلأ بأمثلة تجريبية');
}
function clearDemo() { if (!confirm('مسح الأمثلة التجريبية فقط؟')) return; for (const k of Object.keys(EMPTY)) db[k] = db[k].filter((x) => !x.demo); commit(); }
const demoCard = () => hasDemo() ? card(h('b', {}, 'أنت تشاهد أمثلة تجريبية'), btn('امسح الأمثلة', clearDemo, 'line')) : (db.tasks.every((t) => t.fixed) && !db.claims.length && !db.projects.length ? card(h('b', {}, 'التطبيق فارغ'), muted('شوف الشاشات مملوءة بأمثلة، وامسحها بأي وقت.'), btn('املأ بأمثلة تجريبية ✨', fillDemo, 'light')) : null);

// ---------- living scene, streak, points, habit cards
const SKY = {
  dawn: ['#C9BBF2', '#FBDDD6', '#FFD27A', 'صباح الخير'], day: ['#B9CCF5', '#EDE8FB', '#FFE08A', 'نهارك سعيد'],
  dusk: ['#8E72C4', '#F3B9B0', '#FF9F6B', 'مساء الخير'], night: ['#201640', '#4B3A7A', '#F4F2F8', 'مساء الخير'],
};
const phase = (h24) => (h24 >= 5 && h24 < 11 ? 'dawn' : h24 >= 11 && h24 < 16 ? 'day' : h24 >= 16 && h24 < 19 ? 'dusk' : 'night');
const activeDay = (key) => !!(db.settings.doneLog || {})[key] || db.habits.some((x) => x.marks[key]);
function streak() {
  let i = activeDay(dateValue(dayStart())) ? 0 : -1, n = 0;
  while (activeDay(dateValue(dayStart(i)))) { n++; i--; }
  return n;
}
const points = () => Object.values(db.settings.doneLog || {}).reduce((a, n) => a + n * 10, 0) + db.habits.reduce((a, x) => a + Object.values(x.marks).filter(Boolean).length * 5, 0);
function scene(pct) {
  const key = sceneTime(), [top, low, sun] = SKY[key], night = key === 'night', lake = db.settings.view === 'lake';
  const P = (d, fill, extra = {}) => svg('path', { d, fill, ...extra });
  const C = (cx, cy, r, fill, extra = {}) => svg('circle', { cx, cy, r, fill, ...extra });
  const cloud = (x, y, k, cls) => svg('g', { class: cls, opacity: night ? 0.18 : 0.85 }, C(x, y, 11 * k, '#fff'), C(x + 13 * k, y - 6 * k, 14 * k, '#fff'), C(x + 28 * k, y, 11 * k, '#fff'), svg('rect', { x, y, width: 28 * k, height: 11 * k, fill: '#fff' }));
  const tree = (x, y, k) => P(`M${x} ${y - 26 * k}l${9 * k} ${26 * k}h${-18 * k}z`, night ? '#2C4A52' : '#5E8F86');
  // the climber goes up the mountain as today's tasks get done
  const t = pct / 100, cx = 88 + 72 * t, cy = 168 - 108 * t;
  const grad = svg('linearGradient', { id: 'sky', x1: 0, y1: 0, x2: 0, y2: 1 }, svg('stop', { offset: 0, 'stop-color': top }), svg('stop', { offset: 1, 'stop-color': low }));
  return svg('svg', { class: 'scene', viewBox: '0 0 400 230', preserveAspectRatio: 'xMidYMax slice', 'aria-hidden': 'true' }, svg('defs', {}, grad),
    svg('rect', { width: 400, height: 230, fill: 'url(#sky)' }),
    night ? svg('g', { class: 'stars' }, ...[[30, 30], [90, 18], [140, 46], [230, 20], [300, 60], [370, 26], [260, 44]].map(([x, y]) => C(x, y, 1.6, '#fff'))) : '',
    svg('g', { class: 'sun' }, C(62, 56, 30, sun, { opacity: 0.25 }), C(62, 56, 19, sun)),
    cloud(110, 50, 1, 'drift'), cloud(290, 34, 0.8, 'drift slow'),
    lake ? svg('g', {}, P('M0 165Q80 130 170 160T400 140V230H0z', night ? '#372A5C' : '#A9C7C0'), P('M0 168Q200 156 400 170V200H0z', night ? '#2F4A78' : '#A8CBEF'), P('M60 178h40M190 184h60M300 176h36', 'none', { stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', opacity: 0.6, class: 'drift' }))
      : svg('g', {},
    P('M0 180L70 92L120 145L160 52L230 150L300 80L400 185V230H0z', night ? '#46366F' : '#B7A6E3'),
    P('M160 52L141 93L155 87L164 97L174 85L186 90z', '#fff', { opacity: night ? 0.5 : 0.95 }),
    P('M0 190L90 130L180 185L290 125L400 180V230H0z', night ? '#372A5C' : '#9C87D4'),
    P('M88 168C130 150 105 130 135 112S140 80 160 60', 'none', { stroke: '#fff', 'stroke-width': 2, 'stroke-dasharray': '2 6' })),
    lake ? '' : svg('g', { class: 'bob' }, C(cx, cy - 12, 5, '#F2C9A5'), P(`M${cx - 6} ${cy - 6}h12v13h-12z`, '#3B2470'), C(cx + 9, cy - 1, 7, '#FFD27A', { opacity: 0.45 }), C(cx + 9, cy - 1, 3, '#FFE9A8')),
    P('M0 186Q100 168 200 188T400 182V230H0z', night ? '#28465A' : '#A9CDB4'),
    tree(24, 200, 1), tree(46, 208, 1.2), tree(245, 200, 0.9), tree(375, 204, 1.2), tree(352, 196, 0.8),
    P('M292 184h34v22h-34z', night ? '#6B5340' : '#C79A74'), P('M286 186l23-19 23 19z', '#7A4E6E'), P('M304 193h9v13h-9z', night ? '#FFE08A' : '#6E4A3A'),
    night ? '' : svg('g', { class: 'bob' }, P('M250 40l13 18-13 22-13-22z', '#F2A95B'), P('M250 40v40M237 58h26', 'none', { stroke: '#7A4E6E', 'stroke-width': 1 }), P('M250 80q10 16-2 28t4 30', 'none', { stroke: '#7A4E6E', 'stroke-width': 1 })),
    ...db.habits.filter((x) => x.marks[dateValue(dayStart())]).slice(0, 10).map((x, i) => svg('g', { class: 'bloom' }, P(`M${70 + i * 19} 214v-12`, 'none', { stroke: '#3F7A55', 'stroke-width': 2 }), C(70 + i * 19, 200, 5, ['#8F7BD8', '#F29C9C', '#FFD96B', '#7C9BE0'][i % 4]), C(70 + i * 19, 200, 1.8, '#fff'))),
    svg('g', { class: 'birds', stroke: night ? '#CBB8F5' : '#4A3F61', 'stroke-width': 1.5, fill: 'none' }, P('M200 70q5-6 10 0q5-6 10 0', 'none'), P('M225 82q4-5 8 0q4-5 8 0', 'none')));
}
const sceneTime = () => db.settings.time || phase(new Date().getHours());
const setPref = (k, v) => { db.settings[k] = v; commit(); };
function askName() { const n = prompt('اسمك', db.settings.name || ''); if (n !== null) setPref('name', n.trim()); }
function sceneBar() {
  const now = db.settings.time || '';
  return h('div', { class: 'scenebar' }, [['', 'تلقائي', '⏱️'], ['dawn', 'الصبح', '🌅'], ['day', 'الظهر', '☀️'], ['dusk', 'المغرب', '🌇'], ['night', 'الليل', '🌙']].map(([v, t, i]) => h('button', { type: 'button', class: v === now ? 'sel' : '', 'aria-label': t, onclick: () => setPref('time', v) }, i)),
    btn(db.settings.view === 'lake' ? '🏔️ جبل' : '🌊 بحيرة', () => setPref('view', db.settings.view === 'lake' ? '' : 'lake')));
}
function heroCard(done, total, left) {
  const d = new Date(), pct = total ? Math.round(100 * done / total) : 0, pts = points();
  return h('div', { class: 'living ' + sceneTime() }, scene(pct),
    h('div', { class: 'living-text' }, h('small', {}, `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`), h('button', { type: 'button', class: 'plain hello', onclick: askName }, h('h1', {}, SKY[sceneTime()][3] + (db.settings.name ? '، ' + db.settings.name : ''))),
      db.settings.word ? h('small', {}, `كلمتي لـ2027: ${db.settings.word}`) : db.settings.name ? null : h('small', {}, 'المس التحية وأضف اسمك'),
      h('span', {}, left ? `بقي ${left} لليوم` : done ? 'خلصت كل شي اليوم 🌟' : 'يومك فارغ')),
    h('div', { class: 'living-pills' }, h('span', {}, `🔥 ${streak()} يوم متواصل`), h('span', {}, `⭐ ${pts} نقطة`), h('span', {}, `المستوى ${Math.floor(pts / 200) + 1}`)),
    h('div', { class: 'living-ring' }, ring(pct, `${done}/${total}`, 66, 'rgba(59,36,112,.2)', '#5B3A9E', '#3B2470')));
}
// starter habits, added once; each can be deleted from the habits screen
const STARTERS = [['شرب الماء', '💧', 8, 'أكواب', 1], ['المشي', '🚶', 30, 'دقيقة', 10], ['القراءة', '📖', 10, 'صفحات', 5], ['نوم كافٍ', '🌙', 8, 'ساعات', 1],
  ['متابعة الموقع', '🏗️', 1, '', 1], ['مراجعة الصندوق', '💰', 1, '', 1], ['الاتصال بالعائلة', '📞', 1, '', 1], ['دفتر الامتنان', '✏️', 1, '', 1]];
if (!db.settings.seededHabits && !broken) {
  db.settings.seededHabits = true;
  db.habits = [...db.habits, ...STARTERS.filter(([n]) => !db.habits.some((x) => x.name === n)).map(([name, icon, target, unitName, inc]) => ({ id: uid(), name, icon, target, unit: unitName, inc, marks: {}, count: {} }))];
  save();
}
let habitFilter = 'all';
const runOf = (x) => { let n = 0; for (let j = x.marks[dateValue(dayStart())] ? 0 : -1; x.marks[dateValue(dayStart(j))]; j--) n++; return n; };
function tapHabit(x) {
  const key = dateValue(dayStart()), target = x.target || 1;
  x.count = x.count || {};
  if (x.marks[key]) { x.marks[key] = false; x.count[key] = 0; return commit(); }
  x.count[key] = Math.min(target, (x.count[key] || 0) + (x.inc || 1));
  if (x.count[key] >= target) { x.marks[key] = true; commit(); cheer(db.habits.every((y) => y.marks[key]) ? 'كملت عاداتك كلها 🌟' : 'عاشت إيدك'); } else commit();
}
function habitCards() {
  const key = dateValue(dayStart()), doneN = db.habits.filter((x) => x.marks[key]).length;
  const shown = db.habits.filter((x) => habitFilter === 'all' || (habitFilter === 'done') === !!x.marks[key]);
  return h('div', { class: 'card habits' }, h('div', { class: 'top' }, h('div', { class: 'grow' }, h('h2', {}, 'العادات'), muted(`${doneN} من ${db.habits.length} مكتملة`)), btn('+ عادة', () => go('habits'), 'line')),
    chips([['all', 'الكل'], ['todo', 'الباقي'], ['done', 'المنجز']], habitFilter, (v) => { habitFilter = v; render(); }),
    h('div', { class: 'g2' }, shown.map((x) => {
      const i = db.habits.indexOf(x), on = !!x.marks[key], target = x.target || 1, c = on ? target : (x.count || {})[key] || 0, run = runOf(x);
      return h('button', { type: 'button', class: `habit h${i % 6}${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick: () => tapHabit(x) },
        h('i', { class: 'fillup', style: `height:${Math.round(100 * c / target)}%` }),
        h('span', { class: 'ico' }, x.icon || '🌿'), h('span', { class: 'tick' }, on ? '✓' : ''), h('b', {}, x.name),
        h('small', {}, target > 1 ? `${c} / ${target} ${x.unit}` : on ? 'تم اليوم' : 'ليس بعد'),
        h('small', {}, `🔥 ${run} · ${run >= 7 ? '🌻' : run >= 3 ? '🌷' : '🌱'}`),
        h('span', { class: 'dots' }, Array.from({ length: 7 }, (_, k) => h('i', { class: x.marks[dateValue(dayStart(k - 6))] ? 'f' : '' }))));
    })), !shown.length && muted('ماكو شي هنا.'));
}

// ---------- today's plan, focus timer, journal
let focusEnd = 0, focusLen = 25, focusTimer;
const clock = (sec) => `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
const focusLeft = () => (focusEnd ? Math.max(0, Math.round((focusEnd - Date.now()) / 1000)) : focusLen * 60);
function focusTick() {
  const el = document.getElementById('timer');
  if (el) el.textContent = clock(focusLeft());
  if (focusEnd && focusLeft() === 0) { focusEnd = 0; clearInterval(focusTimer); cheer('خلصت جلسة التركيز'); render(); }
}
function planCards() {
  const key = dateValue(Date.now()), plan = (db.settings.plan || {})[key] || [], journal = (db.settings.journal || {})[key] || {};
  const keep = (next) => setPref('plan', { ...db.settings.plan, [key]: next });
  const note = (patch) => setPref('journal', { ...db.settings.journal, [key]: { ...journal, ...patch } });
  const item = field('أولوية جديدة'), thanks = field('شنو الشي الحلو اليوم؟', journal.text || '', { multi: true, rows: 2 });
  return [
    card(h('div', { class: 'top' }, h('h2', { class: 'grow' }, 'خطة اليوم'), muted(`${plan.filter((x) => x.done).length} من ${plan.length}`)),
      plan.map((x, i) => h('div', { class: 'top' }, h('button', { type: 'button', class: 'dot' + (x.done ? ' done' : ''), 'aria-label': x.text, onclick: () => keep(plan.map((y, j) => (j === i ? { ...y, done: !y.done } : y))) }, x.done ? '✓' : String(i + 1)), h('span', { class: 'grow' + (x.done ? ' done-text' : '') }, x.text), btn('×', () => keep(plan.filter((_, j) => j !== i)), 'plain'))),
      item.el, btn('أضف', () => { const v = item.input.value.trim(); if (v) keep([...plan, { text: v, done: false }]); }, 'light')),
    h('div', { class: 'card center' }, h('h2', {}, 'مؤقت التركيز ⏳'), h('span', { id: 'timer', class: 'timer', dir: 'ltr' }, clock(focusLeft())),
      chips([15, 25, 45].map((m) => [m, `${m} دقيقة`]), focusLen, (v) => { focusLen = v; focusEnd = 0; clearInterval(focusTimer); render(); }),
      btn(focusEnd ? 'إيقاف' : 'ابدأ', () => { clearInterval(focusTimer); if (focusEnd) focusEnd = 0; else { focusEnd = Date.now() + focusLen * 60000; focusTimer = setInterval(focusTick, 1000); } render(); })),
    card(h('h2', {}, 'دفتر اليوم ✨'), chips(['😄', '🙂', '😐', '😔', '😫'].map((m) => [m, m]), journal.mood, (v) => note({ mood: v })), thanks.el, btn('احفظ', () => { note({ text: thanks.input.value.trim() }); cheer('انحفظ'); }, 'light'))];
}

// ---------- vision board photos (shrunk so they fit in the phone's storage)
function addPhoto(e) {
  const file = e.target.files[0]; if (!file) return;
  const url = URL.createObjectURL(file), img = new Image();
  img.onload = () => {
    const k = Math.min(1, 500 / Math.max(img.width, img.height)), c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    setPref('vision', [...(db.settings.vision || []), { id: uid(), src: c.toDataURL('image/jpeg', 0.7) }]);
  };
  img.onerror = () => { URL.revokeObjectURL(url); alert('تعذّر فتح الصورة'); };
  img.src = url;
}
function visionCard() {
  const list = db.settings.vision || [];
  return card(h('h2', {}, 'لوحة الطموح 🖼️'), list.length ? h('div', { class: 'vision' }, list.map((x) => h('button', { type: 'button', 'aria-label': 'حذف الصورة', onclick: () => { if (confirm('حذف الصورة؟')) setPref('vision', list.filter((y) => y.id !== x.id)); } }, h('img', { src: x.src, alt: '' })))) : muted('أضف صور أحلامك: بيت، سفرة، مشروع.'),
    h('label', {}, 'أضف صورة', h('input', { type: 'file', accept: 'image/*', onchange: addPhoto })));
}

// ---------- health
const WORKOUTS = ['مشي', 'ركض', 'جيم', 'يوغا', 'سباحة', 'دراجة'];
let sport = 'مشي', minutes = 30;
const healthDay = (key = dateValue(Date.now())) => ({ water: 0, sleep: 0, steps: 0, workouts: [], ...(db.settings.health || {})[key] });
function setHealth(patch) { const key = dateValue(Date.now()); db.settings.health = { ...db.settings.health, [key]: { ...healthDay(key), ...patch } }; commit(); }
function glass(n) {
  const fill = Math.min(1, n / 8) * 100;
  return svg('svg', { width: 96, height: 130, viewBox: '0 0 96 130', 'aria-hidden': 'true' },
    svg('rect', { x: 18, y: 122 - fill, width: 60, height: fill, fill: '#9DB8F0', class: 'water' }),
    svg('path', { d: 'M14 18L20 122Q21 126 26 126H70Q75 126 76 122L82 18', fill: 'none', stroke: '#8B76C9', 'stroke-width': 4, 'stroke-linecap': 'round' }),
    svg('path', { d: 'M56 4L44 104', stroke: '#F29C9C', 'stroke-width': 6, 'stroke-linecap': 'round' }), svg('circle', { cx: 80, cy: 20, r: 12, fill: '#FFD96B' }));
}

// ---------- money of the month
const BUDGET = [['البيت', '#E98C7C'], ['الأكل', '#3B2470'], ['النقل', '#7C9BE0'], ['العمل', '#7C5CC4'], ['أخرى', '#6FAE88']];
function monthCards() {
  const month = dateValue(Date.now()).slice(0, 7), all = db.settings.ledger || [], list = all.filter((x) => dateValue(x.at).startsWith(month));
  const total = (t) => list.filter((x) => x.type === t).reduce((a, x) => a + x.amount, 0), inS = total('in'), outS = total('out');
  const type = select('النوع', 'out', [['out', 'صرف'], ['in', 'وارد']]), cat = select('الصنف', 'البيت', BUDGET.map(([c]) => [c, c]));
  const title = field('الوصف'), amount = field('المبلغ', '', { inputMode: 'numeric' });
  const limits = db.settings.budget || {}, spent = (c) => list.filter((x) => x.type === 'out' && x.cat === c).reduce((a, x) => a + x.amount, 0);
  const days = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate(), calm = db.settings.nospend || {};
  return [
    h('div', { class: 'card' }, h('h2', {}, 'هذا الشهر'), h('div', { class: 'g2' }, h('div', { class: 'stat in' }, muted('داخل'), h('div', { class: 'mid' }, money(inS))), h('div', { class: 'stat out' }, muted('طالع'), h('div', { class: 'mid' }, money(outS)))),
      h('div', { class: 'top stat' }, h('div', { class: 'grow' }, muted('الباقي للصرف أو التوفير'), h('div', { class: 'big', dir: 'ltr' }, money(inS - outS))), h('span', { class: 'pig' }, '🐷')),
      h('div', { class: 'row' }, type.el, cat.el), title.el, amount.el,
      btn('أضف', () => { const n = num(amount.input.value); if (!(n > 0)) return alert('اكتب المبلغ'); db.settings.ledger = [{ id: uid(), type: type.input.value, cat: cat.input.value, title: title.input.value.trim(), amount: n, at: Date.now() }, ...all]; commit(); cheer('انسجل'); }),
      list.slice(0, 5).map((x) => h('div', { class: 'top' }, h('span', { class: 'grow' }, x.title || x.cat), h('b', { class: x.type === 'in' ? 'green' : 'red' }, money(x.amount)), btn('×', () => { if (confirm('حذف الحركة؟')) { db.settings.ledger = all.filter((y) => y.id !== x.id); commit(); } }, 'plain')))),
    h('div', { class: 'card' }, h('h2', {}, 'الميزانية'), muted('المس الصنف حتى تحدد حدّه'), BUDGET.map(([c, color]) => { const v = spent(c), max = limits[c] || 0;
      return h('button', { type: 'button', class: 'plain', style: 'flex-direction:column;align-items:stretch;gap:2px', onclick: () => { const n = prompt(`حد ${c} الشهري بالدينار`, max || ''); if (n !== null) { db.settings.budget = { ...limits, [c]: num(n) }; commit(); } } },
        h('span', { class: 'top' }, h('span', { class: 'grow' }, c), h('small', { class: max && v > max ? 'red' : '' }, `${money(v)} / ${max ? money(max) : '—'}`)), h('span', { class: 'bar' }, h('i', { style: `width:${max ? Math.min(100, 100 * v / max) : 0}%;background:${color}` }))); })),
    h('div', { class: 'card' }, h('h2', {}, 'أيام بلا إنفاق'), muted(`${Object.keys(calm).filter((k) => k.startsWith(month) && calm[k]).length} هذا الشهر`), h('div', { class: 'g7' }, Array.from({ length: days }, (_, i) => { const key = `${month}-${pad(i + 1)}`;
      return btn(String(i + 1), () => { db.settings.nospend = { ...calm, [key]: !calm[key] }; commit(); }, 'chip day' + (calm[key] ? ' sel' : '')); })))];
}
function jarCard() {
  const j = db.settings.jar || { goal: 0, saved: 0 }, pct = j.goal ? Math.min(100, Math.round(100 * j.saved / j.goal)) : 0;
  const amount = field('المبلغ', '', { inputMode: 'numeric' }), goal = field('الهدف بالدينار', j.goal || '', { inputMode: 'numeric' });
  const move = (sign) => { const n = num(amount.input.value); if (!(n > 0)) return alert('اكتب المبلغ'); if (sign < 0 && n > j.saved) return alert('المبلغ أكبر من الموجود بالحصالة'); db.settings.jar = { ...j, saved: j.saved + sign * n }; commit(); cheer(sign > 0 ? 'انضاف للحصالة' : 'انسحب من الحصالة'); };
  const setGoal = btn('احفظ الهدف', () => { db.settings.jar = { ...j, goal: num(goal.input.value) }; commit(); }, 'line');
  return card(h('h2', {}, 'الحصالة 🏺'), h('div', { class: 'top' }, h('div', { class: 'jar' }, h('i', { style: `height:${pct}%` }), h('span', { class: 'coin' }, '🪙')), h('div', { class: 'grow' }, h('div', { class: 'big' }, money(j.saved)), muted(j.goal ? `${pct}% من ${money(j.goal)}` : 'حدد هدفك'))),
    amount.el, h('div', { class: 'row' }, btn('+ أضف', () => move(1), 'ok'), btn('اسحب', () => move(-1), 'line')), h('details', {}, h('summary', {}, 'تغيير الهدف'), goal.el, setGoal));
}

// ---------- screens
// ---------- staff attendance: one record per person per day, so repeated taps never double count
let staffMode = 'day', staffDay = '', staffFrom = '', staffTo = '';
const STATUS = [['in', 'حاضر'], ['out', 'غايب'], ['leave', 'إجازة']];
const LATE = [[0, 'بالوقت'], [1, 'دقيقة'], [30, 'نص ساعة'], [60, 'ساعة']];
const lateText = (m) => [Math.floor(m / 60) && `${Math.floor(m / 60)} ساعة`, m % 60 && `${m % 60} دقيقة`].filter(Boolean).join(' و') || 'ماكو';
function mark(day, id, rec) {
  const d = { ...(db.attend || {})[day] };
  if (rec) d[id] = rec; else delete d[id];
  db.attend = { ...db.attend, [day]: d }; commit();
}
// the pay cycle runs from the 12th to the 11th of the next month
function payCycle() {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth() - (d.getDate() < 12 ? 1 : 0);
  return [dateValue(new Date(y, m, 12).getTime()), dateValue(new Date(y, m + 1, 11).getTime())];
}
function periodRows(from, to) {
  const days = Object.entries(db.attend || {}).filter(([k]) => k >= from && k <= to);
  return (db.staff || []).map((p) => {
    const r = days.map(([, d]) => d[p.id]).filter(Boolean), count = (k) => r.filter((x) => x.s === k).length;
    return { p, came: count('in'), absent: count('out'), leave: count('leave'), times: r.filter((x) => x.late > 0).length, late: r.reduce((a, x) => a + (x.late || 0), 0) };
  }).filter((x) => !x.p.gone || x.came + x.absent + x.leave);
}
function staffView() {
  const today = dateValue(Date.now()), day = staffDay || today, cycle = payCycle(), from = staffFrom || cycle[0], to = staffTo || cycle[1];
  const staff = (db.staff || []).filter((p) => !p.gone), marks = (db.attend || {})[day] || {};
  const top = [header('حضور الموظفين', 'more'), chips([['day', 'تسجيل اليوم'], ['month', 'الخلاصة التراكمية']], staffMode, (v) => { staffMode = v; render(); })];
  if (staffMode === 'month') {
    const rows = periodRows(from, to);
    const pickDate = (label, value, set) => h('label', {}, label, h('input', { type: 'date', value, onchange: (e) => { set(e.target.value); render(); } }));
    return [top, h('div', { class: 'row' }, pickDate('من يوم', from, (v) => { staffFrom = v; }), pickDate('لغاية يوم', to, (v) => { staffTo = v; })),
      rows.length ? rows.map((x) => card(h('h2', {}, x.p.name), h('div', { class: 'g3' }, [['داوم', x.came, 'green'], ['غاب', x.absent, 'red'], ['إجازة', x.leave, '']].map(([l, v, c]) => h('div', { class: 'center' }, h('span', { class: 'big ' + c }, String(v)), h('small', {}, l)))),
        muted(x.times ? `تأخر ${x.times} مرة · المجموع ${lateText(x.late)}` : 'ما متأخر'))) : empty('بعد ما أكو أسماء.'),
      rows.length > 0 && btn('تنزيل الخلاصة (Excel)', () => download(`mishkat-attendance-${from}-${to}.csv`, 'text/csv', csv([['الموظف', 'أيام الدوام', 'أيام الغياب', 'أيام الإجازة', 'مرات التأخير', 'دقائق التأخير'], ...rows.map((x) => [x.p.name, x.came, x.absent, x.leave, x.times, x.late])])))];
  }
  const names = field('أضيفي أسماء (كل اسم بسطر)', '', { multi: true, rows: 3 });
  const add = () => {
    const have = new Set(staff.map((p) => p.name));
    const fresh = [...new Set(names.input.value.split('\n').map((n) => n.trim()).filter(Boolean))].filter((n) => !have.has(n));
    if (!fresh.length) return;
    db.staff = [...(db.staff || []), ...fresh.map((name) => ({ id: uid(), name }))]; commit();
  };
  const person = (p) => {
    const r = marks[p.id];
    const other = r?.late > 0 && !LATE.some(([m]) => m === r.late);
    return card(h('div', { class: 'top' }, h('b', { class: 'grow' }, p.name), h('div', {}, btn('حذف', () => { if (confirm(`حذف ${p.name} من القائمة؟ سجله القديم يبقى بالخلاصة.`)) { p.gone = true; commit(); } }, 'line'))),
      chips(STATUS, r?.s, (v) => mark(day, p.id, r?.s === v ? null : { s: v, late: 0 })),
      r?.s === 'in' && h('small', {}, 'التأخير:'),
      r?.s === 'in' && chips([...LATE, [-1, other ? lateText(r.late) : 'غير وقت']], other ? -1 : r.late, (v) => {
        if (v === -1) { const t = prompt('كم دقيقة تأخر؟', r.late || ''); if (t === null) return; v = Math.min(1440, Math.round(num(t))); }
        mark(day, p.id, { s: 'in', late: v });
      }));
  };
  const n = (k) => staff.filter((p) => marks[p.id]?.s === k).length;
  return [top, h('label', {}, 'اليوم', h('input', { type: 'date', value: day, max: today, onchange: (e) => { staffDay = e.target.value === today ? '' : e.target.value; render(); } })),
    staff.length > 0 && card(h('b', {}, `حاضر ${n('in')} · غايب ${n('out')} · إجازة ${n('leave')} · ما مسجل ${staff.length - n('in') - n('out') - n('leave')}`),
      btn('الباقين كلهم حاضرين ✅', () => { const d = { ...marks }; staff.forEach((p) => { d[p.id] ||= { s: 'in', late: 0 }; }); db.attend = { ...db.attend, [day]: d }; commit(); }, 'ok')),
    staff.map(person), card(names.el, btn('إضافة', add))];
}
const views = {
  staff: staffView,
  today() {
    const due = dueToday(), done = doneToday(), total = due.length + done;
    return [heroCard(done, total, due.length),
      h('div', { class: 'sections' }, [['health', '💧', 'الصحة'], ['money', '💰', 'المالية'], ['goals', '⛰️', 'الأهداف'], ['calendar', '📅', 'التقويم'], ['year', '🔵', 'سنتي'], ['reset', '🌿', 'ترتيب الشهر'], ['staff', '👥', 'الحضور']].map(([k, i, t]) => btn([h('span', { class: 'ico' }, i), h('span', {}, t)], () => go(k), 'chip'))),
      sceneBar(), habitCards(), planCards(), pushCard(), demoCard(),
      h('div', { class: 'top' }, h('h2', { class: 'grow' }, 'ثوابت الشهر 📌'), btn('كل الثوابت', () => go('fixed'), 'line')),
      fixedList().slice(0, 2).map(fixedCard),
      h('div', { class: 'g4' }, btn('🔔 تذكير', () => taskForm(), 'chip'), btn('📝 ملاحظة', quickNote, 'chip'), btn('💵 مبلغ', () => claimForm(), 'chip'), btn('📌 ثابت', () => fixedForm(), 'chip')),
      h('div', { class: 'top' }, h('h2', { class: 'grow' }, 'أهم 3 أمور'), btn('أمر واحد ✦', () => go('focus'), 'light')),
      due.length ? due.slice(0, 3).map(taskCard) : empty('لا شيء عاجل. أضف تذكيراً.'),
      btn('+ تذكير جديد', () => taskForm()),
      h('div', { class: 'g2' }, tile('ساعة الالتزامات', 'يومك في دائرة', () => go('dial'), 'deep'), tile('ميزان الأيام', 'شنو يدخل ويطلع', () => go('cash'), 'light'),
        tile('لوحتي', 'كيف يومك؟', () => go('board')), tile('كل الأقسام', 'العقارات، الوعود، التقارير', () => go('more'))),
      tile('استلمت من المالك؟', 'سجّل المبلغ وأرسل التبليغ', () => go('owner'), 'ok')];
  },
  dashboard() {
    const t = todo(), late = t.filter((x) => x.at < Date.now()).length, next = t.filter((x) => x.at >= Date.now()).sort((a, b) => a.at - b.at)[0];
    const due = sum('due', 'IQD'), owe = sum('owe', 'IQD'), max = Math.max(due, owe, 1), note = db.notes.find((n) => !n.archived);
    const stat = (v, l, cls, k) => h('button', { type: 'button', class: 'tile', style: 'align-items:center', onclick: () => go(k) }, h('span', { class: 'big ' + cls }, String(v)), h('small', {}, l));
    const money2 = (label, v, color, dir) => [h('button', { type: 'button', class: 'plain', onclick: () => { claimDir = dir; go('money'); } }, h('span', { style: 'flex:1' }, label), h('b', {}, money(v))), h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(100 * v / max)}%;background:${color}` }))];
    return [h('div', { class: 'top' }, h('h1', { class: 'grow' }, 'لوحة التحكم'), btn(`الإشعارات (${late})`, () => go('alerts'), ''), btn('المزيد', () => go('more'), 'light')),
      h('button', { type: 'button', class: 'card deep plain', style: 'padding:14px;align-items:flex-start', onclick: () => go('calendar') }, muted(next ? 'أقرب تذكير، ' + when(next.at) : 'أقرب تذكير'), h('b', {}, next ? next.title : 'لا يوجد')),
      h('div', { class: 'g3' }, stat(doneToday(), 'أنجزت اليوم', 'green', 'today'), stat(t.length, 'متبقية', '', 'calendar'), stat(late, 'متأخرة', 'red', 'alerts')),
      card(h('h2', {}, 'الأموال (دينار)'), money2('مستحقاتي', due, '#1E6B47', 'due'), money2('التزاماتي', owe, '#B3261E', 'owe')),
      card(h('h2', {}, 'المشاريع الجارية'), db.projects.length ? h('div', { class: 'g3' }, db.projects.map((p) => h('button', { type: 'button', class: 'plain', style: 'flex-direction:column;justify-content:center', onclick: () => projectView(p) }, ring(Number(p.progress) || 0, (p.progress || 0) + '%', 86, 'var(--line)', '#7C5CC4', 'currentColor'), h('small', {}, p.name)))) : muted('لا توجد مشاريع بعد.')),
      h('button', { type: 'button', class: 'card plain', style: 'padding:14px;align-items:flex-start', onclick: () => go('notes') }, muted('آخر ملاحظة'), h('b', {}, note ? note.title || note.body : 'لا توجد'))];
  },
  alerts() {
    const list = todo().filter((t) => (!alertCat || (t.cat || 'مهمة') === alertCat) && t.at < dayStart(1)).sort((a, b) => a.at - b.at);
    return [header('مركز الإشعارات', 'dashboard'), chips([['', 'الكل'], ...CATS.map((c) => [c, c])], alertCat, (v) => { alertCat = v; render(); }),
      muted('اسحب البطاقة يميناً للإنجاز، ويساراً لتأجيل 15 دقيقة.'), list.length ? list.map(taskCard) : empty('✓ لا شيء ينتظرك هنا')];
  },
  dial() {
    const list = dueToday().slice(0, 10), sel = list.find((t) => t.id === dialSel) || list[0];
    const face = h('div', { class: 'dial' }, svg('svg', { width: 330, height: 330, viewBox: '0 0 330 330', 'aria-hidden': 'true' }, svg('circle', { cx: 165, cy: 165, r: 135, fill: 'none', stroke: '#4A3F61', 'stroke-width': 2 }), svg('circle', { cx: 165, cy: 165, r: 100, fill: 'none', stroke: '#B9A6E8', 'stroke-dasharray': '2 12' })));
    face.append(h('div', { style: 'position:absolute;inset:100px 80px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center' }, h('span', { class: 'big', dir: 'ltr' }, sel ? `${new Date(sel.at).getHours() % 12 || 12}:${pad(new Date(sel.at).getMinutes())}` : '✓'), muted(sel ? sel.cat || 'مهمة' : 'لا مواعيد')));
    list.forEach((t) => { const d = new Date(t.at), a = ((d.getHours() % 12) * 60 + d.getMinutes()) / 720 * 2 * Math.PI;
      face.append(h('button', { type: 'button', 'aria-label': t.title, dir: 'ltr', style: `left:${140 + 135 * Math.sin(a)}px;top:${140 - 135 * Math.cos(a)}px;background:${t.urgent ? '#B3261E' : '#4A3F61'};border:3px solid ${t === sel ? '#CBB8F5' : 'transparent'}`, onclick: () => { dialSel = t.id; render(); } }, `${d.getHours() % 12 || 12}:${pad(d.getMinutes())}`)); });
    return [header('ساعة الالتزامات', 'today'), h('div', { class: 'card night' }, muted('كل نقطة موعد بمكانه من الساعة. المسها.'), face), sel && taskCard(sel)];
  },
  cash() {
    const end = dayStart(cashDay + 1), items = db.claims.filter((c) => c.currency === 'IQD' && c.amount > paid(c) && c.due && c.due < end).map((c) => ({ title: c.party, at: c.due, v: (c.dir === 'due' ? 1 : -1) * (c.amount - paid(c)) }))
      .concat(db.estates.filter((e) => e.amount && e.date && e.date < end && (e.kind === 'إيجار' || e.kind === 'قسط')).map((e) => ({ title: e.name, at: e.date, v: (e.kind === 'إيجار' ? 1 : -1) * e.amount }))).sort((a, b) => a.at - b.at);
    const inS = items.filter((x) => x.v > 0).reduce((a, x) => a + x.v, 0), outS = items.filter((x) => x.v < 0).reduce((a, x) => a - x.v, 0);
    const range = h('input', { type: 'range', min: 0, max: 30, value: cashDay, 'aria-label': 'عدد الأيام', onchange: (e) => { cashDay = Number(e.target.value); render(); } });
    return [header('ميزان الأيام', 'today'), h('div', { class: 'card deep' }, muted(`الصافي المتوقع خلال ${cashDay} يوم`), h('span', { class: 'big', dir: 'ltr' }, (inS - outS > 0 ? '+' : '') + money(inS - outS)), h('span', {}, inS < outS ? 'انتبه: الطالع أكثر من الداخل' : 'الداخل يغطي الطالع')),
      h('h2', {}, 'حرّك لترى الأيام القادمة'), range, h('div', { class: 'g2' }, card(muted('راح يدخل'), h('span', { class: 'mid green' }, money(inS))), card(muted('راح يطلع'), h('span', { class: 'mid red' }, money(outS)))),
      items.length ? items.map((x) => card(h('div', { class: 'top' }, h('span', { class: 'grow' }, h('b', {}, x.title), h('br'), muted(when(x.at).split(' · ')[0])), h('b', { class: x.v > 0 ? 'green' : 'red', dir: 'ltr' }, (x.v > 0 ? '+' : '-') + money(Math.abs(x.v)))))) : empty('لا مواعيد مالية بهذه الفترة.'), muted('توقع حسب مواعيد الاستحقاق، بالدينار.')];
  },
  board() {
    const modes = [['هادئ', '😌', 'يوم مناسب لمراجعة العقود والقرارات.'], ['مزدحم', '😵', 'أعرض لك أمراً واحداً فقط، الأهم.'], ['ميداني', '👷', 'أقدّم الزيارات والمكالمات.'], ['مالي', '💰', 'أعرض القبض والتسديد.']];
    const m = db.settings.mood, key = dateValue(Date.now()), calls = db.settings.calls[key] || 0;
    let list = dueToday(); if (m === 1) list = list.slice(0, 1); if (m === 2) list = list.filter((t) => t.cat === 'زيارة' || t.cat === 'مكالمة'); if (m === 3) list = list.filter((t) => t.cat === 'مالية');
    return [header('لوحتي', 'today', btn('متابعاتي', () => go('habits'), 'light')), h('div', { class: 'card soft' }, h('h2', {}, 'كيف يومك؟ اختر، وأرتّب لك'), h('div', { class: 'g4' }, modes.map((x, i) => btn(h('span', {}, h('span', { style: 'font-size:28px' }, x[1]), h('br'), x[0]), () => { db.settings.mood = i; commit(); }, 'chip' + (i === m ? ' sel' : '')))), muted(modes[m][2])),
      card(h('b', {}, 'مكالمات اليوم'), h('span', { class: 'big', dir: 'ltr' }, `${calls} / 5`), h('div', { class: 'bar' }, h('i', { style: `width:${Math.min(100, calls * 20)}%` })), btn('+ أتممت مكالمة', () => { db.settings.calls[key] = calls + 1; commit(); if (calls + 1 === 5) cheer('أكملت هدف المكالمات'); })),
      list.length ? list.map(taskCard) : empty('لا شيء في هذا الوضع.')];
  },
  habits() {
    const now = new Date(), today = now.getDay(), letters = ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'];
    let count = 0;
    const rows = db.habits.map((x) => {
      const days = letters.map((l, i) => { const key = dateValue(dayStart(i - today)), on = !!x.marks[key]; if (on) count++;
        return h('button', { type: 'button', class: 'chip' + (on ? ' sel' : ''), style: `padding:0;flex-direction:column;gap:0;${on ? 'background:#1E6B47' : ''}`, disabled: i > today, 'aria-label': `${x.name} ${DAYS[i]}`, 'aria-pressed': String(on), onclick: () => { x.marks[key] = !on; commit(); } }, h('small', {}, l), h('span', {}, on ? '✓' : '·')); });
      return card(h('div', { class: 'top' }, h('b', { class: 'grow' }, x.name), btn('حذف', () => { if (confirm('حذف المتابعة؟')) { drop('habits', x.id); commit(); } }, 'line')), h('div', { class: 'g7' }, days));
    });
    const name = field('متابعة جديدة', '', { placeholder: 'مثلاً: تقرير الموقع' });
    const pct = db.habits.length ? Math.round(100 * count / (db.habits.length * (today + 1))) : 0;
    return [header('متابعاتي', 'board'), h('div', { class: 'card deep' }, h('div', { class: 'top' }, h('span', { class: 'grow' }, 'إنجاز هذا الأسبوع'), ring(pct, pct + '%'))), rows, card(name.el, btn('إضافة', () => { if (name.input.value.trim()) { put('habits', { id: uid(), name: name.input.value.trim(), marks: {} }); commit(); } }))];
  },
  owner() {
    const who = field('اسم المالك'), proj = field('المشروع'), amount = field('المبلغ المستلم', '', { inputMode: 'numeric' }), cur = select('العملة', 'IQD', [['IQD', 'دينار'], ['USD', 'دولار']]);
    const names = h('datalist', { id: 'projects' }, db.projects.map((p) => h('option', { value: p.name }))); proj.input.setAttribute('list', 'projects');
    const total = (c) => money(db.receipts.filter((r) => r.currency === c).reduce((a, r) => a + r.amount, 0));
    const list = db.receipts.map((r) => { const msg = `تم استلام مبلغ ${money(r.amount)} ${unit(r.currency)} من المالك ${r.who}\nالمشروع: ${r.project}\nالتاريخ: ${when(r.at)}`;
      return h('div', { class: 'card soft' }, h('div', { class: 'top' }, h('b', { class: 'grow' }, `${money(r.amount)} ${unit(r.currency)}`), h('b', { class: r.sent ? 'green' : 'red' }, r.sent ? 'أُبلغ ✓' : 'لم تُبلّغ')), h('div', { class: 'card pre' }, msg),
        !r.sent && h('div', { class: 'row' }, h('a', { class: 'btn', href: 'https://wa.me/?text=' + encodeURIComponent(msg) }, 'أرسل واتساب'), btn('تم، أرسلتها', () => { r.sent = true; commit(); }, 'line'))); });
    return [header('استلام من المالك', 'today'), h('div', { class: 'card deep' }, h('div', { class: 'g2' }, h('div', {}, muted('المستلم بالدينار'), h('div', { class: 'mid' }, total('IQD'))), h('div', {}, muted('بالدولار'), h('div', { class: 'mid' }, total('USD'))))),
      card(who.el, proj.el, names, h('div', { class: 'row' }, amount.el, cur.el), btn('أؤكد أني استلمت المبلغ', () => {
        const n = num(amount.input.value); if (!who.input.value.trim() || !proj.input.value.trim() || !(n > 0)) return alert('اكتب المالك والمشروع والمبلغ');
        put('receipts', { id: uid(), who: who.input.value.trim(), project: proj.input.value.trim(), amount: n, currency: cur.input.value, at: Date.now(), sent: false });
        const p = db.projects.find((x) => x.name === proj.input.value.trim()); if (p && cur.input.value === 'IQD') p.received = (p.received || 0) + n;
        commit(); cheer('سُجّل القبض'); }, 'ok')), list];
  },
  fixed() {
    const have = new Set(fixedList().map((t) => t.title)), total = fixedList().reduce((s, t) => s + (t.amount || 0), 0);
    const ideas = [['موعد الرواتب', 12], ['إيجار المكتب', 1], ['اشتراك المولدة', 5], ['الإنترنت', 1], ['قسط شهري', 15], ['أجور العمال', 28], ['كشف حساب المحاسب', 30]].filter((x) => !have.has(x[0]));
    return [header('الثوابت الشهرية', 'today'), total > 0 && h('div', { class: 'card deep' }, muted('مجموع المبالغ الثابتة كل شهر'), h('span', { class: 'big' }, money(total) + ' د.ع')),
      fixedList().map(fixedCard), btn('+ موعد ثابت', () => fixedForm()), ideas.length && h('h2', {}, 'إضافة سريعة'), h('div', { class: 'chips' }, ideas.map(([title, day]) => btn(`+ ${title}`, () => fixedForm(null, { title, day }), 'chip')))];
  },
  calendar() {
    const shownMonth = new Date(dayStart(calDay)), y = shownMonth.getFullYear(), m = shownMonth.getMonth();
    const offset = (date) => Math.round((date.setHours(0, 0, 0, 0) - dayStart()) / 864e5);
    const pick = (i) => { calDay = i; render(); };
    const days = [...['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'].map((l) => h('small', { class: 'center' }, l)), ...Array.from({ length: new Date(y, m, 1).getDay() }, () => h('span', {})),
      ...Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, k) => { const i = offset(new Date(y, m, k + 1)), from = dayStart(i), has = todo().some((t) => t.at >= from && t.at < dayStart(i + 1));
        return h('button', { type: 'button', class: 'chip day' + (i === calDay ? ' sel' : '') + (i === 0 ? ' now' : ''), onclick: () => pick(i) }, h('span', {}, String(k + 1), h('br'), h('small', {}, has ? '●' : ' '))); })];
    const month = card(h('div', { class: 'top' }, btn('‹ السابق', () => pick(offset(new Date(y, m - 1, 1))), 'line'), h('b', { class: 'grow center' }, `شهر ${m + 1} · ${y}`), btn('التالي ›', () => pick(offset(new Date(y, m + 1, 1))), 'line')), h('div', { class: 'g7' }, days));
    const list = todo().filter((t) => t.at >= (calDay ? dayStart(calDay) : 0) && t.at < dayStart(calDay + 1)).sort((a, b) => a.at - b.at);
    const prep = list.filter((t) => t.cat === 'اجتماع' || t.cat === 'مكالمة').map((t) => { const c = db.claims.filter((x) => x.party.length > 2 && t.title.includes(x.party) && x.amount > paid(x)), pr = db.promises.filter((x) => x.who.length > 2 && t.title.includes(x.who) && !x.state);
      return (c.length || pr.length) ? h('div', { class: 'card night' }, h('b', {}, 'قبل الموعد: ' + t.title), c.map((x) => muted(`${x.dir === 'owe' ? 'له بذمتك' : 'إلك بذمته'} ${money(x.amount - paid(x))} ${unit(x.currency)}`)), pr.map((x) => muted('وعد مفتوح: ' + x.text))) : null; });
    return [header('التقويم', 'today'), month, prep, list.length ? list.map(taskCard) : empty('لا مواعيد بهذا اليوم.'), btn('+ موعد', () => taskForm(null, { at: dayStart(calDay) + Math.max(10, calDay ? 10 : new Date().getHours() + 1) * 36e5 }))];
  },
  notes() {
    const list = h('div', { style: 'display:flex;flex-direction:column;gap:12px' });
    const fill = () => { const found = db.notes.filter((n) => n.archived === archived && (n.title + n.body).includes(query.trim())); list.replaceChildren(...(found.length ? found.map((n) => card(h('button', { type: 'button', class: 'plain', onclick: () => noteForm(n) }, h('span', {}, h('b', {}, n.title || 'بدون عنوان'), h('br'), muted(when(n.at)))))) : [empty('لا توجد ملاحظات.')])); };
    const q = field('بحث بالكلمات', query); q.input.oninput = () => { query = q.input.value; fill(); }; fill();
    return [h('h1', {}, 'المفكرة'), q.el, chips([[false, 'النشطة'], [true, 'الأرشيف']], archived, (v) => { archived = v; render(); }), h('div', { class: 'row' }, btn('ملاحظة سريعة ✦', quickNote, 'light'), btn('+ ملاحظة', () => noteForm())), list];
  },
  money() {
    const list = db.claims.filter((c) => c.dir === claimDir).sort((a, b) => (a.due || 9e15) - (b.due || 9e15));
    const side = (d, label) => h('button', { type: 'button', class: 'tile ' + (claimDir === d ? 'deep' : ''), onclick: () => { claimDir = d; render(); } }, h('small', {}, label), h('span', { class: 'mid' }, money(sum(d, 'IQD'))), h('small', {}, `د.ع  ·  ${money(sum(d, 'USD'))} $`));
    return [h('h1', {}, 'المالية'), h('div', { class: 'g2' }, side('due', '⬇ مستحقاتي'), side('owe', '⬆ التزاماتي')), jarCard(), monthCards(), h('h2', {}, 'الديون والمستحقات'), btn(claimDir === 'due' ? '+ مستحق لي' : '+ التزام عليّ', () => claimForm()), list.length ? list.map(claimCard) : empty(claimDir === 'due' ? 'لا توجد مستحقات لك مسجلة.' : 'لا توجد التزامات عليك مسجلة.')];
  },
  projects() {
    return [h('h1', {}, 'المشاريع'), btn('+ مشروع', () => projectForm()), db.projects.length ? db.projects.map((p) => h('button', { type: 'button', class: 'card deep plain', style: 'padding:16px', onclick: () => projectView(p) }, h('div', { class: 'top', style: 'width:100%' }, h('div', { class: 'grow' }, h('h2', {}, p.name), muted(p.place || ''), h('div', {}, 'المستلم ' + money(p.received || 0))), ring(Number(p.progress) || 0, (p.progress || 0) + '%')))) : empty('أضف أول مشروع.')];
  },
  parties() {
    return [header('المقاولون والموردون'), btn('+ جهة', () => partyForm()), db.parties.length ? db.parties.map((p) => { const left = db.claims.filter((c) => c.party === p.name).reduce((a, c) => a + c.amount - paid(c), 0);
      return card(h('button', { type: 'button', class: 'plain', onclick: () => partyForm(p) }, h('span', { style: 'flex:1' }, h('b', {}, p.name), h('br'), muted(`${p.kind || ''} · ${p.job || ''}`)), left ? h('b', {}, money(left)) : null), p.phone && h('a', { class: 'btn ok', href: 'https://wa.me/' + digits(p.phone).replace(/\D/g, '').replace(/^0/, '964') }, 'واتساب')); }) : empty('لا توجد جهات بعد.')];
  },
  estate() {
    const list = db.estates.filter((e) => e.kind === estateKind);
    return [header('العقارات والاستثمار'), chips(['عقار', 'إيجار', 'قسط', 'فرصة'].map((k) => [k, k]), estateKind, (v) => { estateKind = v; render(); }), btn('+ إضافة', () => estateForm()),
      list.length ? list.map((e) => card(h('button', { type: 'button', class: 'plain', onclick: () => estateForm(e) }, h('span', { style: 'flex:1' }, h('b', {}, e.name), h('br'), muted([e.date ? when(e.date).split(' · ')[0] : '', e.note].filter(Boolean).join(' · '))), h('span', {}, h('b', {}, money(e.amount || 0)), e.share ? h('div', { class: 'muted' }, `حصتك ${e.share}%`) : null)))) : empty('لا شيء هنا بعد.')];
  },
  promises() {
    const closed = db.promises.filter((p) => p.state), kept = closed.filter((p) => p.state === 'وفى').length, pct = closed.length ? Math.round(100 * kept / closed.length) : 0;
    const list = db.promises.filter((p) => p.kind === promiseKind);
    const settle = (p, state) => { p.state = state; const t = db.tasks.find((x) => x.id === 'promise-' + p.id); if (t) t.done = true; commit(); };
    return [header('القرارات والوعود'), h('div', { class: 'card deep' }, h('div', { class: 'top' }, h('div', { class: 'grow' }, h('h2', {}, 'ميزان الوعود'), muted(`${kept} نُفّذت من ${closed.length}`)), ring(pct, pct + '%'))),
      chips(['وعد لي', 'وعدي', 'قرار'].map((k) => [k, k]), promiseKind, (v) => { promiseKind = v; render(); }), btn('+ إضافة', promiseForm),
      list.length ? list.map((p) => card(h('b', {}, `${p.who} ${p.text}`), h('span', { class: !p.state && p.date < Date.now() ? 'red' : 'muted' }, p.state || 'المتابعة ' + when(p.date).split(' · ')[0]),
        !p.state && h('div', { class: 'row' }, btn('نُفّذ ✓', () => settle(p, 'وفى'), 'ok'), btn('ما نُفّذ', () => settle(p, 'لم ينفذ'), 'line')), btn('حذف', () => { if (confirm('حذف؟')) { drop('promises', p.id); commit(); } }, 'plain'))) : empty('لا شيء هنا بعد.')];
  },
  reports() {
    const q = field('ابحث بالجهة أو المبلغ أو المشروع'), out = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
    q.input.oninput = () => { const s = q.input.value.trim(); if (!s) return out.replaceChildren();
      const all = [...db.tasks.map((t) => ['تذكير', t.title]), ...db.notes.map((n) => ['ملاحظة', n.title + ' ' + n.body]), ...db.claims.map((c) => ['مالية', `${c.party} ${c.amount} ${c.reason || ''}`]), ...db.projects.map((p) => ['مشروع', p.name]), ...db.parties.map((p) => ['جهة', p.name]), ...db.estates.map((e) => ['عقار', e.name]), ...db.promises.map((p) => ['وعد', p.who + ' ' + p.text])].filter((x) => x[1].includes(s));
      out.replaceChildren(...(all.length ? all.slice(0, 30).map((x) => card(muted(x[0]), h('b', {}, x[1]))) : [empty('لا نتائج.')])); };
    return [header('البحث والتقارير'), q.el, out,
      btn('الموقف المالي (Excel)', () => download('mishkat-money.csv', 'text/csv', csv([['النوع', 'الجهة', 'الأصل', 'المسدد', 'المتبقي', 'العملة', 'السبب'], ...db.claims.map((c) => [c.dir === 'owe' ? 'التزام عليّ' : 'مستحق لي', c.party, c.amount, paid(c), c.amount - paid(c), c.currency, c.reason])]))),
      btn('تقرير المشاريع (Excel)', () => download('mishkat-projects.csv', 'text/csv', csv([['المشروع', 'الموقع', 'العقد', 'المستلم', 'المصروف', 'الإنجاز'], ...db.projects.map((p) => [p.name, p.place, p.value, p.received, p.spent, p.progress])])), 'light'),
      btn('طباعة أو حفظ PDF', () => print(), 'line')];
  },
  focus() {
    const list = dueToday(), t = list[0];
    let timer;
    const fill = h('i', {}), stop = () => { clearInterval(timer); fill.style.width = '0'; };
    const hold = t && h('button', { type: 'button', class: 'hold', oncontextmenu: (e) => e.preventDefault(), onpointerdown: () => { let p = 0; clearInterval(timer); timer = setInterval(() => { p += 4; fill.style.width = p + '%'; if (p >= 100) { clearInterval(timer); finish(t); } }, 40); }, onpointerup: stop, onpointerleave: stop, onpointercancel: stop, onkeydown: (e) => { if (e.key === 'Enter') finish(t); } }, fill, h('span', {}, 'اضغط مطولاً للإنجاز'));
    const done = doneToday(), glow = Math.min(0.85, 0.08 + done * 0.2);
    return [header('أمر واحد', 'today'), h('div', { class: 'card night', style: 'border-radius:180px 180px 28px 28px;align-items:center;text-align:center;padding:44px 20px' },
      svg('svg', { width: 150, height: 150, viewBox: '0 0 150 150', 'aria-hidden': 'true' }, svg('circle', { cx: 75, cy: 75, r: 72, fill: '#B9A6E8', opacity: glow }), svg('path', { d: 'M75 35c16 20 24 32 24 46a24 24 0 0 1-48 0c0-14 8-26 24-46z', fill: '#F4DFA8' })),
      muted(t ? `باقي ${list.length}` : 'ما بقى شي'), h('h1', {}, t ? t.title : 'خلصت كلشي 🌟'), t && muted(when(t.at))), hold, t && btn('ليس الآن', () => snooze(t, 60), 'line')];
  },
  health() {
    const d = healthDay(), goalSteps = 8000, week = Array.from({ length: 7 }, (_, i) => ({ date: new Date(dayStart(i - 6)), v: healthDay(dateValue(dayStart(i - 6))) }));
    const weekWorkouts = week.reduce((a, x) => a + x.v.workouts.length, 0);
    const sleep = h('input', { type: 'range', min: 0, max: 12, step: 0.5, value: d.sleep, 'aria-label': 'ساعات النوم', onchange: (e) => setHealth({ sleep: Number(e.target.value) }) });
    return [h('div', { class: 'top' }, h('h1', { class: 'grow' }, 'الصحة'), h('b', {}, `${weekWorkouts} / 3 تمارين`)),
      h('div', { class: 'g2' },
        h('div', { class: 'card tint-blue center' }, h('b', {}, 'الماء'), h('button', { type: 'button', class: 'plain', 'aria-label': 'أضف كوب', onclick: () => setHealth({ water: d.water + 1 }) }, glass(d.water)), h('span', { class: 'mid' }, `${d.water} / 8`), muted('المس الكأس'), btn('تراجع', () => setHealth({ water: Math.max(0, d.water - 1) }), 'line')),
        h('div', { class: 'card tint-green center' }, h('b', {}, 'النوم'), ring(Math.min(100, d.sleep / 8 * 100), `${d.sleep}h`, 130, 'var(--line)', '#3B2470', 'currentColor'), sleep, muted('اسحب · الهدف 8'))),
      h('div', { class: 'card center' }, h('b', {}, 'الخطوات'), ring(Math.min(100, d.steps / goalSteps * 100), String(d.steps), 140, 'var(--line)', '#5B3A9E', 'currentColor'), h('div', { class: 'walk' }, Array.from({ length: 10 }, (_, i) => h('span', { class: i < Math.round(d.steps / 800) ? 'f' : '' }, '👣'))),
        h('div', { class: 'row', style: 'width:100%' }, btn('+ 1000', () => setHealth({ steps: d.steps + 1000 }), 'light'), btn('تصفير', () => setHealth({ steps: 0 }), 'line'))),
      card(h('h2', {}, 'التمارين'), chips(WORKOUTS.map((w) => [w, w]), sport, (v) => { sport = v; render(); }), chips([15, 30, 45, 60, 90].map((m) => [m, `${m} د`]), minutes, (v) => { minutes = v; render(); }),
        btn('سجّل التمرين', () => { setHealth({ workouts: [...d.workouts, { sport, minutes }] }); cheer('عفية'); }), h('div', { class: 'chips' }, week.flatMap((x) => x.v.workouts.map((w) => h('span', { class: 'pill' }, `${DAYS[x.date.getDay()]} · ${w.sport} ${w.minutes}د`))))),
      card(h('h2', {}, 'هذا الأسبوع'), h('div', { class: 'chart' }, week.map((x) => h('div', {}, h('span', { class: 'tubes' }, h('i', {}, h('b', { style: `height:${Math.min(100, x.v.sleep / 10 * 100)}%;background:#8F7BD8` })), h('i', {}, h('b', { style: `height:${Math.min(100, x.v.water / 8 * 100)}%;background:#7FA9E8` }))), h('small', {}, ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'][x.date.getDay()])))), muted('🟣 النوم  🔵 الماء'))];
  },
  goals() {
    const list = db.settings.goals || [], keep = (next) => { db.settings.goals = next; commit(); };
    const name = field('هدف جديد', '', { placeholder: 'مثلاً: إكمال 3 مشاريع' });
    const word = db.settings.word || '';
    return [header('أهدافي ولوحة الطموح', 'today'), h('button', { type: 'button', class: 'card deep plain', style: 'padding:22px;align-items:center', onclick: () => { const w = prompt('كلمتك لسنة 2027', word); if (w !== null) { db.settings.word = w.trim(); commit(); } } }, muted('كلمتي لسنة 2027'), h('span', { class: 'big' }, word || 'المس لتختار')),
      h('div', { class: 'g2' }, list.map((g, i) => h('div', { class: `habit h${i % 6}` }, h('b', {}, g.name), h('small', {}, g.pct >= 100 ? 'وصلت 🌟' : `${g.pct}%`), h('span', { class: 'bar', style: 'width:100%' }, h('i', { style: `width:${g.pct}%` })),
        h('div', { class: 'row', style: 'width:100%' }, btn('+10', () => { g.pct = Math.min(100, g.pct + 10); keep(list); if (g.pct === 100) cheer('حققت الهدف'); }, 'chip'), btn('حذف', () => { if (confirm('حذف الهدف؟')) keep(list.filter((y) => y !== g)); }, 'chip'))))),
      visionCard(),
      card(name.el, btn('إضافة', () => { if (name.input.value.trim()) keep([...list, { name: name.input.value.trim(), pct: 0 }]); }))];
  },
  reset() {
    const month = dateValue(Date.now()).slice(0, 7), marks = (db.settings.reset || {})[month] || {};
    const items = ['مراجعة مصاريف الشهر الماضي', 'تحديد ميزانية الشهر', 'متابعة المستحقات والديون', 'مراجعة المشاريع ونسب الإنجاز', 'ترتيب المكتب والملفات', 'حفظ نسخة احتياطية', 'اختيار 3 أهداف للشهر', 'موعد للراحة والعائلة'];
    const n = items.filter((x) => marks[x]).length, pct = Math.round(100 * n / items.length);
    return [header('ترتيب الشهر', 'today'), h('div', { class: 'card soft center' }, ring(pct, pct + '%', 120, 'rgba(59,36,112,.2)', '#5B3A9E', 'currentColor')),
      items.map((x) => card(h('div', { class: 'top' }, h('button', { type: 'button', class: 'dot' + (marks[x] ? ' done' : ''), 'aria-label': x, onclick: () => { db.settings.reset = { ...db.settings.reset, [month]: { ...marks, [x]: !marks[x] } }; commit(); } }, marks[x] ? '✓' : ''), h('span', { class: 'grow' + (marks[x] ? ' done-text' : '') }, x))))];
  },
  year() {
    const y = new Date().getFullYear(), today = dateValue(Date.now());
    let active = 0;
    const months = Array.from({ length: 12 }, (_, m) => {
      const dots = Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => { const key = `${y}-${pad(m + 1)}-${pad(i + 1)}`, on = activeDay(key); if (on) active++; return h('i', { class: (on ? 'f' : '') + (key === today ? ' now' : ''), title: key }); });
      return card(h('b', {}, `شهر ${m + 1}`), h('div', { class: 'year' }, dots));
    });
    return [header(`سنتي ${y} بالنقاط`), h('div', { class: 'card deep' }, h('span', { class: 'big' }, `${active} يوم فعّال`), muted('كل يوم تنجز بيه مهمة أو عادة يتلوّن.')), h('div', { class: 'g2' }, months)];
  },
  settings() {
    const s = db.settings, set = (k, v) => { s[k] = v; commit(); if (k === 'theme') theme(); };
    const file = h('input', { type: 'file', accept: '.json,application/json', onchange: restore });
    return [header('الإعدادات'), pushState === 'on' ? card(h('b', {}, 'الإشعارات مفعّلة ✅'), btn('أرسل إشعار تجربة', enablePush, 'light')) : pushCard(),
      card(h('b', {}, 'المظهر'), chips([['', 'حسب الموبايل'], ['light', 'نهاري'], ['dark', 'ليلي']], s.theme, (v) => set('theme', v))),
      card(h('b', {}, 'إعادة التنبيه كل'), chips([[5, '5 دقائق'], [10, '10'], [15, '15']], s.nagMinutes, (v) => set('nagMinutes', v)), h('b', {}, 'عدد الإعادات'), chips([[0, 'بدون'], [3, '3'], [5, '5']], s.nagTimes, (v) => set('nagTimes', v))),
      card(h('b', {}, 'النسخ الاحتياطي'), btn('حفظ نسخة', backup), h('label', {}, 'استرجاع نسخة', file), muted('البيانات على هذا الموبايل فقط.')),
      card(h('b', {}, 'الأمثلة التجريبية'), hasDemo() ? btn('امسح الأمثلة', clearDemo, 'line') : btn('املأ بأمثلة', fillDemo, 'light'))];
  },
  more() {
    const links = [['staff', 'حضور الموظفين', 'تسجيل وخلاصة الشهر'], ['fixed', 'الثوابت الشهرية', 'الرواتب والإيجار'], ['alerts', 'الإشعارات', 'إنجاز وتأجيل'], ['calendar', 'التقويم', 'وبطاقة قبل الموعد'], ['dial', 'ساعة الالتزامات', 'يومك في دائرة'], ['cash', 'ميزان الأيام', 'الداخل والطالع'], ['owner', 'استلام من المالك', 'وتبليغ واتساب'], ['parties', 'المقاولون والموردون', 'اتصال ومستحقات'], ['estate', 'العقارات والاستثمار', 'إيجارات وأقساط'], ['promises', 'القرارات والوعود', 'منو وفى'], ['board', 'لوحتي', 'كيف يومك؟'], ['habits', 'متابعاتي', 'إنجاز الأسبوع'], ['reports', 'البحث والتقارير', 'Excel وPDF'], ['health', 'الصحة', 'ماء ونوم ورياضة'], ['goals', 'أهدافي', 'ولوحة الطموح'], ['reset', 'ترتيب الشهر', 'بداية مرتبة'], ['year', 'سنتي بالنقاط', 'كل يوم نقطة'], ['settings', 'الإعدادات', 'المظهر والتنبيه']];
    return [h('h1', {}, 'كل الأقسام'), demoCard(), h('div', { class: 'g2' }, links.map((l, i) => tile(l[1], l[2], () => go(l[0]), [0, 3, 4, 7, 8, 11, 12, 15].includes(i) ? 'deep' : '')))];
  },
};
const TABS = [['today', 'يومي', '☀️'], ['health', 'الصحة', '💧'], ['money', 'المالية', '💰'], ['goals', 'الأهداف', '⛰️'], ['dashboard', 'اللوحة', '📊'], ['projects', 'المشاريع', '🏗️'], ['notes', 'المفكرة', '📝'], ['more', 'المزيد', '✨']];
const theme = () => { document.documentElement.dataset.theme = db.settings.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); };

function render() {
  document.getElementById('view').replaceChildren(...[views[tab]()].flat(3).filter(Boolean));
  document.getElementById('nav').replaceChildren(...TABS.map(([k, t, icon]) => btn([h('span', { class: 'ico', 'aria-hidden': 'true' }, icon), h('span', {}, t)], () => go(k), k === tab ? 'sel' : '')));
  document.querySelector('#nav .sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// alert while the app is open
function tick() {
  const t = db.tasks.find((x) => !x.done && x.at <= Date.now() && x.alerted !== x.at);
  if (!t || !sheet.hidden) return;
  t.alerted = t.at; save(); render();
  open('🔔 حان الموعد', card(h('h2', {}, t.title), muted(when(t.at))), btn('تم الإنجاز', () => { close(); finish(t); }, 'ok'),
    h('div', { class: 'row' }, [5, 10, 15, 60].map((m) => btn(m === 60 ? 'ساعة' : m + ' د', () => { close(); snooze(t, m); }, 'light'))));
}

document.getElementById('quick').onclick = quickNote;
theme();
render();
syncSoon();
if (broken) alert('تعذّرت قراءة البيانات المحفوظة. لن يُكتب فوقها.');
tick(); setInterval(tick, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); if (sheet.hidden) render(); syncSoon(); } });
addEventListener('online', syncSoon);
if (navigator.storage?.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
