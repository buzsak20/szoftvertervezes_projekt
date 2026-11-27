const test = require('node:test');
const assert = require('node:assert/strict');
const { canCancel } = require('../rules');

const start = '2030-01-01T12:00:00.000Z';
const minutesBefore = (m) =>
  new Date(new Date(start).getTime() - m * 60000);

test('61 perccel a kezdés előtt lemondható', () => {
  assert.equal(canCancel(start, minutesBefore(61)), true);
});

test('pontosan 60 perccel a kezdés előtt lemondható', () => {
  assert.equal(canCancel(start, minutesBefore(60)), true);
});

test('59 perccel a kezdés előtt nem mondható le', () => {
  assert.equal(canCancel(start, minutesBefore(59)), false);
});

test('a kezdés után nem mondható le', () => {
  assert.equal(canCancel(start, minutesBefore(-1)), false);
});