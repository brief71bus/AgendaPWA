// =========================================================================
// IndexedDB layer
// =========================================================================
const DB_NAME    = 'CalendarDB';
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
    req.onerror   = () => reject(req.error);
  });
  return dbPromise;
}

async function dbGetAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx  = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror   = () => reject(req.error);
  });
}

async function dbPut(event) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(event);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

async function dbDelete(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

async function dbBulkPut(list) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx    = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    list.forEach(ev => store.put(ev));
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

// =========================================================================
// App state
// =========================================================================
let currentYear, currentMonth;   // currentMonth: 0–11
let events = [];                 // in-memory mirror of IndexedDB
let editingId = null;            // null = create mode, string = edit mode

// =========================================================================
// Bootstrap
// =========================================================================
document.addEventListener('DOMContentLoaded', async () => {
  const now = new Date();
  currentYear  = now.getFullYear();
  currentMonth = now.getMonth();

  events = await dbGetAll();
  renderCalendar();

  document.getElementById('prevMonth').addEventListener('click', () => changeMonth(-1));
  document.getElementById('nextMonth').addEventListener('click', () => changeMonth(1));
  document.getElementById('newMeetingBtn').addEventListener('click', () => openModalForCreate());

  document.getElementById('meetingForm').addEventListener('submit', onFormSubmit);
  document.getElementById('deleteBtn').addEventListener('click', onDeleteClick);
  document.querySelectorAll('[data-close]').forEach(el =>
    el.addEventListener('click', closeModal)
  );
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeModal();
  });

  document.getElementById('exportBtn').addEventListener('click', exportJSON);
  document.getElementById('importBtn').addEventListener('click', () => {
    document.getElementById('importFile').click();
  });
  document.getElementById('importFile').addEventListener('change', onImportFile);
});

// =========================================================================
// Calendar rendering
// =========================================================================
const MONTH_NAMES = [
  'January','February','March','April','May','June',
  'July','August','September','October','November','December'
];

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear()
      && a.getMonth() === b.getMonth()
      && a.getDate() === b.getDate();
}

function getGridStart(year, month) {
  const first = new Date(year, month, 1);
  const dayOfWeek = (first.getDay() + 6) % 7; // Monday = 0
  const start = new Date(first);
  start.setDate(first.getDate() - dayOfWeek);
  return start;
}

function toISO(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

function renderCalendar() {
  const grid  = document.getElementById('calendarGrid');
  const label = document.getElementById('monthLabel');
  grid.innerHTML = '';
  label.textContent = `${MONTH_NAMES[currentMonth]} ${currentYear}`;

  const today = new Date();
  const start = getGridStart(currentYear, currentMonth);

  for (let i = 0; i < 42; i++) {
    const date = new Date(start);
    date.setDate(start.getDate() + i);

    const cell = document.createElement('div');
    cell.className = 'day';
    if (date.getMonth() !== currentMonth) cell.classList.add('other-month');
    if (isSameDay(date, today))            cell.classList.add('today');

    const iso = toISO(date);
    cell.dataset.date = iso;

    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = date.getDate();
    cell.appendChild(num);

    const eventsBox = document.createElement('div');
    eventsBox.className = 'events';
    cell.appendChild(eventsBox);

    events
      .filter(ev => ev.date === iso)
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
      .forEach(ev => {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'event-pill';
        pill.textContent = ev.time ? `${ev.time} ${ev.title}` : ev.title;
        // Stop the click from bubbling up to the day cell (which would open create mode)
        pill.addEventListener('click', (e) => {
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
  if (currentMonth < 0)  { currentMonth = 11; currentYear--; }
  if (currentMonth > 11) { currentMonth = 0;  currentYear++; }
  renderCalendar();
}

// =========================================================================
// Modal
// =========================================================================
const modal      = () => document.getElementById('meetingModal');
const form       = () => document.getElementById('meetingForm');
const titleInput = () => document.getElementById('titleInput');
const dateInput  = () => document.getElementById('dateInput');
const timeInput  = () => document.getElementById('timeInput');
const notesInput = () => document.getElementById('notesInput');
const formError  = () => document.getElementById('formError');
const modalTitle = () => document.getElementById('modalTitle');
const deleteBtn  = () => document.getElementById('deleteBtn');

function openModalForCreate(prefillISO) {
  editingId = null;
  form().reset();
  formError().classList.add('hidden');
  modalTitle().textContent = 'New Meeting';
  deleteBtn().classList.add('hidden');
  dateInput().value = prefillISO || toISO(new Date());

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
  dateInput().value  = ev.date  || '';
  timeInput().value  = ev.time  || '';
  notesInput().value = ev.notes || '';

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
  const date  = dateInput().value;
  const time  = timeInput().value;
  const notes = notesInput().value.trim();

  if (!title || !date) {
    formError().classList.remove('hidden');
    return;
  }

  try {
    if (editingId) {
      // UPDATE existing
      const existing = events.find(ev => ev.id === editingId);
      const updated = {
        ...existing,
        title, date, time, notes,
        updatedAt: new Date().toISOString()
      };
      await dbPut(updated);
      events = events.map(ev => ev.id === editingId ? updated : ev);
    } else {
      // CREATE new
      const ev = {
        id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
        title, date, time, notes,
        createdAt: new Date().toISOString()
      };
      await dbPut(ev);
      events.push(ev);
    }

    closeModal();
    renderCalendar();
  } catch (err) {
    console.error('Save failed:', err);
    alert('Could not save the meeting. See console for details.');
  }
}

async function onDeleteClick() {
  if (!editingId) return;
  const ev = events.find(e => e.id === editingId);
  const label = ev ? `"${ev.title}"` : 'this meeting';
  if (!confirm(`Delete ${label}?`)) return;

  try {
    await dbDelete(editingId);
    events = events.filter(e => e.id !== editingId);
    closeModal();
    renderCalendar();
  } catch (err) {
    console.error('Delete failed:', err);
    alert('Could not delete the meeting. See console for details.');
  }
}

// =========================================================================
// Export / Import JSON
// =========================================================================
async function exportJSON() {
  const all = await dbGetAll();
  const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `calendar-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function onImportFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('File must contain a JSON array of events.');

    const cleaned = parsed
      .filter(ev => ev && typeof ev === 'object' && ev.id && ev.title && ev.date)
      .map(ev => ({
        id:        String(ev.id),
        title:     String(ev.title).slice(0, 200),
        date:      String(ev.date),
        time:      ev.time ? String(ev.time) : '',
        notes:     ev.notes ? String(ev.notes) : '',
        createdAt: ev.createdAt || new Date().toISOString(),
        updatedAt: ev.updatedAt || undefined
      }));

    if (cleaned.length === 0) {
      alert('No valid events found in the file.');
      return;
    }

    await dbBulkPut(cleaned);
    events = await dbGetAll();
    renderCalendar();
    alert(`Imported ${cleaned.length} event(s).`);
  } catch (err) {
    console.error('Import failed:', err);
    alert('Import failed: ' + err.message);
  }
}