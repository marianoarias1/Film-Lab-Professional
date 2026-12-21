// Only decoded 640px drafts are eligible, never detail frames or originals.
export class Navigation {
  constructor({ request, ready, delay = 550 }) {
    this.request = request;
    this.ready = ready;
    this.delay = delay;
    this.cache = new Map();
    this.generation = 0;
  }
  key(file, settings = file.settings) {
    return JSON.stringify([file.path, file.identity, settings]);
  }
  remember(file, settings, image) {
    const key = this.key(file, settings);
    if (key !== this.key(file) || key.length > 512000) return;
    this.cache.delete(file);
    this.cache.set(file, { key, image });
    if (this.cache.size > 10) this.cache.delete(this.cache.keys().next().value);
  }
  get(file) {
    const entry = this.cache.get(file);
    if (!entry || file.missing || entry.key !== this.key(file)) return null;
    this.cache.delete(file);
    this.cache.set(file, entry);
    return entry.image;
  }
  cancel() {
    clearTimeout(this.timer);
    this.generation++;
    this.pending = [];
  }
  plan(files, active, direction) {
    this.cancel();
    if (!this.request) return;
    const index = files.indexOf(active);
    if (index < 0) return;
    this.pending = [direction, -direction, 2 * direction, -2 * direction]
      .map(offset => files[index + offset])
      .filter(f => f?.kind === "photo" && !f.missing);
    this.timer = setTimeout(() => this.pump(), this.delay);
  }
  async pump() {
    if (this.running || !this.ready()) return;
    const generation = this.generation;
    this.running = true;
    try {
      while (this.pending.length && generation === this.generation && this.ready()) {
        const file = this.pending.shift();
        if (this.get(file)) continue;
        const settings = structuredClone(file.settings);
        try {
          const image = await this.request(file.id, settings);
          if (generation === this.generation && image) this.remember(file, settings, image);
        } catch { /* Foreground open reports missing or unsupported originals. */ }
      }
    } finally {
      this.running = false;
      if (generation !== this.generation && this.pending.length) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.pump(), this.delay);
      }
    }
  }
}
