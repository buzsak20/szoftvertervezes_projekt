const { db, hashPassword } = require('./db');

db.prepare(
  'INSERT OR IGNORE INTO users (email, password_hash, role) VALUES (?, ?, ?)'
).run('tag2@example.com', hashPassword('Tag22345!'), 'MEMBER');

console.log('A második tag létrehozva: tag2@example.com / Tag22345!');