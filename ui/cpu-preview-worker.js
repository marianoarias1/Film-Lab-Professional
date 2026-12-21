// Display-only equivalent of the interactive shader. Keep the source pixels
// immutable and move the per-pixel loop off the renderer's event thread.
function smooth(a, b, value) {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function adjust(src, dest, key, change) {
  const d = change / 100;
  if (key === "exposure" || key === "contrast") {
    const map = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      if (key === "contrast") map[i] = ((x - .46) * 2 ** d + .46) * 255;
      else {
        const v = (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4) * 2 ** change;
        map[i] = 255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055);
      }
    }
    for (let i = 0; i < src.length; i += 4) {
      dest[i] = map[src[i]];
      dest[i+1] = map[src[i+1]];
      dest[i+2] = map[src[i+2]];
      dest[i+3] = 255;
    }
    return;
  }
  const offset = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const y = i / 255;
    const weight = key === "highlights" ? smooth(.35,.92,y)
      : key === "shadows" ? 1 - smooth(.08,.65,y)
      : key === "whites" ? smooth(.62,1,y) : 1 - smooth(0,.38,y);
    offset[i] = weight * d * .26 * 255;
  }
  const sat = key === "saturation", amount = Math.max(0, 1 + d);
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i], g = src[i+1], b = src[i+2];
    const y = .2126*r + .7152*g + .0722*b;
    const diff = offset[Math.round(y)];
    dest[i] = sat ? y + (r-y)*amount : r+diff;
    dest[i+1] = sat ? y + (g-y)*amount : g+diff;
    dest[i+2] = sat ? y + (b-y)*amount : b+diff;
    dest[i+3] = 255;
  }
}

let pixels, frame, surface, ctx;
self.onmessage = ({data: {image, key, change, epoch}}) => {
  if (image) {
    surface = new OffscreenCanvas(image.width, image.height);
    ctx = surface.getContext("2d", {willReadFrequently:true});
    ctx.drawImage(image, 0, 0);
    image.close();
    pixels = ctx.getImageData(0, 0, surface.width, surface.height).data;
    frame = ctx.createImageData(surface.width, surface.height);
  }
  adjust(pixels, frame.data, key, change);
  ctx.putImageData(frame, 0, 0);
  const bitmap = surface.transferToImageBitmap();
  self.postMessage({bitmap, epoch}, [bitmap]);
};
