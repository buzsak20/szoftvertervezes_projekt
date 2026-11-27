const CANCEL_LIMIT_MS = 60 * 60 * 1000;

function canCancel(startsAtIso, now = new Date()) {
  return new Date(startsAtIso).getTime() - now.getTime() >= CANCEL_LIMIT_MS;
}

module.exports = { canCancel, CANCEL_LIMIT_MS };