const express = require('express');
const { db } = require('./db');
const { requireAuth, requireRole } = require('./auth');
const { canCancel } = require('./rules');

const router = express.Router();

router.post(
  '/sessions/:id/bookings',
  requireAuth,
  requireRole('MEMBER'),
  (req, res) => {
    if (!/^\d+$/.test(req.params.id)) {
      return res.status(400).json({ error: 'Érvénytelen óraazonosító.' });
    }
    const sessionId = Number(req.params.id);

    db.exec('BEGIN IMMEDIATE');
    try {
      const session = db
        .prepare('SELECT id, capacity, starts_at, status FROM class_sessions WHERE id = ?')
        .get(sessionId);

      if (!session) {
        db.exec('ROLLBACK');
        return res.status(404).json({ error: 'Az óra nem található.' });
      }

      if (session.status !== 'SCHEDULED' ||
          new Date(session.starts_at) <= new Date()) {
        db.exec('ROLLBACK');
        return res.status(409).json({ error: 'Erre az órára már nem lehet jelentkezni.' });
      }

      const existing = db.prepare(`
        SELECT id FROM bookings
        WHERE user_id = ? AND class_session_id = ?
          AND status IN ('CONFIRMED', 'WAITLISTED')
      `).get(req.user.id, sessionId);

      if (existing) {
        db.exec('ROLLBACK');
        return res.status(409).json({ error: 'Már jelentkezett erre az órára.' });
      }

      const { confirmed } = db.prepare(`
        SELECT COUNT(*) AS confirmed FROM bookings
        WHERE class_session_id = ? AND status = 'CONFIRMED'
      `).get(sessionId);

      const status = confirmed < session.capacity ? 'CONFIRMED' : 'WAITLISTED';

      const result = db.prepare(`
        INSERT INTO bookings (user_id, class_session_id, status, created_at)
        VALUES (?, ?, ?, ?)
      `).run(req.user.id, sessionId, status, new Date().toISOString());

      db.exec('COMMIT');
      res.status(201).json({ id: Number(result.lastInsertRowid), status });
    } catch (error) {
      db.exec('ROLLBACK');
      console.error(error);
      res.status(500).json({ error: 'Szerverhiba történt.' });
    }
  }
);

router.post(
  '/bookings/:id/cancel',
  requireAuth,
  requireRole('MEMBER'),
  (req, res) => {
    if (!/^\d+$/.test(req.params.id)) {
      return res.status(400).json({ error: 'Érvénytelen jelentkezésazonosító.' });
    }
    const bookingId = Number(req.params.id);

    db.exec('BEGIN IMMEDIATE');
    try {
      const booking = db.prepare(`
        SELECT b.id, b.status, b.class_session_id, s.starts_at
        FROM bookings b
        JOIN class_sessions s ON s.id = b.class_session_id
        WHERE b.id = ? AND b.user_id = ?
      `).get(bookingId, req.user.id);

      if (!booking) {
        db.exec('ROLLBACK');
        return res.status(404).json({ error: 'A jelentkezés nem található.' });
      }

      if (booking.status === 'CANCELLED') {
        db.exec('ROLLBACK');
        return res.status(409).json({ error: 'A jelentkezés már le van mondva.' });
      }

      if (!canCancel(booking.starts_at)) {
        db.exec('ROLLBACK');
        return res.status(409).json({
          error: 'Lemondani az óra kezdete előtt legalább 60 perccel lehet.',
        });
      }

      db.prepare("UPDATE bookings SET status = 'CANCELLED' WHERE id = ?")
        .run(bookingId);

      let promotedBookingId = null;
      if (booking.status === 'CONFIRMED') {
        const next = db.prepare(`
          SELECT id FROM bookings
          WHERE class_session_id = ? AND status = 'WAITLISTED'
          ORDER BY created_at, id
          LIMIT 1
        `).get(booking.class_session_id);

        if (next) {
          db.prepare("UPDATE bookings SET status = 'CONFIRMED' WHERE id = ?")
            .run(next.id);
          promotedBookingId = next.id;
        }
      }

      db.exec('COMMIT');
      res.json({ status: 'CANCELLED', promotedBookingId });
    } catch (error) {
      db.exec('ROLLBACK');
      console.error(error);
      res.status(500).json({ error: 'Szerverhiba történt.' });
    }
  }
);

module.exports = router;