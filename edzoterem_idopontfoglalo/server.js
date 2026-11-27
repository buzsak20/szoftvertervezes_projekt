const express = require('express');
const path = require('node:path');
const { requireAuth, login, logout } = require('./auth');
const sessionsRouter = require('./sessions');
const bookingsRouter = require('./bookings');

const app = express();
const host = '127.0.0.1';
const port = 3000;

app.use(express.json({ limit: '10kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.post('/api/login', login);
app.post('/api/logout', logout);
app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.use('/api', sessionsRouter);
app.use('/api', bookingsRouter);

app.use(
  '/vendor/flatpickr',
  express.static(path.join(__dirname, 'node_modules', 'flatpickr', 'dist'))
);
app.use(express.static(path.join(__dirname, 'public')));

if (require.main === module) {
  app.listen(port, host, () => {
    console.log(`Az Órafoglaló fut: http://${host}:${port}`);
  });
}

module.exports = app;