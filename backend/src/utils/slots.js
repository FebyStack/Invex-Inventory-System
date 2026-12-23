// EBUSY: a waiting record is sent again (syncService).
const busy = () => Object.assign(new Error('Invex is busy. Try again in a moment.'), { statusCode: 503, code: 'EBUSY' });

/**
 * Work that only a few may do at the same time: `each` per key (a person) and `all` together. `take(key)` resolves, as
 * soon as there is room, to a function that gives the place back; after `ms` it gives up.
 */
function slots({ each, all = Infinity, ms }) {
  const used = new Map();
  const waiting = [];
  let total = 0;
  const free = (key) => total < all && (used.get(key) ?? 0) < each;

  const start = (key) => {
    total += 1;
    used.set(key, (used.get(key) ?? 0) + 1);
    let back = false;
    return () => {
      if (back) return;
      back = true;
      total -= 1;
      if (used.get(key) > 1) used.set(key, used.get(key) - 1); else used.delete(key);
      for (const next of waiting.filter((w) => !w.over)) {
        if (free(next.key)) { next.stop(); next.resolve(start(next.key)); }
      }
    };
  };

  return (key) => {
    if (free(key)) return Promise.resolve(start(key));
    return new Promise((resolve, reject) => {
      const me = { key, resolve };
      const timer = setTimeout(() => { me.stop(); reject(busy()); }, ms);
      me.stop = () => { me.over = true; clearTimeout(timer); waiting.splice(waiting.indexOf(me), 1); };
      waiting.push(me);
    });
  };
}

module.exports = { slots };
