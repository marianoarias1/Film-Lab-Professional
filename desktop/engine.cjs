const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
// Newline-delimited JSON, with optional length-prefixed binary photo frames.
// Bytes inside a bitmap (including LF) must never enter the UTF-8 decoder.
function readEngine(onMessage, onBitmap) {
  let parts = [], frame, offset = 0, id;
  return chunk => {
    while (chunk.length) {
      if (frame) {
        const count = Math.min(frame.length - offset, chunk.length);
        chunk.copy(frame,offset,0,count);
        offset += count;
        chunk = chunk.subarray(count);
        if (offset === frame.length) {
          onBitmap(id,frame);
          frame = null;
        }
        continue;
      }
      const end = chunk.indexOf(10);
      if (end < 0) { parts.push(chunk); return; }
      parts.push(chunk.subarray(0,end));
      chunk = chunk.subarray(end+1);
      const line = Buffer.concat(parts).toString("utf8");
      parts = [];
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!msg) continue;
      if (msg.bitmapBytes === undefined) { onMessage(msg); continue; }
      if (!Number.isSafeInteger(msg.bitmapBytes) || msg.bitmapBytes < 54 ||
          msg.bitmapBytes > 54 + 1800 * 1800 * 4) throw Error("Vista fuera de límites");
      id = msg.id;
      frame = Buffer.allocUnsafe(msg.bitmapBytes);
      offset = 0;
    }
  };
}
class Engine extends EventEmitter {
  constructor(binary, maxThreads = 8) {
    super();
    this.binary = binary;
    this.maxThreads = maxThreads;
    this.pending = new Map();
    this.nextId = 0;
  }
  async start() {
    if (this.child) return this.request("hello");
    const child = this.child = spawn(this.binary, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        RAYON_NUM_THREADS: String(
          Math.max(
            1,
            Math.min(this.maxThreads, require("node:os").availableParallelism() - 1),
          ),
        ),
      },
    });
    child.on("error", (error) => {
      if (this.child !== child) return;
      this.child = null;
      this.fail(error);
    });
    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.fail(
        new Error(`El motor se cerró (${code}). Volvé a abrir la aplicación.`),
      );
    });
    // A write can fail while the child is exiting. Request callbacks handle
    // their own rejection; retain a listener for the stream's error event.
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk) => {
      if (this.child === child) this.emit("log", chunk.toString().slice(-4000));
    });
    const consume = readEngine(msg => {
        if (this.child !== child) return;
        if (msg.event) {
          this.emit(msg.event, msg);
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        msg.error
          ? p.reject(Object.assign(new Error(msg.error), { diagnostics: msg.diagnostics }))
          : p.resolve({ ...msg.result, ...(p.bitmap && {bitmap:p.bitmap}), elapsedMs: msg.elapsedMs });
    }, (id, bitmap) => {
      const p = this.pending.get(id);
      if (p?.op === "preview") p.bitmap = bitmap;
    });
    child.stdout.on("data", chunk => {
      if (this.child !== child) return;
      try { consume(chunk); }
      catch (error) { child.kill(); this.fail(error); }
    });
    return this.request("hello");
  }
  request(op, data = {}) {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (!child) {
        reject(
          new Error(
            "No se encontró el motor. Ejecutá npm run build:engine primero.",
          ),
        );
        return;
      }
      const id = ++this.nextId;
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          reject(
            new Error(
              "El motor superó el tiempo de espera. Reiniciá la aplicación.",
            ),
          );
          if (this.child === child) child.kill();
        },
        op === "export" ? 24 * 60 * 60 * 1000 : 5 * 60 * 1000,
      );
      this.pending.set(id, { resolve, reject, timer, op });
      child.stdin.write(
        JSON.stringify({ ...data, id, op }, require("./object-mask.cjs").engineShape) + "\n",
        (e) => {
          if (e) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(e);
          }
        },
      );
    });
  }
  cancel() {
    const request = [...this.pending].find(([,p])=>p.op === "export");
    if(request)this.child?.stdin.write(JSON.stringify({ op: "cancel", id: request[0] }) + "\n");
  }
  fail(error, { notify = true } = {}) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    if (notify) this.emit("failure", error.message);
  }
  stop() {
    const child = this.child;
    if (!child) return;
    // A normal stop must release pending work without reporting a crash.
    this.child = null;
    this.fail(new Error("La aplicación se está cerrando."), { notify: false });
    child.kill();
  }
}
module.exports = { Engine, readEngine };
