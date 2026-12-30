export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** Does not leave an abort listener behind; rejected tasks are consumed. */
export function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void task.catch(() => {});
    return Promise.reject(new Error('Wait aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => { dispose(); reject(new Error('Wait aborted')); };
    const dispose = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    task.then(value => { dispose(); resolve(value); }, error => { dispose(); reject(error); });
  });
}
