const express = require('express');
const { db } = require('./db');
const { requireAuth, requireRole } = require('./auth');

const router = express.Router();
router.use(requireAuth);

const MIN_MINUTES = 15;
const MAX_MINUTES = 180;
const MIN_CAPACITY = 1;
const MAX_CAPACITY = 50;

function parseDate(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

router.get('/rooms', (_req, res) => {
  res.json(db.prepare('SELECT id, name FROM rooms ORDER BY name').all());
});

router.get('/sessions', (req, res) => {
  const rows = db.prepare(`
    SELECT s.id, s.title, s.starts_at, s.ends_at, s.capacity,
           r.name AS room_name,
           (SELECT COUNT(*) FROM bookings b
             WHERE b.class_session_id = s.id AND b.status = 'CONFIRMED')
             AS confirmed_count,
           (SELECT COUNT(*) FROM bookings b
             WHERE b.class_session_id = s.id AND b.status = 'WAITLISTED')
             AS waitlist_count,
           (SELECT b.status FROM bookings b
             WHERE b.class_session_id = s.id AND b.user_id = ?
               AND b.status IN ('CONFIRMED', 'WAITLISTED'))
             AS my_status,
           (SELECT b.id FROM bookings b
             WHERE b.class_session_id = s.id AND b.user_id = ?
               AND b.status IN ('CONFIRMED', 'WAITLISTED'))
             AS my_booking_id
    FROM class_sessions s
    JOIN rooms r ON r.id = s.room_id
    WHERE s.status = 'SCHEDULED' AND s.starts_at > ?
    ORDER BY s.starts_at
  `).all(req.user.id, req.user.id, new Date().toISOString());
  res.json(rows);
});

router.post('/sessions', requireRole('ADMIN'), (req, res) => {
  const { title, roomId, startsAt, endsAt, capacity } = req.body || {};

  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (cleanTitle.length < 1 || cleanTitle.length > 100) {
    return res.status(400).json({ error: 'A cím 1–100 karakter lehet.' });
  }

  if (!Number.isInteger(roomId)) {
    return res.status(400).json({ error: 'Válasszon termet.' });
  }

  const start = parseDate(startsAt);
  const end = parseDate(endsAt);
  if (!start || !end) {
    return res.status(400).json({ error: 'Érvénytelen kezdési vagy befejezési időpont.' });
  }
  if (start <= new Date()) {
    return res.status(400).json({ error: 'A kezdésnek jövőbeli időpontnak kell lennie.' });
  }

  const minutes = (end - start) / 60000;
  if (minutes < MIN_MINUTES || minutes > MAX_MINUTES) {
    return res.status(400).json({
      error: `Az óra hossza ${MIN_MINUTES}–${MAX_MINUTES} perc lehet.`,
    });
  }

  if (!Number.isInteger(capacity) ||
      capacity < MIN_CAPACITY || capacity > MAX_CAPACITY) {
    return res.status(400).json({
      error: `A férőhelyek száma ${MIN_CAPACITY}–${MAX_CAPACITY} közötti egész szám.`,
    });
  }

  const room = db.prepare('SELECT id FROM rooms WHERE id = ?').get(roomId);
  if (!room) {
    return res.status(404).json({ error: 'A terem nem található.' });
  }

  const startIso = start.toISOString();
  const endIso = end.toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const conflict = db.prepare(`
      SELECT id FROM class_sessions
      WHERE room_id = ? AND status = 'SCHEDULED'
        AND starts_at < ? AND ends_at > ?
    `).get(roomId, endIso, startIso);

    if (conflict) {
      db.exec('ROLLBACK');
      return res.status(409).json({ error: 'A terem ebben az idősávban már foglalt.' });
    }

    const result = db.prepare(`
      INSERT INTO class_sessions
        (room_id, created_by, title, starts_at, ends_at, capacity, status)
      VALUES (?, ?, ?, ?, ?, ?, 'SCHEDULED')
    `).run(roomId, req.user.id, cleanTitle, startIso, endIso, capacity);

    db.exec('COMMIT');
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (error) {
    db.exec('ROLLBACK');
    console.error(error);
    res.status(500).json({ error: 'Szerverhiba történt.' });
  }
});

router.post('/sessions/:id/cancel', requireRole('ADMIN'), (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Érvénytelen óraazonosító.' });
  }
  const sessionId = Number(req.params.id);

  db.exec('BEGIN IMMEDIATE');
  try {
    const session = db
      .prepare('SELECT id, starts_at, status FROM class_sessions WHERE id = ?')
      .get(sessionId);

    if (!session) {
      db.exec('ROLLBACK');
      return res.status(404).json({ error: 'Az óra nem található.' });
    }

    if (session.status === 'CANCELLED') {
      db.exec('ROLLBACK');
      return res.status(409).json({ error: 'Az óra már törölve van.' });
    }

    if (new Date(session.starts_at) <= new Date()) {
      db.exec('ROLLBACK');
      return res.status(409).json({ error: 'Az már elkezdődött órát nem lehet törölni.' });
    }

    db.prepare("UPDATE class_sessions SET status = 'CANCELLED' WHERE id = ?")
      .run(sessionId);

    const result = db.prepare(`
      UPDATE bookings SET status = 'CANCELLED'
      WHERE class_session_id = ? AND status IN ('CONFIRMED', 'WAITLISTED')
    `).run(sessionId);

    db.exec('COMMIT');
    res.json({
      status: 'CANCELLED',
      cancelledBookings: Number(result.changes),
    });
  } catch (error) {
    db.exec('ROLLBACK');
    console.error(error);
    res.status(500).json({ error: 'Szerverhiba történt.' });
  }
});

module.exports = router;