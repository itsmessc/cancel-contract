/**
 * Track callback promises separately from sockets. A handler may finish its
 * response before its asynchronous work settles; cleanup must not report
 * success while that work can still reject.
 */
export class TrackedTasks {
  readonly #pending = new Set<Promise<void>>();
  readonly #fault: () => void;
  constructor(fault: () => void) { this.#fault = fault; }

  track(value: void | Promise<void>, onFailure: () => void): void {
    if (value === undefined) return;
    if (this.#pending.size >= 512) {
      this.#fault();
      void Promise.resolve(value).catch(() => {});
      throw new Error('HTTP callback task limit exceeded');
    }
    const task = Promise.resolve(value).then(() => {}, () => {
      this.#fault();
      try { onFailure(); } catch { this.#fault(); }
    });
    this.#pending.add(task);
    void task.then(() => this.#pending.delete(task));
  }

  async drain(): Promise<void> {
    while (this.#pending.size) await Promise.all([...this.#pending]);
  }
}
