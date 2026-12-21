const test = require("node:test");
const assert = require("node:assert/strict");
const { createThumbnails } = require("../desktop/thumbnails.cjs");

const photo = id => ({ id, path: id + ".JPG", kind: "photo" });

test("Windows JPEG thumbnails need no engine opens", async () => {
  const service = createThumbnails({
    platform: "win32",
    nativeImage: {
      async createThumbnailFromPath(path, size) {
        assert.equal(path, "a.JPG");
        assert.deepEqual(size, { width: 320, height: 320 });
        return { isEmpty: () => false, toJPEG: () => Buffer.from("jpeg") };
      },
    },
    worker: { stop() {} },
  });
  assert.equal(await service.get(photo("a")), "data:image/jpeg;base64,anBlZw==");
  service.stop();
});

test("fallback serializes open/render pairs and survives a failed decode", async () => {
  const calls = [];
  const worker = {
    async start() { this.child = true; },
    async request(op, { key }) {
      calls.push([op, key]);
      if (key === "bad") throw Error("decode");
    },
    stop() { this.child = false; },
  };
  const service = createThumbnails({
    platform: "win32", worker,
    nativeImage: { async createThumbnailFromPath() { return { isEmpty: () => true }; } },
    async render(engine, id, detail) {
      assert.equal(engine, worker);
      assert.equal(detail, false);
      calls.push(["render", id]);
      return id;
    },
  });
  try {
    const results = await Promise.allSettled(["bad", "a", "b"].map(id => service.get(photo(id))));
    assert.equal(results[0].reason.message, "decode");
    assert.deepEqual(calls, [["open", "bad"], ["open", "a"], ["render", "a"], ["open", "b"], ["render", "b"]]);
  } finally { service.stop(); }
  assert.equal(worker.child, false);
});
