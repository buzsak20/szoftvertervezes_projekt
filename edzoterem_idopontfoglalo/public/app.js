const $ = (selector) => document.querySelector(selector);

const loginView = $('#login-view');
const appView = $('#app-view');
const userBox = $('#user-box');
const loginForm = $('#login-form');
const loginError = $('#login-error');
const welcome = $('#welcome');
const roleBadge = $('#role-badge');
const adminPanel = $('#admin-panel');
const sessionForm = $('#session-form');
const sessionMessage = $('#session-message');
const sessionsBody = $('#sessions-body');
const sessionsEmpty = $('#sessions-empty');
const roomSelect = $('#room');
const bookingMessage = $('#booking-message');

let currentUser = null;
let pickers = [];

const STATUS_LABELS = { CONFIRMED: 'Foglalva', WAITLISTED: 'Várólistán' };
const ROLE_LABELS = { MEMBER: 'tag', ADMIN: 'admin' };

const dateFormat = new Intl.DateTimeFormat('hu-HU', { dateStyle: 'long' });
const timeFormat = new Intl.DateTimeFormat('hu-HU', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatRange(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const sameDay = start.toDateString() === end.toDateString();
  const endText = sameDay
    ? timeFormat.format(end)
    : `${dateFormat.format(end)}, ${timeFormat.format(end)}`;
  return `${dateFormat.format(start)}, ${timeFormat.format(start)}–${endText}`;
}

function parseDateTime(dateText, timeText) {
  const dateMatch = /^(\d{4})[.\-/ ]\s*(\d{1,2})[.\-/ ]\s*(\d{1,2})\.?$/.exec(
    dateText.trim()
  );
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(timeText.trim());
  if (!dateMatch || !timeMatch) return null;

  const [year, month, day] = dateMatch.slice(1).map(Number);
  const [hour, minute] = timeMatch.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute);

  const valid =
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    hour <= 23 &&
    minute <= 59;
  return valid ? date : null;
}

function initPickers() {
  if (!window.flatpickr) return;

  const base = { locale: 'hu', allowInput: true, disableMobile: true };
  const dateOptions = { ...base, dateFormat: 'Y.m.d.', minDate: 'today' };
  const timeOptions = {
    ...base,
    enableTime: true,
    noCalendar: true,
    dateFormat: 'H:i',
    time_24hr: true,
    minuteIncrement: 5,
  };

  const endsDate = flatpickr('#ends-date', dateOptions);
  const startsDate = flatpickr('#starts-date', {
    ...dateOptions,
    onChange: (selectedDates) => {
      if (selectedDates.length && !$('#ends-date').value) {
        endsDate.setDate(selectedDates[0], false);
      }
    },
  });
  const startsTime = flatpickr('#starts-time', timeOptions);
  const endsTime = flatpickr('#ends-time', timeOptions);

  pickers = [startsDate, endsDate, startsTime, endsTime];
}

function setMessage(element, text, kind = 'error') {
  element.textContent = text;
  element.className = text ? `message ${kind}` : 'message';
}

function makeButton(text, className, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `btn ${className}`;
  button.textContent = text;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await onClick();
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

async function showUser(user) {
  currentUser = user;
  welcome.textContent = user.email;
  roleBadge.textContent = ROLE_LABELS[user.role];
  roleBadge.className = `badge badge-${user.role.toLowerCase()}`;
  userBox.hidden = false;
  adminPanel.hidden = user.role !== 'ADMIN';
  loginView.hidden = true;
  appView.hidden = false;
  setMessage(sessionMessage, '');
  setMessage(bookingMessage, '');

  if (user.role === 'ADMIN') await loadRooms();
  await loadSessions();
}

function showLogin() {
  currentUser = null;
  userBox.hidden = true;
  appView.hidden = true;
  loginView.hidden = false;
}

async function restoreSession() {
  const response = await fetch('/api/me');
  if (response.ok) {
    await showUser((await response.json()).user);
  } else {
    showLogin();
  }
}

async function loadRooms() {
  const response = await fetch('/api/rooms');
  if (!response.ok) return;
  const rooms = await response.json();
  roomSelect.replaceChildren(
    ...rooms.map((room) => new Option(room.name, room.id))
  );
}

function textCell(text, className = '') {
  const cell = document.createElement('td');
  cell.textContent = text;
  if (className) cell.className = className;
  return cell;
}

function capacityCell(session) {
  const cell = document.createElement('td');
  cell.className = 'capacity';

  const label = document.createElement('span');
  label.textContent = `${session.confirmed_count} / ${session.capacity}`;

  const bar = document.createElement('div');
  bar.className = 'bar';
  const fill = document.createElement('div');
  const full = session.confirmed_count >= session.capacity;
  fill.className = full ? 'fill full' : 'fill';
  fill.style.width = `${Math.min(100, (session.confirmed_count / session.capacity) * 100)}%`;
  bar.append(fill);

  cell.append(label, bar);
  return cell;
}

function actionCell(session) {
  const cell = document.createElement('td');
  const wrapper = document.createElement('div');
  wrapper.className = 'actions';

  if (session.my_status) {
    const badge = document.createElement('span');
    badge.className = `badge badge-${session.my_status.toLowerCase()}`;
    badge.textContent = STATUS_LABELS[session.my_status];
    wrapper.append(
      badge,
      makeButton('Lemondás', 'btn-secondary btn-small', () =>
        cancelBooking(session.my_booking_id)
      )
    );
  } else if (currentUser && currentUser.role === 'MEMBER') {
    const full = session.confirmed_count >= session.capacity;
    wrapper.append(
      makeButton(
        full ? 'Várólistára jelentkezem' : 'Jelentkezem',
        'btn-primary btn-small',
        () => book(session.id)
      )
    );
  } else if (currentUser && currentUser.role === 'ADMIN') {
    wrapper.append(
      makeButton('Óra törlése', 'btn-danger btn-small', () =>
        cancelSession(session.id)
      )
    );
  }

  cell.append(wrapper);
  return cell;
}

async function loadSessions() {
  const response = await fetch('/api/sessions');
  if (!response.ok) return;
  const sessions = await response.json();

  sessionsBody.replaceChildren();
  sessionsEmpty.hidden = sessions.length > 0;

  for (const session of sessions) {
    const row = document.createElement('tr');
    row.append(
      textCell(session.title, 'title'),
      textCell(session.room_name),
      textCell(formatRange(session.starts_at, session.ends_at), 'nowrap'),
      capacityCell(session),
      textCell(String(session.waitlist_count)),
      actionCell(session)
    );
    sessionsBody.append(row);
  }
}

async function book(sessionId) {
  setMessage(bookingMessage, '');
  const response = await fetch(`/api/sessions/${sessionId}/bookings`, {
    method: 'POST',
  });
  const data = await response.json();

  if (!response.ok) {
    setMessage(bookingMessage, data.error, 'error');
  } else if (data.status === 'CONFIRMED') {
    setMessage(bookingMessage, 'A foglalás visszaigazolva.', 'success');
  } else {
    setMessage(bookingMessage, 'Az óra betelt, várólistára kerültél.', 'success');
  }
  await loadSessions();
}

async function cancelBooking(bookingId) {
  setMessage(bookingMessage, '');
  const response = await fetch(`/api/bookings/${bookingId}/cancel`, {
    method: 'POST',
  });
  const data = await response.json();

  if (response.ok) {
    setMessage(bookingMessage, 'A jelentkezés lemondva.', 'success');
  } else {
    setMessage(bookingMessage, data.error, 'error');
  }
  await loadSessions();
}

async function cancelSession(sessionId) {
  if (!confirm('Biztosan törli az órát? Minden jelentkezés lemondásra kerül.')) {
    return;
  }

  setMessage(bookingMessage, '');
  const response = await fetch(`/api/sessions/${sessionId}/cancel`, {
    method: 'POST',
  });
  const data = await response.json();

  if (response.ok) {
    setMessage(
      bookingMessage,
      `Az óra törölve, ${data.cancelledBookings} jelentkezés lezárva.`,
      'success'
    );
  } else {
    setMessage(bookingMessage, data.error, 'error');
  }
  await loadSessions();
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setMessage(loginError, '');

  const response = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: $('#email').value,
      password: $('#password').value,
    }),
  });
  const data = await response.json();

  if (!response.ok) {
    setMessage(loginError, data.error, 'error');
    return;
  }
  loginForm.reset();
  await showUser(data.user);
});

const titleInput = $('#title');

titleInput.addEventListener('invalid', () => {
  if (titleInput.validity.valueMissing) {
    titleInput.setCustomValidity('Adja meg az óra címét.');
  }
});

titleInput.addEventListener('input', () => {
  titleInput.setCustomValidity('');
});

sessionForm.addEventListener('reset', () => {
  titleInput.setCustomValidity('');
});

const capacityInput = $('#capacity');

capacityInput.addEventListener('invalid', () => {
  const { badInput, valueMissing, rangeUnderflow, rangeOverflow, stepMismatch } =
    capacityInput.validity;

  let message = '';

  if (badInput) {
    message = 'Adjon meg egy egész számot 1 és 50 között.';
  } else if (valueMissing) {
    message = 'Adja meg a férőhelyek számát.';
  } else if (rangeUnderflow) {
    message = 'A férőhelyek száma legalább 1 legyen.';
  } else if (rangeOverflow) {
    message = 'A férőhelyek száma legfeljebb 50 lehet.';
  } else if (stepMismatch) {
    message = 'A férőhelyek számának egész számnak kell lennie.';
  }

  capacityInput.setCustomValidity(message);
});

capacityInput.addEventListener('input', () => {
  capacityInput.setCustomValidity('');
});

sessionForm.addEventListener('reset', () => {
  capacityInput.setCustomValidity('');
});

const dateTimeRequiredMessages = {
  '#starts-date': 'Adja meg a kezdés dátumát.',
  '#starts-time': 'Adja meg a kezdés időpontját.',
  '#ends-date': 'Adja meg a befejezés dátumát.',
  '#ends-time': 'Adja meg a befejezés időpontját.',
};

for (const [selector, message] of Object.entries(dateTimeRequiredMessages)) {
  const field = $(selector);

  field.addEventListener('invalid', () => {
    field.setCustomValidity(field.validity.valueMissing ? message : '');
    setMessage(sessionMessage, '');
  });

  const clearValidation = () => field.setCustomValidity('');

  field.addEventListener('input', clearValidation);
  field.addEventListener('change', clearValidation);
  sessionForm.addEventListener('reset', clearValidation);
}

sessionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setMessage(sessionMessage, '');

  const start = parseDateTime($('#starts-date').value, $('#starts-time').value);
  const end = parseDateTime($('#ends-date').value, $('#ends-time').value);

  if (!start || !end) {
    setMessage(
      sessionMessage,
      'Adja meg a dátumot ÉÉÉÉ.HH.NN. formában és az időt ÓÓ:PP formában (24 órás).',
      'error'
    );
    return;
  }

  const response = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: $('#title').value,
      roomId: Number(roomSelect.value),
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      capacity: Number($('#capacity').value),
    }),
  });
  const data = await response.json();

  if (!response.ok) {
    setMessage(sessionMessage, data.error, 'error');
    return;
  }
  sessionForm.reset();
  pickers.forEach((picker) => picker.clear());
  setMessage(sessionMessage, 'Az óra meghirdetve.', 'success');
  await loadSessions();
});

$('#logout-button').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  showLogin();
});

initPickers();

(async () => {
  try {
    await restoreSession();
  } catch (error) {
    showLogin();
    setMessage(loginError, 'Nem sikerült kapcsolódni a szerverhez.', 'error');
    console.error(error);
  }
})();