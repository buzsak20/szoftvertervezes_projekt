process.env.DB_PATH = ':memory:';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const app = require('../server');
const { db, hashPassword } = require('../db');

const H = 3600000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
let server;
let base;
let admin;
let tag;
let tag2;
let tag3;

async function api(method, url, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function login(email, password) {
  const res = await api('POST', '/api/login', { body: { email, password } });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie()[0].split(';')[0];
}

function slot(offsetH, minutes = 60) {
  return {
    startsAt: iso(offsetH * H),
    endsAt: iso(offsetH * H + minutes * 60000),
  };
}

function createSession(cookie, over = {}) {
  return api('POST', '/api/sessions', {
    cookie,
    body: { title: 'Teszt óra', roomId: 1, capacity: 5, ...slot(24), ...over },
  });
}

function insertSession({ startInMin, durationMin = 60, capacity = 5, roomId = 2, status = 'SCHEDULED' }) {
  const adminId = db.prepare("SELECT id FROM users WHERE email = 'admin@example.com'").get().id;
  const start = Date.now() + startInMin * 60000;
  const result = db.prepare(`
    INSERT INTO class_sessions
      (room_id, created_by, title, starts_at, ends_at, capacity, status)
    VALUES (?, ?, 'Direkt óra', ?, ?, ?, ?)
  `).run(
    roomId, adminId,
    new Date(start).toISOString(),
    new Date(start + durationMin * 60000).toISOString(),
    capacity, status
  );
  return Number(result.lastInsertRowid);
}

const book = (cookie, sessionId) =>
  api('POST', `/api/sessions/${sessionId}/bookings`, { cookie });
const cancelBooking = (cookie, bookingId) =>
  api('POST', `/api/bookings/${bookingId}/cancel`, { cookie });
const cancelSession = (cookie, sessionId) =>
  api('POST', `/api/sessions/${sessionId}/cancel`, { cookie });
const bookingStatus = (id) =>
  db.prepare('SELECT status FROM bookings WHERE id = ?').get(id).status;
const sessionStatus = (id) =>
  db.prepare('SELECT status FROM class_sessions WHERE id = ?').get(id).status;
const activeCount = (userEmail, sessionId) =>
  db.prepare(`
    SELECT COUNT(*) AS n FROM bookings b JOIN users u ON u.id = b.user_id
    WHERE u.email = ? AND b.class_session_id = ?
      AND b.status IN ('CONFIRMED', 'WAITLISTED')
  `).get(userEmail, sessionId).n;

before(async () => {
  const addUser = db.prepare(
    'INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)'
  );
  addUser.run('tag2@example.com', hashPassword('Tag22345!'), 'MEMBER');
  addUser.run('tag3@example.com', hashPassword('Tag32345!'), 'MEMBER');

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;

  admin = await login('admin@example.com', 'Admin123!');
  tag = await login('tag@example.com', 'Tag12345!');
  tag2 = await login('tag2@example.com', 'Tag22345!');
  tag3 = await login('tag3@example.com', 'Tag32345!');
});

after(() => {
  server.close();
});

beforeEach(() => {
  db.exec('DELETE FROM bookings');
  db.exec('DELETE FROM class_sessions');
});

describe('F01 bejelentkezés', () => {
  it('érvényes adatokkal belép, a szerepkör MEMBER', async () => {
    const res = await api('POST', '/api/login', {
      body: { email: 'tag@example.com', password: 'Tag12345!' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'MEMBER');
    assert.ok(res.headers.getSetCookie()[0].includes('HttpOnly'));
  });

  it('hibás jelszóval 401', async () => {
    const res = await api('POST', '/api/login', {
      body: { email: 'tag@example.com', password: 'rossz' },
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'Hibás e-mail vagy jelszó.');
  });

  it('hiányzó jelszóval 400', async () => {
    const res = await api('POST', '/api/login', {
      body: { email: 'tag@example.com' },
    });
    assert.equal(res.status, 400);
  });

  it('bejelentkezés nélkül a /api/me 401', async () => {
    assert.equal((await api('GET', '/api/me')).status, 401);
  });

  it('kijelentkezés után a régi süti érvénytelen', async () => {
    const cookie = await login('tag@example.com', 'Tag12345!');
    assert.equal((await api('GET', '/api/me', { cookie })).status, 200);
    await api('POST', '/api/logout', { cookie });
    assert.equal((await api('GET', '/api/me', { cookie })).status, 401);
  });
});

describe('F02 óra meghirdetése', () => {
  it('érvényes óra létrejön (201)', async () => {
    const res = await createSession(admin);
    assert.equal(res.status, 201);
    assert.ok(res.body.id);
  });

  it('átfedő óra ugyanabban a teremben 409', async () => {
    assert.equal((await createSession(admin, slot(24))).status, 201);
    const res = await createSession(admin, slot(24.5));
    assert.equal(res.status, 409);
  });

  it('közvetlenül egymás utáni óra megengedett', async () => {
    assert.equal((await createSession(admin, slot(24))).status, 201);
    assert.equal((await createSession(admin, slot(25))).status, 201);
  });

  it('másik teremben ugyanabban az idősávban megengedett', async () => {
    assert.equal((await createSession(admin, { roomId: 1 })).status, 201);
    assert.equal((await createSession(admin, { roomId: 2 })).status, 201);
  });

  it('a kapacitás határértékei: 0 és 51 hibás, 1 és 50 érvényes', async () => {
    assert.equal((await createSession(admin, { capacity: 0 })).status, 400);
    assert.equal((await createSession(admin, { capacity: 51 })).status, 400);
    assert.equal((await createSession(admin, { capacity: 1, ...slot(24) })).status, 201);
    assert.equal((await createSession(admin, { capacity: 50, ...slot(30) })).status, 201);
  });

  it('az időtartam határértékei: 14 és 181 hibás, 15 és 180 érvényes', async () => {
    assert.equal((await createSession(admin, slot(24, 14))).status, 400);
    assert.equal((await createSession(admin, slot(24, 181))).status, 400);
    assert.equal((await createSession(admin, slot(24, 15))).status, 201);
    assert.equal((await createSession(admin, slot(30, 180))).status, 201);
  });

  it('a befejezés a kezdés előtt 400', async () => {
    assert.equal((await createSession(admin, slot(24, -30))).status, 400);
  });

  it('múltbeli kezdés 400', async () => {
    assert.equal((await createSession(admin, slot(-2))).status, 400);
  });

  it('tag nem hirdethet órát (403), bejelentkezés nélkül 401', async () => {
    assert.equal((await createSession(tag)).status, 403);
    assert.equal((await createSession(undefined)).status, 401);
  });
});

describe('F03 helyfoglalás és várólista', () => {
  it('szabad hely esetén CONFIRMED', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 2 });
    const res = await book(tag, id);
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'CONFIRMED');
  });

  it('az utolsó hely CONFIRMED, a következő jelentkező WAITLISTED', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 1 });
    assert.equal((await book(tag, id)).body.status, 'CONFIRMED');
    assert.equal((await book(tag2, id)).body.status, 'WAITLISTED');
  });

  it('duplikált jelentkezés 409, nem jön létre új rekord', async () => {
    const id = insertSession({ startInMin: 24 * 60 });
    await book(tag, id);
    const res = await book(tag, id);
    assert.equal(res.status, 409);
    assert.equal(activeCount('tag@example.com', id), 1);
  });

  it('admin nem foglalhat (403), bejelentkezés nélkül 401', async () => {
    const id = insertSession({ startInMin: 24 * 60 });
    assert.equal((await book(admin, id)).status, 403);
    assert.equal((await book(undefined, id)).status, 401);
  });

  it('nem létező óra 404, érvénytelen azonosító 400', async () => {
    assert.equal((await book(tag, 9999)).status, 404);
    assert.equal((await book(tag, 'abc')).status, 400);
  });

  it('elkezdődött vagy törölt órára nem lehet jelentkezni (409)', async () => {
    const started = insertSession({ startInMin: -10 });
    const cancelled = insertSession({ startInMin: 24 * 60, status: 'CANCELLED' });
    assert.equal((await book(tag, started)).status, 409);
    assert.equal((await book(tag, cancelled)).status, 409);
  });

  it('egyidejű kérésekből az utolsó helyet csak az egyik kapja', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 1 });
    const results = await Promise.all([book(tag, id), book(tag2, id)]);
    const statuses = results.map((r) => r.body.status).sort();
    assert.deepEqual(statuses, ['CONFIRMED', 'WAITLISTED']);
  });
});

describe('F04 lemondás és előreléptetés', () => {
  it('visszaigazolt hely lemondásakor a várólista első tagja előrelép', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 1 });
    const first = await book(tag, id);
    const second = await book(tag2, id);
    const res = await cancelBooking(tag, first.body.id);
    assert.equal(res.status, 200);
    assert.equal(res.body.promotedBookingId, second.body.id);
    assert.equal(bookingStatus(first.body.id), 'CANCELLED');
    assert.equal(bookingStatus(second.body.id), 'CONFIRMED');
  });

  it('a legrégebben jelentkező várakozó lép előre', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 1 });
    const first = await book(tag, id);
    const second = await book(tag2, id);
    const third = await book(tag3, id);
    await cancelBooking(tag, first.body.id);
    assert.equal(bookingStatus(second.body.id), 'CONFIRMED');
    assert.equal(bookingStatus(third.body.id), 'WAITLISTED');
  });

  it('várólistás jelentkezés lemondásakor nincs előreléptetés', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 1 });
    const first = await book(tag, id);
    const second = await book(tag2, id);
    const res = await cancelBooking(tag2, second.body.id);
    assert.equal(res.status, 200);
    assert.equal(res.body.promotedBookingId, null);
    assert.equal(bookingStatus(first.body.id), 'CONFIRMED');
  });

  it('60 percen belül nem mondható le (409), az állapot nem változik', async () => {
    const id = insertSession({ startInMin: 59 });
    const booked = await book(tag, id);
    const res = await cancelBooking(tag, booked.body.id);
    assert.equal(res.status, 409);
    assert.equal(bookingStatus(booked.body.id), 'CONFIRMED');
  });

  it('61 perccel a kezdés előtt lemondható', async () => {
    const id = insertSession({ startInMin: 61 });
    const booked = await book(tag, id);
    assert.equal((await cancelBooking(tag, booked.body.id)).status, 200);
  });

  it('más tag jelentkezését nem lehet lemondani (404)', async () => {
    const id = insertSession({ startInMin: 24 * 60 });
    const booked = await book(tag, id);
    assert.equal((await cancelBooking(tag2, booked.body.id)).status, 404);
    assert.equal(bookingStatus(booked.body.id), 'CONFIRMED');
  });

  it('már lemondott jelentkezés újra lemondása 409', async () => {
    const id = insertSession({ startInMin: 24 * 60 });
    const booked = await book(tag, id);
    await cancelBooking(tag, booked.body.id);
    assert.equal((await cancelBooking(tag, booked.body.id)).status, 409);
  });

  it('érvénytelen azonosító 400, admin 403', async () => {
    assert.equal((await cancelBooking(tag, 'abc')).status, 400);
    assert.equal((await cancelBooking(admin, 1)).status, 403);
  });
});

describe('F05 óra törlése', () => {
  it('az óra és az aktív jelentkezések lezárulnak, nincs előreléptetés', async () => {
    const id = insertSession({ startInMin: 24 * 60, capacity: 1 });
    const first = await book(tag, id);
    const second = await book(tag2, id);
    const res = await cancelSession(admin, id);
    assert.equal(res.status, 200);
    assert.equal(res.body.cancelledBookings, 2);
    assert.equal(sessionStatus(id), 'CANCELLED');
    assert.equal(bookingStatus(first.body.id), 'CANCELLED');
    assert.equal(bookingStatus(second.body.id), 'CANCELLED');
  });

  it('a törölt óra idősávja újra felhasználható', async () => {
    const created = await createSession(admin, slot(24));
    await cancelSession(admin, created.body.id);
    assert.equal((await createSession(admin, slot(24))).status, 201);
  });

  it('a törölt óra nem jelenik meg a listában', async () => {
    const created = await createSession(admin);
    await cancelSession(admin, created.body.id);
    const list = await api('GET', '/api/sessions', { cookie: tag });
    assert.equal(list.body.length, 0);
  });

  it('tag nem törölhet órát (403), bejelentkezés nélkül 401', async () => {
    const id = insertSession({ startInMin: 24 * 60 });
    assert.equal((await cancelSession(tag, id)).status, 403);
    assert.equal((await cancelSession(undefined, id)).status, 401);
    assert.equal(sessionStatus(id), 'SCHEDULED');
  });

  it('nem létező óra 404, érvénytelen azonosító 400', async () => {
    assert.equal((await cancelSession(admin, 9999)).status, 404);
    assert.equal((await cancelSession(admin, 'abc')).status, 400);
  });

  it('már törölt óra újratörlése 409', async () => {
    const id = insertSession({ startInMin: 24 * 60 });
    await cancelSession(admin, id);
    assert.equal((await cancelSession(admin, id)).status, 409);
  });

  it('elkezdődött óra nem törölhető (409)', async () => {
    const id = insertSession({ startInMin: -10 });
    assert.equal((await cancelSession(admin, id)).status, 409);
    assert.equal(sessionStatus(id), 'SCHEDULED');
  });
});

it('TC-01.H1 - jelszohossz: 128 es 129 karakter', async () => {
  const results = [];

  for (const length of [128, 129]) {
    const response = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'tag@example.com',
        password: 'x'.repeat(length),
      }),
    });

    const body = await response.json();
    console.log(`TC-01.H1 | ${length} karakter | HTTP ${response.status}`, body);

    results.push({
      length,
      status: response.status,
      hasCookie: response.headers.has('set-cookie'),
    });
  }

  assert.deepEqual(results, [
    { length: 128, status: 401, hasCookie: false },
    { length: 129, status: 400, hasCookie: false },
  ]);
});

it('TC-05.H1 - oratorles: 1 ms-mal elotte es a kezdeskor', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });

  const startsInOneMs = insertSession({ startInMin: 1 });
  const startsNow = insertSession({ startInMin: 2 });

  const setSlot = db.prepare(`
    UPDATE class_sessions
    SET starts_at = ?, ends_at = ?
    WHERE id = ?
  `);

  for (const [id, start] of [[startsInOneMs, now + 1], [startsNow, now]]) {
    setSlot.run(
      new Date(start).toISOString(),
      new Date(start + 60 * 60 * 1000).toISOString(),
      id
    );
    assert.equal(sessionStatus(id), 'SCHEDULED');
  }

  const beforeStart = await cancelSession(admin, startsInOneMs);
  assert.equal(beforeStart.status, 200, 'Kezdés előtt 1 ms-mal törölhető');
  assert.equal(sessionStatus(startsInOneMs), 'CANCELLED');

  const atStart = await cancelSession(admin, startsNow);
  assert.equal(atStart.status, 409, 'A kezdés pillanatában már nem törölhető');
  assert.equal(sessionStatus(startsNow), 'SCHEDULED');
});