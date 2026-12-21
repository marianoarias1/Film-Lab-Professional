// Native development owns every edit. WebGL only displays decoded pixels.
const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D photo;
out vec4 color;
void main() {
  color = texture(photo, uv);
}`;

export function hardwareRenderer(name) {
  return !!name && !/swiftshader|llvmpipe|softpipe|software|basic render|\bwarp\b/i.test(name);
}

export function createRenderer(canvas) {
  const gl = canvas.getContext("webgl2", {alpha:false, antialias:false, failIfMajorPerformanceCaveat:true});
  if (!gl) throw Error("WebGL 2 no disponible");
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const name = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  if (!hardwareRenderer(name)) throw Error("Renderizado por software");
  const program = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader,code);
    gl.compileShader(shader);
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  let source;
  return image => {
    if (gl.isContextLost()) throw Error("Contexto perdido");
    if (source !== image) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Textura no disponible");
      source = image;
    }
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
}

export function mountGpuPreview($, recover) {
  const toggle = $("gpuEnabled"), status = $("gpuStatus");
  function overlay() {
    const layer = document.createElement("canvas");
    layer.hidden = true;
    layer.setAttribute("aria-hidden","true");
    layer.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none";
    $("imageWrap").append(layer);
    return layer;
  }
  const canvas = overlay(), cpu = overlay();
  let render, failed = false, backend = "Automático";
  try { toggle.checked = localStorage.getItem("filmlab.gpu") !== "off"; } catch {}
  function describe() {
    status.textContent = "Revelado y arrastre · " + (toggle.checked ? backend : "CPU");
  }
  describe();
  function stop() {
    canvas.hidden = cpu.hidden = true;
  }
  canvas.addEventListener("webglcontextlost", () => {
    failed = true;
    if (!canvas.hidden) { stop(); recover(); }
  });
  toggle.onchange = () => {
    try { localStorage.setItem("filmlab.gpu",toggle.checked ? "on" : "off"); } catch {}
    backend = "Automático";
    stop();
    describe();
    recover();
  };
  return {
    stop,
    get enabled() { return toggle.checked; },
    // Use identical sampling while scrubbing and at rest. The underlying img
    // remains the fallback, layout anchor and pointer target for masks.
    present(image, result) {
      stop();
      if (result) backend = result.photoBackend === "gpu" ? "GPU · " + (result.adapter || "nativa") : "CPU";
      if (toggle.checked && !failed) {
        try {
          render ??= createRenderer(canvas);
          render(image);
          canvas.hidden = false;
          describe();
          return;
        } catch { failed = true; }
      }
      if (cpu.width !== image.naturalWidth || cpu.height !== image.naturalHeight) {
        cpu.width = image.naturalWidth;
        cpu.height = image.naturalHeight;
      }
      const ctx = cpu.getContext("2d");
      if (ctx) {
        ctx.drawImage(image,0,0);
        cpu.hidden = false;
      }
      describe();
    },
  };
}
