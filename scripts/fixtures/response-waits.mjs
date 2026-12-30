// A stopped stream, failed test or released gate must not leave a long
// timeout or a listener holding the response and its request body alive.
export function responseWait(res, ms, listeners) {
  if (res.destroyed || res.writableEnded) return Promise.resolve();
  return new Promise(resolve => {
    const timer = ms == null ? undefined : setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      res.off('close', finish);
      listeners?.delete(finish);
      resolve();
    }
    res.once('close', finish);
    listeners?.add(finish);
  });
}

export function responseGates() {
  const entries = new Map();
  function entry(name) {
    if (!entries.has(name)) entries.set(name, { listeners: new Set(), released: false, reached: 0 });
    return entries.get(name);
  }
  function release(name) {
    const current = entry(name);
    current.released = true;
    for (const finish of current.listeners) finish();
  }
  return {
    wait(res, name, timeout) {
      const current = entry(name);
      current.reached++;
      if (!current.released) return responseWait(res, timeout, current.listeners);
    },
    release,
    reached: name => entries.get(name)?.reached ?? 0,
    close() { for (const name of entries.keys()) release(name); },
  };
}
