// Never open a background original in the editor's single-source engine.
function createThumbnails({ nativeImage, platform, worker, render }) {
  let tail = Promise.resolve(), idle, stopped = false;
  async function load(file) {
    if (stopped) throw new Error("La aplicación se está cerrando.");
    clearTimeout(idle);
    try {
      if (platform === "win32" && /\.jpe?g$/i.test(file.path)) {
        try {
          const image = await nativeImage.createThumbnailFromPath(file.path, { width: 320, height: 320 });
          if (!image.isEmpty()) return "data:image/jpeg;base64," + image.toJPEG(84).toString("base64");
        } catch {
          // Windows may have no thumbnail provider for this file.
        }
      }
      if (stopped) throw new Error("La aplicación se está cerrando.");
      if (!worker.child) await worker.start();
      await worker.request("open", { key: file.id, path: file.path, kind: file.kind });
      return await render(worker, file.id, false);
    } finally {
      if (!stopped && worker.child) idle = setTimeout(() => worker.stop(), 10000);
    }
  }
  return {
    get(file) {
      const result = tail.then(() => load(file));
      tail = result.catch(() => {});
      return result;
    },
    stop() { stopped = true; clearTimeout(idle); worker.stop(); },
  };
}
module.exports = { createThumbnails };
