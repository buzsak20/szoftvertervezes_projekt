const crypto = require('node:crypto');
const { db, verifyPassword } = require('./db');

const SESSION_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();
const COOKIE_NAME = 'sid';

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function currentUser(req) {
  const token = readCookie(req, COOKIE_NAME);
  const session = token && sessions.get(token);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session.user;
}

function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Nincs bejelentkezve.' });
  }
  req.user = user;
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (req.user.role !== role) {
      return res.status(403).json({ error: 'Nincs jogosultsága a művelethez.' });
    }
    next();
  };
}

function login(req, res) {
  const { email, password } = req.body || {};

  if (typeof email !== 'string' || typeof password !== 'string' ||
      email.trim() === '' || password === '' || email.length > 254 ||
      password.length > 128) {
    return res.status(400).json({ error: 'Az e-mail és a jelszó megadása kötelező.' });
  }

  const row = db
    .prepare('SELECT id, email, password_hash, role FROM users WHERE email = ?')
    .get(email.trim().toLowerCase());

  if (!row || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: 'Hibás e-mail vagy jelszó.' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const user = { id: row.id, email: row.email, role: row.role };
  sessions.set(token, { user, expiresAt: Date.now() + SESSION_MS });

  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}`
  );
  res.json({ user });
}

function logout(req, res) {
  const token = readCookie(req, COOKIE_NAME);
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.status(204).end();
}

module.exports = { requireAuth, requireRole, login, logout };