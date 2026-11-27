const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync('orafoglalo.db');
db.exec('PRAGMA foreign_keys = ON');

db.exec('DELETE FROM bookings');
db.exec('DELETE FROM class_sessions');
db.exec("DELETE FROM sqlite_sequence WHERE name IN ('bookings', 'class_sessions')");

console.log('Az órák és a foglalások törölve.');