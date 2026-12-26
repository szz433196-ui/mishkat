'use strict';
const KEY = 'mishkat-db-v1';
const SERVER = 'https://amrojgtxjbqcoobugajd.supabase.co/functions/v1/push';
const EMPTY = { tasks: [], notes: [], claims: [], projects: [], parties: [] };
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
let db, broken = false;
try {
  db = { ...EMPTY, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
} catch (e) { broken = true; db = { ...EMPTY }; } // never overwrite data we could not read
let tab = 'today', claimDir = 'owe', openClaim = '', archived = false, query = '';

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
    else if (v !== undefined && v !== false) el[k] = v;
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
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
    if (t.done) continue;
    const add = (at, title) => { if (at > now) out.push({ id: t.id, at, title }); };
    add(t.at, t.title);
    for (let i = 1; i <= 3; i++) add(t.at + i * 600000, 'لم تنجز بعد: ' + t.title);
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
  if (t.repeat === 'none') t.done = true;
  else { do { t.at = step(t.at, t.repeat, t.day); } while (t.at <= Date.now()); t.alerted = 0; }
  commit();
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
  const read = () => {
    const ms = new Date(at.input.value).getTime();
    if (!title.input.value.trim() || !ms) { alert('اكتب العنوان والموعد'); return null; }
    const x = { ...base, title: title.input.value.trim(), at: ms, day: ms === base.at && base.day ? base.day : new Date(ms).getDate(), repeat: repeat.input.value, urgent: !!urgent.input.value, done: false, alerted: 0 };
    put('tasks', x); return x;
  };
  open(t ? 'تعديل التذكير' : 'تذكير جديد', title.el, at.el, repeat.el, urgent.el,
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
      u.dir ? h('span', {}, (u.dir === 'owe' ? 'مطالبة علينا ' : 'مطالبة لنا ') + u.party) : null,
      btn('أنشئ تذكيراً', () => taskForm(null, { title: v, ...(u.at ? { at: u.at } : {}) })),
      u.amount && u.dir ? btn('أنشئ مطالبة', () => claimForm({ dir: u.dir, party: u.party, amount: u.amount, reason: v }), 'light') : null].filter(Boolean));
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

function claimForm(p = {}) {
  const party = field('الشخص أو الشركة', p.party), amount = field('المبلغ', p.amount || '', { inputMode: 'decimal' });
  const cur = select('العملة', 'IQD', [['IQD', 'دينار'], ['USD', 'دولار']]);
  const dir = select('الاتجاه', p.dir || claimDir, [['owe', 'يطالبوننا'], ['due', 'نطالبهم']]);
  const reason = field('السبب', p.reason);
  open('مطالبة', party.el, amount.el, cur.el, dir.el, reason.el, btn('حفظ', () => {
    if (!party.input.value.trim() || !(num(amount.input.value) > 0)) return alert('اكتب الاسم والمبلغ');
    put('claims', { id: uid(), party: party.input.value.trim(), amount: num(amount.input.value), currency: cur.input.value, dir: dir.input.value, reason: reason.input.value, payments: [] });
    claimDir = dir.input.value; tab = 'money'; close(); commit();
  }));
}
const statement = (c) => [`كشف حساب: ${c.party}`, `الأصل: ${money(c.amount)} ${unit(c.currency)}`, ...c.payments.map((p) => `${when(p.at)}: ${money(p.amount)}${p.cancelled ? ' (ملغاة)' : ''}`), `المتبقي: ${money(c.amount - paid(c))} ${unit(c.currency)}`].join('\n');

function claimCard(c) {
  const left = c.amount - paid(c);
  const head = h('button', { type: 'button', class: 'line', onclick: () => { openClaim = openClaim === c.id ? '' : c.id; render(); } }, `${c.party} · ${money(left)} ${unit(c.currency)}`);
  if (openClaim !== c.id) return card(head);
  const pay = field('مبلغ الدفعة', '', { inputMode: 'decimal' });
  return card(head, c.reason && muted(c.reason), h('div', { class: 'pre muted' }, statement(c)), pay.el,
    btn(c.dir === 'owe' ? 'تسجيل دفعة' : 'تسجيل قبض', () => {
      const n = num(pay.input.value);
      if (!(n > 0) || n > left) return alert('المبلغ يجب ألا يتجاوز المتبقي');
      if (confirm(`تأكيد ${money(n)} ${unit(c.currency)}؟`)) { c.payments.push({ id: uid(), amount: n, at: Date.now() }); commit(); }
    }, 'ok'),
    h('a', { class: 'btn light', href: 'https://wa.me/?text=' + encodeURIComponent(statement(c)) }, 'إرسال الكشف بواتساب'),
    c.payments.some((p) => !p.cancelled) && btn('إلغاء آخر حركة', () => { if (confirm('إلغاء آخر حركة؟')) { [...c.payments].reverse().find((p) => !p.cancelled).cancelled = true; commit(); } }, 'line'));
}

function projectForm(p) {
  const f = { name: field('اسم المشروع', p?.name), value: field('قيمة العقد', p?.value || '', { inputMode: 'numeric' }), received: field('المستلم', p?.received || '', { inputMode: 'numeric' }), spent: field('المصروف', p?.spent || '', { inputMode: 'numeric' }), progress: field('نسبة الإنجاز', p?.progress || '', { inputMode: 'numeric' }), notes: field('مستخلصات وأوامر تغيير وتأخيرات', p?.notes, { multi: true, rows: 4 }) };
  open('مشروع', Object.values(f).map((x) => x.el), btn('حفظ', () => {
    if (!f.name.input.value.trim()) return alert('اكتب اسم المشروع');
    put('projects', { id: p?.id || uid(), name: f.name.input.value.trim(), value: num(f.value.input.value), received: num(f.received.input.value), spent: num(f.spent.input.value), progress: Math.min(100, num(f.progress.input.value)), notes: f.notes.input.value });
    close(); commit();
  }), p && btn('حذف', () => { if (confirm('حذف المشروع؟')) { drop('projects', p.id); close(); commit(); } }, 'line'));
}

function partyForm(p) {
  const name = field('الاسم', p?.name), phone = field('الهاتف', p?.phone, { type: 'tel' }), job = field('نوع العمل', p?.job);
  open('جهة', name.el, phone.el, job.el, btn('حفظ', () => { if (!name.input.value.trim()) return; put('parties', { id: p?.id || uid(), name: name.input.value.trim(), phone: phone.input.value, job: job.input.value }); close(); commit(); }),
    p && btn('حذف', () => { if (confirm('حذف الجهة؟')) { drop('parties', p.id); close(); commit(); } }, 'line'));
}

function backup() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(db)], { type: 'application/json' }));
  const a = h('a', { href: url, download: 'mishkat-backup.json' }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function restore(e) {
  const file = e.target.files[0]; if (!file) return;
  file.text().then((t) => {
    const d = JSON.parse(t);
    if (!Object.keys(EMPTY).every((k) => Array.isArray(d[k]))) throw new Error('bad');
    if (confirm('ستُستبدل كل البيانات الحالية. متأكد؟')) { db = d; broken = false; commit(); }
  }).catch(() => alert('الملف ليس نسخة صالحة'));
}

const views = {
  today() {
    const end = new Date().setHours(23, 59, 59, 999);
    const todo = db.tasks.filter((t) => !t.done).sort((a, b) => a.at - b.at);
    const due = todo.filter((t) => t.at <= end);
    const item = (t) => card(h('button', { type: 'button', class: 'line', onclick: () => taskForm(t) }, t.title),
      h('span', { class: t.at < Date.now() || t.urgent ? 'red' : 'muted' }, (t.at < Date.now() ? 'متأخرة · ' : t.urgent ? 'عاجل · ' : '') + when(t.at)),
      h('div', { class: 'row' }, btn('تم الإنجاز', () => finish(t), 'ok'), btn('بعد 10 د', () => snooze(t, 10), 'light'), btn('بعد ساعة', () => snooze(t, 60), 'light')));
    return [h('div', { class: 'hero' }, h('h1', {}, new Date().getHours() < 12 ? 'صباح الخير' : 'مساء الخير'), h('div', {}, due.length ? `عندك ${due.length} اليوم` : 'لا شيء ينتظرك اليوم')),
      pushCard(), btn('+ تذكير جديد', () => taskForm()), due.map(item), todo.length > due.length && h('h2', {}, 'القادمة'), todo.filter((t) => t.at > end).map(item)];
  },
  notes() {
    const list = h('div', { style: 'display:flex;flex-direction:column;gap:12px' });
    const fill = () => list.replaceChildren(...db.notes.filter((n) => n.archived === archived && (n.title + n.body).includes(query.trim()))
      .map((n) => card(h('button', { type: 'button', class: 'line', onclick: () => noteForm(n) }, n.title || 'بدون عنوان'), muted(when(n.at)))));
    const q = field('بحث', query); q.input.oninput = () => { query = q.input.value; fill(); }; fill();
    return [h('h1', {}, 'المفكرة'), q.el, btn(archived ? 'عرض النشطة' : 'عرض الأرشيف', () => { archived = !archived; render(); }, 'line'), btn('+ ملاحظة', () => noteForm()), list];
  },
  money() {
    const list = db.claims.filter((c) => c.dir === claimDir);
    const total = (cur) => money(list.filter((c) => c.currency === cur).reduce((a, c) => a + c.amount - paid(c), 0));
    const side = (d, label) => btn(label, () => { claimDir = d; render(); }, claimDir === d ? 'on' : 'light');
    return [h('h1', {}, 'المالية'), h('div', { class: 'row' }, side('owe', 'يطالبوننا'), side('due', 'نطالبهم')),
      h('div', { class: 'hero' }, h('div', {}, 'المتبقي'), h('h1', {}, total('IQD') + ' د.ع'), h('div', {}, total('USD') + ' $')),
      btn('+ مطالبة', () => claimForm()), list.map(claimCard)];
  },
  projects() {
    return [h('h1', {}, 'المشاريع'), btn('+ مشروع', () => projectForm()), db.projects.map((p) => card(
      h('button', { type: 'button', class: 'line', onclick: () => projectForm(p) }, `${p.name} · ${p.progress}%`),
      h('div', { class: 'bar' }, h('i', { style: `width:${Number(p.progress) || 0}%` })),
      muted(`العقد ${money(p.value)} · المستلم ${money(p.received)} · المصروف ${money(p.spent)}`)))];
  },
  more() {
    const file = h('input', { type: 'file', accept: '.json,application/json', onchange: restore });
    return [h('h1', {}, 'المزيد'), pushState === 'on' ? card(h('b', {}, 'الإشعارات مفعّلة ✅'), btn('أرسل إشعار تجربة', enablePush, 'light')) : pushCard(), card(h('h2', {}, 'التثبيت على الآيفون'), muted('افتح الرابط في Safari ← زر المشاركة ← إضافة إلى الشاشة الرئيسية.')),
      h('h2', {}, 'المقاولون والموردون'), btn('+ جهة', () => partyForm()), db.parties.map((p) => card(
        h('button', { type: 'button', class: 'line', onclick: () => partyForm(p) }, p.name), muted(`${p.job} ${p.phone}`),
        p.phone && h('a', { class: 'btn ok', href: 'https://wa.me/' + digits(p.phone).replace(/\D/g, '').replace(/^0/, '964') }, 'واتساب'))),
      h('h2', {}, 'النسخ الاحتياطي'), btn('حفظ نسخة', backup), h('label', {}, 'استرجاع نسخة', file), muted('البيانات محفوظة على هذا الموبايل فقط. احفظ نسخة بين فترة وأخرى.')];
  },
};
const TABS = [['today', 'يومي'], ['notes', 'المفكرة'], ['money', 'المالية'], ['projects', 'المشاريع'], ['more', 'المزيد']];

function render() {
  document.getElementById('view').replaceChildren(...[views[tab]()].flat(3).filter(Boolean));
  document.getElementById('nav').replaceChildren(...TABS.map(([k, t]) => btn(t, () => { tab = k; render(); scrollTo(0, 0); }, k === tab ? 'sel' : '')));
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
render();
syncSoon();
if (broken) alert('تعذّرت قراءة البيانات المحفوظة. لن يُكتب فوقها.');
tick(); setInterval(tick, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); if (sheet.hidden) render(); syncSoon(); } });
addEventListener('online', syncSoon);
if (navigator.storage?.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
