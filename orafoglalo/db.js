const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('node:path');

const db = new DatabaseSync(
  process.env.DB_PATH || path.join(__dirname, 'orafoglalo.db')
);
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('MEMBER', 'ADMIN'))
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS class_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 50),
  status TEXT NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED', 'CANCELLED')),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  class_session_id INTEGER NOT NULL REFERENCES class_sessions(id),
  status TEXT NOT NULL
    CHECK (status IN ('CONFIRMED', 'WAITLISTED', 'CANCELLED')),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_bookings_active
  ON bookings(user_id, class_session_id)
  WHERE status IN ('CONFIRMED', 'WAITLISTED');
`);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function seed() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (count > 0) return;

  const addUser = db.prepare(
    'INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)'
  );
  addUser.run('admin@example.com', hashPassword('Admin123!'), 'ADMIN');
  addUser.run('tag@example.com', hashPassword('Tag12345!'), 'MEMBER');

  const addRoom = db.prepare('INSERT INTO rooms (name) VALUES (?)');
  addRoom.run('Nagyterem');
  addRoom.run('Kisterem');
}

seed();

module.exports = { db, verifyPassword, hashPassword };