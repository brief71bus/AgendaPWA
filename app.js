// =========================================================================
// IndexedDB layer
// =========================================================================
const DB_NAME = 'CalendarDB';
const DB_VERSION = 1;
const STORE_NAME = 'events';
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function dbGetAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(ev) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(ev);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDelete(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbBulkPut(list) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    list.forEach(ev => store.put(ev));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// =========================================================================
// State
// =========================================================================
let currentYear, currentMonth;
let events = [];
let editingId = null;

// =========================================================================
// Helpers
// =========================================================================
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAY_SHORT = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function toISO(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

function parseISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function getGridStart(year, month) {
  const first = new Date(year, month, 1);
  const dow = (first.getDay() + 6) % 7;
  const start = new Date(first);
  start.setDate(first.getDate() - dow);
  return start;
}

// =========================================================================
// Recurrence helpers
// =========================================================================
function nthWeekdayOfMonth(year, month, nth, weekday) {
  if (nth === -1) {
    const last = new Date(year, month + 1, 0);
    const diff = (last.getDay() - weekday + 7) % 7;
    return new Date(year, month, last.getDate() - diff);
  }
  const first = new Date(year, month, 1);
  const offset = (weekday - first.getDay() + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  const candidate = new Date(year, month, day);
  if (candidate.getMonth() !== month) return null;
  return candidate;
}

function expandRecurrence(ev, rangeStart, rangeEnd) {
  if (!ev.recurrence || ev.recurrence === 'none') return [ev.date];

  const masterStart = ev.date;
  const limit = ev.recurrenceEnd && ev.recurrenceEnd < rangeEnd ? ev.recurrenceEnd : rangeEnd;
  if (masterStart > limit) return [];

  const results = [];

  if (ev.recurrence === 'daily' || ev.recurrence === 'weekly') {
    let cursor = parseISO(masterStart);
    const step = ev.recurrence === 'daily' ? 1 : 7;
    let guard = 0;
    while (guard < 1000) {
      const iso = toISO(cursor);
      if (iso > limit) break;
      if (iso >= rangeStart) results.push(iso);
      cursor.setDate(cursor.getDate() + step);
      guard++;
    }
    return results;
  }

  if (ev.recurrence === 'monthly') {
    const mode = ev.monthlyMode === 'nthWeekday' ? 'nthWeekday' : 'sameDay';
    const start = parseISO(masterStart);
    const startDay = start.getDate();
    let year = start.getFullYear();
    let month = start.getMonth();
    const rangeEndDate = parseISO(limit);
    let guard = 0;

    while (guard < 1000) {
      const monthStart = new Date(year, month, 1);
      if (monthStart > rangeEndDate) break;

      let candidate = null;
      if (mode === 'sameDay') {
        const lastDay = new Date(year, month + 1, 0).getDate();
        candidate = new Date(year, month, Math.min(startDay, lastDay));
      } else {
        const nth = Number(ev.monthlyNth) || 1;
        const weekday = Number(ev.monthlyWeekday);
        if (weekday >= 0 && weekday <= 6) {
          candidate = nthWeekdayOfMonth(year, month, nth, weekday);
        }
      }

      if (candidate) {
        const iso = toISO(candidate);
        if (iso >= masterStart && iso >= rangeStart && iso <= limit) results.push(iso);
      }

      month++;
      if (month > 11) { month = 0; year++; }
      guard++;
    }
    return results;
  }

  return [];
}

function getOccurrences(rangeStartISO, rangeEndISO) {
  const out = [];
  for (const ev of events) {
    const dates = expandRecurrence(ev, rangeStartISO, rangeEndISO);
    for (const d of dates) out.push({ ...ev, date: d, _masterDate: ev.date });
  }
  return out;
}

// =========================================================================
// Toast
// =========================================================================
function showToast(message, type = 'info', duration = 2500) {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 200);
  }, duration);
}

// =========================================================================
// Bootstrap
// =========================================================================
document.addEventListener('DOMContentLoaded', async () => {
  const now = new Date();
  currentYear = now.getFullYear();
  currentMonth = now.getMonth();

  events = await dbGetAll();
  renderCalendar();
  renderUpcomingList();

  // Topbar
  document.getElementById('prevMonth').addEventListener('click', () => changeMonth(-1));
  document.getElementById('nextMonth').addEventListener('click', () => changeMonth(1));
  document.getElementById('newMeetingBtn').addEventListener('click', () => openModalForCreate());

  // Side menu
  document.getElementById('menuBtn').addEventListener('click', openMenu);
  document.querySelectorAll('[data-menu-close]').forEach(el => el.addEventListener('click', closeMenu));
  document.getElementById('menuTodayBtn').addEventListener('click', () => {
    const d = new Date();
    currentYear = d.getFullYear();
    currentMonth = d.getMonth();
    renderCalendar();
    closeMenu();
  });
  document.getElementById('menuThemeBtn').addEventListener('click', () => {
    toggleTheme();
    closeMenu();
  });
  document.getElementById('menuExportBtn').addEventListener('click', async () => {
    await exportJSON();
    closeMenu();
  });
  document.getElementById('menuImportBtn').addEventListener('click', () => {
    document.getElementById('importFile').click();
    closeMenu();
  });
  document.getElementById('importFile').addEventListener('change', onImportFile);

  // Modal
  document.getElementById('meetingForm').addEventListener('submit', onFormSubmit);
  document.getElementById('deleteBtn').addEventListener('click', onDeleteClick);
  document.querySelectorAll('[data-close]').forEach(el => el.addEventListener('click', closeModal));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeModal(); closeMenu(); }
  });

  // Modal-dependent fields
  document.getElementById('allDayInput').addEventListener('change', e => {
    document.getElementById('timeRow').classList.toggle('hidden', e.target.checked);
  });
  document.getElementById('recurrenceInput').addEventListener('change', e => {
    const val = e.target.value;
    document.getElementById('recurrenceEndField').classList.toggle('hidden', val === 'none');
    document.getElementById('monthlyRuleField').classList.toggle('hidden', val !== 'monthly');
  });
  document.getElementById('monthlyModeInput').addEventListener('change', e => {
    document.getElementById('nthWeekdayRow').classList.toggle('hidden', e.target.value !== 'nthWeekday');
  });

  // Swipe navigation
  initSwipeNavigation();

  // Sync theme across tabs
  window.addEventListener('storage', e => {
    if (e.key === 'color-scheme') applyTheme();
  });

 updateThemeLabel();
 // Reminders
  initReminders();
});

// =========================================================================
// Theme
// =========================================================================
function isDark() {
  return document.querySelector('meta[name="color-scheme"]').content === 'dark';
}

function toggleTheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  meta.content = isDark() ? 'light' : 'dark';
  try { localStorage.setItem('color-scheme', meta.content); } catch (e) {}
  updateThemeLabel();
}

function applyTheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  try {
    const saved = localStorage.getItem('color-scheme');
    if (saved === 'dark' || saved === 'light') meta.content = saved;
  } catch (e) {}
  updateThemeLabel();
}

function updateThemeLabel() {
  const el = document.getElementById('menuThemeLabel');
  if (el) el.textContent = isDark() ? 'Dark' : 'Light';
}

// =========================================================================
// Side menu
// =========================================================================
function openMenu() {
  document.getElementById('sideMenu').classList.add('open');
  document.getElementById('sideMenu').setAttribute('aria-hidden', 'false');
  document.getElementById('sideMenuOverlay').classList.remove('hidden');
  document.getElementById('menuBtn').setAttribute('aria-expanded', 'true');
}

function closeMenu() {
  document.getElementById('sideMenu').classList.remove('open');
  document.getElementById('sideMenu').setAttribute('aria-hidden', 'true');
  document.getElementById('sideMenuOverlay').classList.add('hidden');
  document.getElementById('menuBtn').setAttribute('aria-expanded', 'false');
}

// =========================================================================
// Calendar rendering
// =========================================================================
function renderCalendar() {
  const grid = document.getElementById('calendarGrid');
  const label = document.getElementById('monthLabel');
  grid.innerHTML = '';
  label.textContent = `${MONTH_NAMES[currentMonth]} ${currentYear}`;

  const today = new Date();
  const start = getGridStart(currentYear, currentMonth);
  const firstISO = toISO(start);
  const lastDate = new Date(start);
  lastDate.setDate(start.getDate() + 41);
  const lastISO = toISO(lastDate);

  const occurrences = getOccurrences(firstISO, lastISO);

  for (let i = 0; i < 42; i++) {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    const iso = toISO(date);

    const cell = document.createElement('div');
    cell.className = 'day';
    if (date.getMonth() !== currentMonth) cell.classList.add('other-month');
    if (isSameDay(date, today)) cell.classList.add('today');
    cell.dataset.date = iso;

    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = date.getDate();
    cell.appendChild(num);

    const eventsBox = document.createElement('div');
    eventsBox.className = 'events';
    cell.appendChild(eventsBox);

    occurrences
      .filter(ev => ev.date === iso)
      .sort((a, b) => {
        if (a.allDay && !b.allDay) return -1;
        if (!a.allDay && b.allDay) return 1;
        return (a.time || '99:99').localeCompare(b.time || '99:99');
      })
      .forEach(ev => {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'event-pill' + (ev.recurrence && ev.recurrence !== 'none' ? ' recurring' : '');
        pill.textContent = ev.allDay ? ev.title : (ev.time ? `${ev.time} ${ev.title}` : ev.title);
        pill.addEventListener('click', e => {
          e.stopPropagation();
          openModalForEdit(ev.id);
        });
        eventsBox.appendChild(pill);
      });

    cell.addEventListener('click', () => openModalForCreate(iso));
    grid.appendChild(cell);
  }
}

function changeMonth(delta) {
  currentMonth += delta;
  if (currentMonth < 0) { currentMonth = 11; currentYear--; }
  if (currentMonth > 11) { currentMonth = 0; currentYear++; }
  renderCalendar();
}

// =========================================================================
// Swipe navigation
// =========================================================================
function initSwipeNavigation() {
  const grid = document.getElementById('calendarGrid');
  if (!grid) return;

  let startX = 0, startY = 0, startTime = 0;
  let tracking = false;
  let directionLocked = null;
  const MIN_SWIPE = 50;
  const MAX_TIME = 800;
  const MAX_VERTICAL = 60;

  grid.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    startTime = Date.now();
    tracking = true;
    directionLocked = null;
  }, { passive: true });

  grid.addEventListener('touchmove', (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    if (!directionLocked && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      directionLocked = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    }

    if (directionLocked === 'h') {
      grid.classList.toggle('swiping-left', dx < -10);
      grid.classList.toggle('swiping-right', dx > 10);
    }
  }, { passive: true });

  grid.addEventListener('touchend', (e) => {
    if (!tracking) return;
    tracking = false;

    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;

    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    const elapsed = Date.now() - startTime;

    grid.classList.remove('swiping-left', 'swiping-right');

    if (directionLocked !== 'h') return;
    if (elapsed > MAX_TIME) return;
    if (Math.abs(dy) > MAX_VERTICAL) return;
    if (Math.abs(dx) < MIN_SWIPE) return;

    if (dx < 0) changeMonth(1);
    else changeMonth(-1);
  }, { passive: true });

  grid.addEventListener('touchcancel', () => {
    tracking = false;
    directionLocked = null;
    grid.classList.remove('swiping-left', 'swiping-right');
  }, { passive: true });
}

// =========================================================================
// Upcoming list
// =========================================================================
function renderUpcomingList() {
  const list = document.getElementById('upcomingList');
  const empty = document.getElementById('upcomingEmpty');
  list.innerHTML = '';

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayISO = toISO(today);
  const end = new Date(today);
  end.setDate(end.getDate() + 30);
  const endISO = toISO(end);

  const occurrences = getOccurrences(todayISO, endISO)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.allDay && !b.allDay) return -1;
      if (!a.allDay && b.allDay) return 1;
      return (a.time || '99:99').localeCompare(b.time || '99:99');
    });

  if (occurrences.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (const ev of occurrences) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'upcoming-item';
    btn.addEventListener('click', () => openModalForEdit(ev.id));

    const [y, m, d] = ev.date.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const dowIndex = (dateObj.getDay() + 6) % 7;
    const isToday = ev.date === todayISO;

    const chip = document.createElement('div');
    chip.className = 'upcoming-date' + (isToday ? ' today-chip' : '');
    const dowEl = document.createElement('span');
    dowEl.className = 'dow';
    dowEl.textContent = isToday ? 'Today' : DAY_SHORT[dowIndex];
    chip.appendChild(dowEl);
    const domEl = document.createElement('span');
    domEl.className = 'dom';
    domEl.textContent = d;
    chip.appendChild(domEl);

    const body = document.createElement('div');
    body.className = 'upcoming-body';
    const titleEl = document.createElement('div');
    titleEl.className = 'upcoming-title';
    titleEl.textContent = ev.title + (ev.recurrence && ev.recurrence !== 'none' ? ' ↻' : '');
    body.appendChild(titleEl);

    const metaParts = [];
    if (ev.allDay) metaParts.push('All day');
    else if (ev.time) metaParts.push(ev.time);
    if (ev.notes) metaParts.push(ev.notes);
    if (metaParts.length) {
      const metaEl = document.createElement('div');
      metaEl.className = 'upcoming-meta';
      metaEl.textContent = metaParts.join(' · ');
      body.appendChild(metaEl);
    }

    btn.appendChild(chip);
    btn.appendChild(body);
    li.appendChild(btn);
    list.appendChild(li);
  }
}

// =========================================================================
// Reminders
// =========================================================================
const FIRED_KEY = 'fired-reminders'; // localStorage key voor reeds gemelde reminders

function initReminders() {
  // Vraag notificatie-permissie één keer (niet blokkerend)
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  // Check bij opstart + elke 30 seconden
  checkReminders();
  setInterval(checkReminders, 30_000);
}

function getFiredSet() {
  try {
    const raw = localStorage.getItem(FIRED_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch (e) {
    return new Set();
  }
}

function saveFiredSet(set) {
  try {
    // Bewaar max 500 items om localStorage niet te laten groeien
    const arr = Array.from(set).slice(-500);
    localStorage.setItem(FIRED_KEY, JSON.stringify(arr));
  } catch (e) {}
}

function reminderTime(ev) {
  // Geeft het exacte tijdstip (ms) waarop de herinnering moet afgaan,
  // of null als er geen herinnering is.
  if (!ev.reminder || Number(ev.reminder) <= 0) return null;
  const unit = ev.reminderUnit || 'minutes';

  // Voor all-day events zonder tijd: gebruik 09:00 als anker
  const timeStr = ev.allDay ? '09:00' : (ev.time || '09:00');
  const [hh, mm] = timeStr.split(':').map(Number);

  const d = parseISO(ev.date);
  d.setHours(hh || 0, mm || 0, 0, 0);

  const amount = Number(ev.reminder);
  if (unit === 'minutes') d.setMinutes(d.getMinutes() - amount);
  else if (unit === 'hours') d.setHours(d.getHours() - amount);
  else if (unit === 'days') d.setDate(d.getDate() - amount);

  return d.getTime();
}

function firedKeyFor(ev, occurrenceISO) {
  // Unieke key per (master-event + occurrence-datum + reminder-instelling)
  return `${ev.id}|${occurrenceISO}|${ev.reminder}|${ev.reminderUnit}`;
}

function checkReminders() {
  const now = Date.now();
  const fired = getFiredSet();
  let changed = false;

  // We bekijken een venster van vandaag t/m 7 dagen vooruit.
  // (Verder vooruit is niet nodig — herinneringen voor "over 30 dagen"
  //  worden pas relevant als de gebruiker de app dan opent.)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const rangeStart = toISO(today);
  const end = new Date(today);
  end.setDate(end.getDate() + 7);
  const rangeEnd = toISO(end);

  const occurrences = getOccurrences(rangeStart, rangeEnd);

  for (const ev of occurrences) {
    const remindAt = reminderTime(ev);
    if (remindAt === null) continue;

    const key = firedKeyFor(ev, ev.date);
    if (fired.has(key)) continue;

    // Alleen melden als het tijdstip bereikt is (of hooguit 5 min geleden)
    if (remindAt > now) continue;
    if (now - remindAt > 5 * 60 * 1000) {
      // Te oud (app was lang dicht) — markeer als afgevuurd zonder melding
      fired.add(key);
      changed = true;
      continue;
    }

    fireNotification(ev);
    fired.add(key);
    changed = true;
  }

  if (changed) saveFiredSet(fired);
}

function fireNotification(ev) {
  const title = ev.title || 'Meeting';
  const when = ev.allDay
    ? `All day on ${ev.date}`
    : `${ev.date}${ev.time ? ' ' + ev.time : ''}`;
  const body = `Reminder: ${when}${ev.notes ? ' — ' + ev.notes : ''}`;

  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, tag: `reminder-${ev.id}-${ev.date}` });
      return;
    } catch (e) {
      // Fallback hieronder
    }
  }

  // Fallback: toast in de app zelf
  showToast(`⏰ ${title} — ${when}`, 'info', 6000);
}

// =========================================================================
// Modal
// =========================================================================
const modal = () => document.getElementById('meetingModal');
const form = () => document.getElementById('meetingForm');
const titleInput = () => document.getElementById('titleInput');
const dateInput = () => document.getElementById('dateInput');
const timeInput = () => document.getElementById('timeInput');
const notesInput = () => document.getElementById('notesInput');
const allDayInput = () => document.getElementById('allDayInput');
const recurrenceInput = () => document.getElementById('recurrenceInput');
const recurrenceEndInput = () => document.getElementById('recurrenceEndInput');
const monthlyModeInput = () => document.getElementById('monthlyModeInput');
const monthlyNthInput = () => document.getElementById('monthlyNthInput');
const monthlyWeekdayInput = () => document.getElementById('monthlyWeekdayInput');
const formError = () => document.getElementById('formError');
const modalTitle = () => document.getElementById('modalTitle');
const deleteBtn = () => document.getElementById('deleteBtn');

function openModalForCreate(prefillISO) {
  editingId = null;
  form().reset();
  formError().classList.add('hidden');
  modalTitle().textContent = 'New Meeting';
  deleteBtn().classList.add('hidden');
  dateInput().value = prefillISO || toISO(new Date());
  document.getElementById('timeRow').classList.remove('hidden');
  document.getElementById('recurrenceEndField').classList.add('hidden');
  document.getElementById('monthlyRuleField').classList.add('hidden');
 document.getElementById('nthWeekdayRow').classList.add('hidden');
   document.getElementById('reminderInput').value = '0';
  document.getElementById('reminderUnitInput').value = 'minutes';
  modal().classList.remove('hidden');
  setTimeout(() => titleInput().focus(), 50);
}

function openModalForEdit(id) {
  const ev = events.find(e => e.id === id);
  if (!ev) return;
  editingId = id;
  form().reset();
  formError().classList.add('hidden');
  modalTitle().textContent = 'Edit Meeting';
  deleteBtn().classList.remove('hidden');

  titleInput().value = ev.title || '';
  dateInput().value = ev.date || '';
  allDayInput().checked = !!ev.allDay;
  timeInput().value = ev.time || '';
  notesInput().value = ev.notes || '';
  recurrenceInput().value = ev.recurrence || 'none';
  recurrenceEndInput().value = ev.recurrenceEnd || '';
  document.getElementById('reminderInput').value = ev.reminder != null ? String(ev.reminder) : '0';
 document.getElementById('reminderUnitInput').value = ev.reminderUnit || 'minutes';
 
  const mode = ev.monthlyMode || 'sameDay';
  monthlyModeInput().value = mode;
  if (ev.monthlyNth !== undefined) monthlyNthInput().value = String(ev.monthlyNth);
  if (ev.monthlyWeekday !== undefined) monthlyWeekdayInput().value = String(ev.monthlyWeekday);

  document.getElementById('timeRow').classList.toggle('hidden', !!ev.allDay);
  document.getElementById('recurrenceEndField').classList.toggle('hidden', !ev.recurrence || ev.recurrence === 'none');
  document.getElementById('monthlyRuleField').classList.toggle('hidden', ev.recurrence !== 'monthly');
  document.getElementById('nthWeekdayRow').classList.toggle('hidden', mode !== 'nthWeekday');

  modal().classList.remove('hidden');
  setTimeout(() => titleInput().focus(), 50);
}

function closeModal() {
  modal().classList.add('hidden');
  editingId = null;
}

async function onFormSubmit(e) {
  e.preventDefault();
  const title = titleInput().value.trim();
  const date = dateInput().value;
  if (!title || !date) { formError().classList.remove('hidden'); return; }

  const recurrence = recurrenceInput().value;
  const isMonthly = recurrence === 'monthly';

  const reminderRaw = Number(document.getElementById('reminderInput').value);
  const reminder = Number.isFinite(reminderRaw) && reminderRaw > 0 ? Math.floor(reminderRaw) : 0;
  const reminderUnit = document.getElementById('reminderUnitInput').value || 'minutes';

  const payload = {
    title,
    date,
    time: allDayInput().checked ? '' : timeInput().value,
    notes: notesInput().value.trim(),
    allDay: allDayInput().checked,
    recurrence,
    recurrenceEnd: recurrence === 'none' ? '' : recurrenceEndInput().value,
    reminder,
    reminderUnit
  };

  if (isMonthly) {
    const mode = monthlyModeInput().value;
    payload.monthlyMode = mode;
    if (mode === 'nthWeekday') {
      payload.monthlyNth = Number(monthlyNthInput().value);
      payload.monthlyWeekday = Number(monthlyWeekdayInput().value);
    } else {
      delete payload.monthlyNth;
      delete payload.monthlyWeekday;
    }
  } else {
    delete payload.monthlyMode;
    delete payload.monthlyNth;
    delete payload.monthlyWeekday;
  }

  try {
    if (editingId) {
      const existing = events.find(ev => ev.id === editingId);
      const updated = { ...existing, ...payload, updatedAt: new Date().toISOString() };
      await dbPut(updated);
      events = events.map(ev => ev.id === editingId ? updated : ev);
      showToast('Meeting updated', 'success');
    } else {
      const ev = {
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        ...payload,
        createdAt: new Date().toISOString()
      };
      await dbPut(ev);
      events.push(ev);
      showToast('Meeting created', 'success');
    }
    closeModal();
    renderCalendar();
    renderUpcomingList();
  } catch (err) {
    console.error('Save failed:', err);
    showToast('Save failed', 'error');
  }
}

async function onDeleteClick() {
  if (!editingId) return;
  const ev = events.find(e => e.id === editingId);
  const isRecurring = ev && ev.recurrence && ev.recurrence !== 'none';
  const msg = isRecurring
    ? `Delete "${ev.title}" and ALL its recurring occurrences?`
    : `Delete "${ev ? ev.title : 'this meeting'}"?`;
  if (!confirm(msg)) return;

  try {
    await dbDelete(editingId);
    events = events.filter(e => e.id !== editingId);
    closeModal();
    renderCalendar();
    renderUpcomingList();
    showToast('Meeting deleted', 'success');
  } catch (err) {
    console.error('Delete failed:', err);
    showToast('Delete failed', 'error');
  }
}

// =========================================================================
// Export / Import
// =========================================================================
async function exportJSON() {
  const all = await dbGetAll();
  const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `calendar-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${all.length} event(s)`, 'success');
}

async function onImportFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed)) throw new Error('File must contain a JSON array.');

    const cleaned = parsed
      .filter(ev => ev && typeof ev === 'object' && ev.id && ev.title && ev.date)
      .map(ev => {
        const recurrence = ['none','daily','weekly','monthly'].includes(ev.recurrence)
          ? ev.recurrence : 'none';

            const reminderNum = Number(ev.reminder);
        const validUnit = ['minutes','hours','days'].includes(ev.reminderUnit)
          ? ev.reminderUnit : 'minutes';

        const out = {
          id: String(ev.id),
          title: String(ev.title).slice(0, 200),
          date: String(ev.date),
          time: ev.time ? String(ev.time) : '',
          notes: ev.notes ? String(ev.notes) : '',
          allDay: !!ev.allDay,
          recurrence,
          recurrenceEnd: ev.recurrenceEnd ? String(ev.recurrenceEnd) : '',
          reminder: Number.isFinite(reminderNum) && reminderNum > 0 ? Math.floor(reminderNum) : 0,
          reminderUnit: validUnit,
          createdAt: ev.createdAt || new Date().toISOString(),
          updatedAt: ev.updatedAt || undefined
        };

        if (recurrence === 'monthly') {
          out.monthlyMode = ev.monthlyMode === 'nthWeekday' ? 'nthWeekday' : 'sameDay';
          if (out.monthlyMode === 'nthWeekday') {
            out.monthlyNth = Number(ev.monthlyNth) || 1;
            out.monthlyWeekday = Number.isFinite(Number(ev.monthlyWeekday))
              ? Number(ev.monthlyWeekday) : 0;
          }
        }
        return out;
      });

    if (cleaned.length === 0) {
      showToast('No valid events in file', 'error');
      return;
    }

    await dbBulkPut(cleaned);
    events = await dbGetAll();
    renderCalendar();
    renderUpcomingList();
    showToast(`Imported ${cleaned.length} event(s)`, 'success');
  } catch (err) {
    console.error('Import failed:', err);
    showToast('Import failed: ' + err.message, 'error');
  }
}