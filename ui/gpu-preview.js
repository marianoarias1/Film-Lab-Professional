// Temporary display-referred feedback. The native pipeline owns every saved
// setting, scope sample, thumbnail, accurate preview and export.
const keys = ["exposure","contrast","highlights","shadows","whites","blacks","saturation"];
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
uniform int control;
uniform float delta;
out vec4 color;
void main() {
  vec3 c = texture(photo, uv).rgb;
  if (delta == 0.0) { color = vec4(c,1.0); return; }
  float y = dot(c,vec3(0.2126,0.7152,0.0722));
  float d = delta * 0.01;
  if (control == 0) {
    vec3 v = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045,c));
    v *= exp2(delta);
    c = mix(v * 12.92, 1.055 * pow(v,vec3(1.0/2.4)) - 0.055, step(0.0031308,v));
  } else if (control == 1) {
    c = (c - 0.46) * exp2(d) + 0.46;
  } else if (control == 6) {
    c = mix(vec3(y), c, max(0.0, 1.0 + d));
  } else {
    float weight = control == 2 ? smoothstep(0.35,0.92,y)
      : control == 3 ? 1.0 - smoothstep(0.08,0.65,y)
      : control == 4 ? smoothstep(0.62,1.0,y) : 1.0 - smoothstep(0.0,0.38,y);
    c += d * weight * 0.26;
  }
  color = vec4(clamp(c,0.0,1.0),1.0);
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
  const control = gl.getUniformLocation(program,"control");
  const delta = gl.getUniformLocation(program,"delta");
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  let source;
  return (image, key, change) => {
    if (gl.isContextLost()) throw Error("Contexto perdido");
    if (source !== image) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Textura no disponible");
      source = image;
    }
    gl.uniform1i(control,keys.indexOf(key));
    gl.uniform1f(delta,change);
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
  let render, failed = false, frame, epoch = 0;
  let worker, source, pending, running = false, cpuFailed = false;
  try { toggle.checked = localStorage.getItem("filmlab.gpu") !== "off"; } catch {}
  let interactive = false, backend = "Automático";
  function describe() {
    const feedback = toggle.checked && render && !failed ? "WebGL 2" : "CPU";
    status.textContent = "Revelado · " + (toggle.checked ? backend : "CPU") + " · Arrastre · " + feedback;
  }
  describe();
  function stop() {
    interactive = false;
    epoch++;
    pending = null;
    cancelAnimationFrame(frame);
    canvas.hidden = cpu.hidden = true;
  }
  function disableGPU() {
    failed = true;

    describe();
  }
  function disableCPU() {
    worker?.terminate();
    worker = source = pending = null;
    running = false;
    cpuFailed = true;
    describe();
    recover();
  }
  // One frame in flight, one replaceable intent. Upload the photo only once.
  async function pump() {
    if (running || !pending) return;
    running = true;
    const job = pending;
    pending = null;
    try {
      if (!worker) {
        worker = new Worker(new URL("./cpu-preview-worker.js", import.meta.url));
        worker.onerror = disableCPU;
        worker.onmessage = ({data}) => {
          running = false;
          const bitmap = data.bitmap;
          if (data.epoch === epoch) {
            if (cpu.width !== bitmap.width || cpu.height !== bitmap.height) {
              cpu.width = bitmap.width;
              cpu.height = bitmap.height;
            }
            cpu.getContext("2d").drawImage(bitmap,0,0);
            cpu.hidden = false;
            canvas.hidden = true;
          }
          bitmap.close();
          void pump();
        };
      }
      const image = source === job.image ? null : await createImageBitmap(job.image);
      if (job.epoch !== epoch) {
        image?.close();
        running = false;
        return void pump();
      }
      worker.postMessage({...job, image}, image ? [image] : []);
      source = job.image;
    } catch { disableCPU(); }
  }
  canvas.addEventListener("webglcontextlost", () => {
    disableGPU();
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
    get visible() { return interactive; },
    // Use identical sampling while scrubbing and at rest. The underlying img
    // remains the fallback, layout anchor and pointer target for masks.
    present(image, result) {
      stop();
      if (result) backend = result.photoBackend === "gpu" ? "GPU · " + (result.adapter || "nativa") : "CPU";
      if (toggle.checked && !failed) {
        try {
          render ??= createRenderer(canvas);
          render(image,"saturation",0);
          canvas.hidden = false;
          describe();
          return;
        } catch { disableGPU(); }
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
    drag(image,key,change) {
      if (!keys.includes(key) || !Number.isFinite(change)) return false;
      if (toggle.checked && !failed && !render) {
        try { render = createRenderer(canvas); describe(); }
        catch { disableGPU(); }
      }
      if ((!toggle.checked || failed) && cpuFailed) return false;
      interactive = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (toggle.checked && !failed) {
          try {
            render(image,key,change);
            canvas.hidden = false;
            cpu.hidden = true;
            return;
          } catch { disableGPU(); }
        }
        if (cpuFailed) return recover();
        pending = { image, key, change, epoch };
        void pump();
      });
      return true;
    },
  };
}
