const { db } = require('./db');

const rows = db.prepare(`
  SELECT b.id AS booking_id, u.email, b.class_session_id AS session_id,
         b.status AS booking_status, s.status AS session_status
  FROM bookings b
  JOIN users u ON u.id = b.user_id
  JOIN class_sessions s ON s.id = b.class_session_id
  ORDER BY b.id
`).all();

console.table(rows.map((row) => ({ ...row })));