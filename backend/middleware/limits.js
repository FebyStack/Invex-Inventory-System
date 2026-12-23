/** At most `perMinute` requests a minute for each person or shared device; what is left grows back all the time. Kept in memory: there is one server. */
const limit = (perMinute) => {
  const asked = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const id = req.user.id ?? `device ${req.user.device.id}`;
    if (asked.size > 500) for (const [who, { at }] of asked) if (now - at > 60_000) asked.delete(who); // full again
    const { left, at } = asked.get(id) ?? { left: perMinute, at: now };
    const has = Math.min(perMinute, left + ((now - at) / 60_000) * perMinute);
    if (has < 1) {
      const seconds = Math.ceil(((1 - has) * 60) / perMinute);
      return res.status(429).set('Retry-After', String(seconds)).json({
        success: false, code: 'TOO_MANY_REQUESTS', message: `That was a lot in a short time. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`, retry_after_seconds: seconds,
      });
    }
    asked.set(id, { left: has - 1, at: now });
    return next();
  };
};

module.exports = { limit };
