// One render in flight and one replaceable latest intent. A continuous drag must
// still present intermediate results; only a different context invalidates them.
export class PreviewQueue {
  constructor({
    render,
    present,
    onError = () => {},
    onBusy = () => {},
    onSample = () => {},
    now = () => performance.now(),
  }) {
    Object.assign(this, { render, present, onError, onBusy, onSample, now });
    this.epoch = 0;
    this.pending = null;
    this.running = false;
    this.scheduled = false;
    this.coalesced = 0;
  }
  invalidate() {
    this.latestPhoto = null;
    this.epoch++;
    this.pending = null;
  }
  // Promote the last exact request on release, whether queued, rendering,
  // decoding or already on screen. Never match across photos or backends.
  requestPhoto(job) {
    const key = JSON.stringify([job.id, job.time, job.gpu, job.settings]);
    if (this.latestPhoto?.key === key) {
      Object.assign(this.latestPhoto.job, {
        interactive: job.interactive, refinement: job.refinement, revision: job.revision,
      });
      return true;
    }
    this.request(job);
    this.latestPhoto = {key, job:this.pending};
    return false;
  }
  request(job) {
    this.latestPhoto = null;
    if (this.pending) this.coalesced++;
    this.pending = { ...job, epoch: this.epoch };
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        void this.pump();
      });
    }
  }
  async pump() {
    if (this.running || !this.pending) return;
    this.running = true;
    this.onBusy(true);
    const job = this.pending;
    this.pending = null;
    const current = () => job.epoch === this.epoch &&
      (!this.pending || (job.draft && this.pending.draft) || (job.interactive && this.pending.interactive));
    const started = this.now();
    try {
      const result = await this.render(job);
      const received = this.now();
      let presented = false;
      if (current())
        presented = (await this.present(result, job, current)) !== false;
      if (!presented && this.latestPhoto?.job === job) this.latestPhoto = null;
      this.onSample({
        job,
        result,
        presented,
        coalesced: this.coalesced,
        ipcMs: received - started,
        presentationMs: this.now() - received,
        inputToPaintMs: presented ? this.now() - job.inputAt : null,
      });
    } catch (error) {
      if (this.latestPhoto?.job === job) this.latestPhoto = null;
      if (current()) this.onError(error, job);
    } finally {
      this.running = false;
      if (this.pending) void this.pump();
      else this.onBusy(false);
    }
  }
}
