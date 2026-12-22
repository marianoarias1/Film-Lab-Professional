const {
  app,
  BrowserWindow,
  nativeImage,
  ipcMain,
  dialog,
  protocol,
  net,
  Menu,
  shell,
  safeStorage,
} = require("electron");
const path = require("node:path");
const os = require("node:os");
const { authorize, importPhotos } = require("./google-photos.cjs");
let googleImport = null;
const fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const crypto = require("node:crypto");
const { makeReport, keepReport } = require("./export-report.cjs");
const { performance } = require("node:perf_hooks");
const { PreviewMetrics } = require("./preview-metrics.cjs");
const previewMetrics = new PreviewMetrics();
const { Engine } = require("./engine.cjs");
const { ProjectStore, ENGINE, atomicWrite } = require("./project-store.cjs");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "filmlab",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
let win,
  engine,
  thumbnails,
  store,
  cache,
  projectPath = null,
  opened = null,
  dirty = false,
  closing = false;
const files = new Map(),
  mediaUrls = new Map();
let activeExport = null, lastReport = null, cancelExport = false;
let opQueue = Promise.resolve();
function sendToWindow(channel, data) {
  if (!win || win.isDestroyed()) return false;
  const contents = win.webContents;
  if (!contents || contents.isDestroyed()) return false;
  contents.send(channel, data);
  return true;
}
function serial(fn) {
  const job = opQueue.catch(() => {}).then(fn);
  opQueue = job;
  return job;
}
const photoExt = [
  "jpg",
  "jpeg",
  "png",
  "tif",
  "tiff",
  "webp",
  "arw",
  "dng",
  "nef",
  "cr2",
  "cr3",
  "raf",
  "rw2",
  "orf",
];
const videoExt = ["mp4", "mov", "m4v", "mkv", "webm", "avi"];
function ensureFile(id) {
  const f = files.get(id);
  if (!f) throw new Error("Archivo desconocido. Volvé a importarlo.");
  return f;
}
function mediaUrl(file) {
  const token = crypto.randomUUID();
  mediaUrls.set(token, file);
  return `filmlab://media/${token}`;
}
async function remember(p) {
  if (p.files.some(f => f.kind !== "photo")) throw new Error("Este proyecto contiene archivos no compatibles con la edición fotográfica. El proyecto original no se modificó.");
  files.clear();
  for (const f of p.files) files.set(f.id, { ...f });
  opened = null;
  dirty = false;
  return p;
}
async function activate(id) {
  const f = ensureFile(id);
  if (f.missing)
    throw new Error(
      "El original no está en su ubicación. Usá Volver a vincular.",
    );
  if (opened !== id) {
    opened = null;
    const meta = await engine.request("open", {
      key: id,
      rememberPhoto: true,
      path: f.path,
      kind: f.kind,
    });
    Object.assign(f, meta);
    opened = id;
  }
  return f;
}
function snapshot(p) {
  return {
    ...p,
    schemaVersion: 1,
    engineVersion: ENGINE,
    files: p.files.map((f) => {
      const known = ensureFile(f.id);
      return {
        id: f.id,
        path: known.path,
        name: known.name,
        kind: known.kind,
        identity: known.identity,
        settings: f.settings,
        versions: f.versions ?? [],
        recipe: f.recipe || null,
        selected: f.selected !== false,
        review: f.review === "picked" || f.review === "rejected" ? f.review : "unreviewed",
      };
    }),
  };
}
async function registerImports(paths) {
    if (paths.some(file => !photoExt.includes(path.extname(file).slice(1).toLowerCase()))) throw new Error("Professional solo admite fotografías.");
    const added = [];
    for (const file of paths) {
      const stat = await fs.stat(file);
      const id = crypto.randomUUID();
      const f = {
        id,
        path: file,
        name: path.basename(file),
        kind: videoExt.includes(path.extname(file).slice(1).toLowerCase())
          ? "video"
          : "photo",
        identity: { size: stat.size, mtimeMs: stat.mtimeMs },
      };
      files.set(id, f);
      added.push(f);
    }
    dirty = true;
    return added;
}
async function confirmReplace() {
  if (!dirty) return true;
  const r = await dialog.showMessageBox(win, {
    type: "question",
    message: "¿Cambiar de proyecto?",
    detail:
      "La sesión actual está recuperable en este equipo. Guardá el proyecto si querés conservarlo por separado.",
    buttons: ["Volver", "Continuar"],
    defaultId: 0,
    cancelId: 0,
  });
  return r.response === 1;
}
if (process.platform === "win32") app.setAppUserModelId("app.filmlab.professional");
app.whenReady().then(async () => {
  cache = path.join(
    app.getPath("temp"),
    "filmlab-professional",
    crypto.randomUUID(),
  );
  await fs.mkdir(cache, { recursive: true });
  store = new ProjectStore(
    path.join(app.getPath("userData"), "recovery.flpro"),
  );
  const binary =
    process.env.FILMLAB_ENGINE ||
    (app.isPackaged
      ? path.join(
          process.resourcesPath,
          "engine",
          "filmlab-professional-engine.exe",
        )
      : path.join(
          __dirname,
          "..",
          "native",
          "target",
          "release",
          "filmlab-professional-engine" +
            (process.platform === "win32" ? ".exe" : ""),
        ));
  engine = new Engine(binary);
  engine.on("failure", (message) =>
    sendToWindow("progress", { error: message }),
  );
  engine.on("progress", data => sendToWindow("progress", {
    ...activeExport, ...data,
    ...(activeExport?.kind === "photo" && {elapsedSeconds:(performance.now()-activeExport.batchStart)/1000}),
  }));
  let hello, error;
  try {
    hello = await engine.start();
    if((hello.engineVersion||hello.engine)!==ENGINE)throw new Error("El motor necesita actualizarse. Ejecutá npm run build:engine y volvé a abrir Professional.");
  } catch (e) {
    error = e.message;
  }
  protocol.handle("filmlab", async (req) => {
    const u = new URL(req.url);
    const file = mediaUrls.get(u.pathname.slice(1));
    if (u.hostname !== "media" || !file)
      return new Response("Not found", { status: 404 });
    if (Buffer.isBuffer(file)) {
      return new Response(file, {headers: {
        "Content-Type":"image/bmp", "Access-Control-Allow-Origin":"null", "Cache-Control":"no-store",
      }});
    }
    const response = await net.fetch(pathToFileURL(file).href, { headers: req.headers });
    const headers = new Headers(response.headers);
    // The sandboxed file:// editor has an opaque origin. Only tokenized media
    // can be read back into the scope canvas; byte-range responses are preserved.
    headers.set("Access-Control-Allow-Origin", "null");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });
  ipcMain.handle("open-recipe-source",async(_,id)=>{
    const catalog=require("../ui/catalog/web-recipes.json");
    const recipe=catalog.recipes.find(r=>r.id===id);
    if(!recipe?.source)throw new Error("No hay una fuente enlazada.");
    const url=new URL(recipe.source);
    if(url.protocol!=="https:")throw new Error("La fuente debe utilizar HTTPS.");
    await shell.openExternal(url.href);return true;
  });
  const detectScene = require("./scene.cjs").detector(path.join(app.getPath("userData"), "models"));
  const selectObject = require("./object-mask.cjs").selector(path.join(app.getPath("userData"), "models"));
  const {portraits,eligible}=require("./portrait.cjs");
  const scene=require("./scene-refinement.cjs").scenePipeline(detectScene,selectObject,undefined,{
    eligible,parse:portraits(path.join(app.getPath("userData"), "models"))
  });
  ipcMain.handle("detect-scene", (_, payload) => scene.analyze(payload,(index,total,stage)=>
    sendToWindow("scene-progress",{index,total,stage})));
  ipcMain.on("cancel-scene",()=>scene.cancel());
  ipcMain.handle("select-object", (_, payload) => scene.selectOne(payload));
  ipcMain.handle("boot", () => ({
    hello,
    error,
    engineVersion: ENGINE,
    projectPath,
  }));
  ipcMain.handle("import", async () => {
    const result = await dialog.showOpenDialog(win, {
      title: "Agregar fotografías",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Fotografías", extensions: photoExt },
      ],
    });
    if (result.canceled) return [];
    return registerImports(result.filePaths);
  });
  const googlePreferences = path.join(app.getPath("userData"), "google-photos-preferences.json");
  async function googleDestination() {
    const contents = await fs.readFile(googlePreferences, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return "{}";
    });
    const { destination } = JSON.parse(contents);
    return typeof destination === "string" && path.isAbsolute(destination)
      ? destination
      : path.join(app.getPath("documents"), "FilmLab Professional", "Google Fotos");
  }
  ipcMain.handle("google-choose-folder", async () => {
    const choice = await dialog.showOpenDialog(win, {
      title: "Carpeta de importación de Google Fotos",
      defaultPath: await googleDestination(),
      properties: ["openDirectory", "createDirectory"],
    });
    if (choice.canceled) return null;
    const destination = choice.filePaths[0];
    await atomicWrite(googlePreferences, { destination });
    return destination;
  });
  const googleConnection = path.join(app.getPath("userData"), "google-photos-connection.json");
  async function disconnectGoogle() {
    await fs.rm(googleConnection, { force: true });
  }
  async function googleRefreshToken() {
    if (!safeStorage.isEncryptionAvailable()) return null;
    try {
      const data = JSON.parse(await fs.readFile(googleConnection, "utf8"));
      return safeStorage.decryptString(Buffer.from(data.refreshToken, "base64"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      if (error.code) throw error;
      return null;
    }
  }
  async function rememberGoogle(refreshToken) {
    const encrypted = safeStorage.encryptString(refreshToken);
    await atomicWrite(googleConnection, { refreshToken: encrypted.toString("base64") });
  }
  ipcMain.handle("google-settings", async () => ({
    destination: await googleDestination(),
    connected: Boolean(await googleRefreshToken()),
  }));
  ipcMain.handle("google-disconnect", async () => {
    if (googleImport) throw new Error("Esperá a que termine la conexión o la importación.");
    await disconnectGoogle();
  });
  ipcMain.handle("google-cancel",()=>{googleImport?.abort();return true;});
  ipcMain.handle("google-import", async (_, connectOnly = false) => {
    if(googleImport)throw new Error("Ya hay una importación de Google Fotos en curso.");
    const controller = new AbortController();
    googleImport = controller;
    try {
      const packagedSecret = app.isPackaged
        ? await fs.readFile(path.join(process.resourcesPath, "google-photos-oauth.txt"), "utf8").catch(error => {
          if (error.code !== "ENOENT") throw error;
          return "";
        })
        : "";
      const secret = packagedSecret.trim() || process.env.FILMLAB_GOOGLE_OAUTH_DESKTOP_SECRET;
      if (!secret?.trim()) throw new Error("Esta compilación no incluye la configuración de Google Fotos. Abrí la versión oficial o iniciá la versión de prueba con FILMLAB_GOOGLE_OAUTH_DESKTOP_SECRET.");
      const onRefreshToken = safeStorage.isEncryptionAvailable() ? rememberGoogle : undefined;
      if (connectOnly === true) {
        if (!onRefreshToken) throw new Error("No pudimos habilitar el almacenamiento protegido en este equipo.");
        await authorize({
          openExternal: url => shell.openExternal(url), signal: controller.signal,
          secret: secret.trim(), onRefreshToken,
        });
        if (!(await googleRefreshToken())) throw new Error("Google no habilitó una conexión persistente.");
        return { connected: true };
      }
      const destination = await googleDestination();
      controller.signal.throwIfAborted();
      await fs.mkdir(destination, { recursive: true });
      const result = await importPhotos({
        openExternal: url => shell.openExternal(url),
        destination,
        signal: controller.signal,
        secret: secret.trim(),
        refreshToken: await googleRefreshToken(),
        onRefreshToken,
        onExpired: disconnectGoogle,
        onStatus: text => sendToWindow("google-status", text),
      });
      return {...result,paths:undefined,files:await registerImports(result.paths)};
    }finally{googleImport=null;}
  });
  ipcMain.handle("preview", (_, m) => {
    const arrived = performance.now();
    return serial(async () => {
      const started = performance.now();
      const f = await activate(m.id);
      const openMs = performance.now()-started;
      const output = path.join(cache,crypto.randomUUID()+".png");
      const draft = !!m.draft;
      const edge = draft ? 640 : f.kind === "photo" ? 1800 : 1500;
      const settings = m.original ? {} : m.settings;
      const result = await engine.request("preview",{
        streamBitmap:f.kind === "photo" && !draft && !m.original,
        key:f.id,settings,time:m.time || 0,edge,draft,gpu:m.gpu === true,output,
      });
      const traceId = previewMetrics.add({fileName:f.name,kind:f.kind,quality:draft?"draft":"refined",original:!!m.original,
        timeSeconds:m.time || 0,edge,settings:structuredClone(settings),queueWaitMs:started-arrived,openMs,
        serviceMs:performance.now()-started,native:result.previewDiagnostics});
      // Keep native bytes in the main process, off the Electron IPC object.
      const {bitmap, ...metadata} = result;
      const token = mediaUrl(bitmap || output);
      const frames = [...mediaUrls].filter(([,p])=>Buffer.isBuffer(p));
      for (const [key] of frames.slice(0,-3)) mediaUrls.delete(key);
      const previews = [...mediaUrls].filter(([,p])=>typeof p === "string" && p.endsWith(".png"));
      for(const [key,file] of previews.slice(0,-12)){
        mediaUrls.delete(key);await fs.rm(file,{force:true}).catch(()=>{});
      }
      return {...metadata,url:token,meta:f,traceId};
    });
  });
  ipcMain.handle("recipe-preview", (_, { id, settings, time, gpu } = {}) => serial(async () => {
    // Background tiles may not reopen an original after the user switched files.
    if (opened !== id || !files.has(id)) return null;
    const output = path.join(cache, crypto.randomUUID() + ".png");
    try {
      await engine.request("preview", { key: id, settings, time, gpu:gpu === true, edge: 240, draft: true, output });
      return "data:image/png;base64," + (await fs.readFile(output)).toString("base64");
    } finally {
      await fs.rm(output, { force: true }).catch(() => {});
    }
  }));
  async function renderLibraryPreview(renderer, id, detail, navigationSettings) {
    const output = path.join(cache, crypto.randomUUID() + ".png");
    try {
      await renderer.request("preview", {
        key: id, settings: navigationSettings ?? {}, time: 0,
        edge: navigationSettings ? 640 : detail === true ? 1800 : 320,
        draft: detail !== true, output,
      });
      return "data:image/png;base64," + (await fs.readFile(output)).toString("base64");
    } finally {
      await fs.rm(output, { force: true }).catch(() => {});
    }
  }
  thumbnails = require("./thumbnails.cjs").createThumbnails({
    nativeImage, platform: process.platform, worker: new Engine(binary, 2), render: renderLibraryPreview,
  });
  ipcMain.handle("navigation-preview", (_, { id, settings } = {}) => {
    const file = ensureFile(id);
    if (file.missing || file.kind !== "photo" || !settings) return null;
    return thumbnails.prefetch(file, settings);
  });
  ipcMain.handle("library-preview", (_, { id, detail } = {}) => {
    const file = ensureFile(id);
    if (file.kind !== "photo" || file.missing) throw new Error("Fotografía no disponible.");
    if (detail !== true) return thumbnails.get(file);
    return serial(async () => {
      await activate(id);
      return renderLibraryPreview(engine, id, true);
    });
  });

  ipcMain.handle("detail-release", (_, { id } = {}) => serial(() => engine.request("detail-release", { key: id })));
  ipcMain.handle("detail-preview", (_, m) => serial(async () => {
    const file = await activate(m.id);
    const output = path.join(cache, crypto.randomUUID() + ".png");
    const beforeOutput = path.join(cache, crypto.randomUUID() + ".png");
    try {
      const result = await engine.request("detail-preview", {
        gpu:m.gpu === true,
        key: file.id, path: file.path, settings: m.settings, time: m.time || 0,
        x: m.x, y: m.y, width: m.width, height: m.height, output, beforeOutput,
      });
      const [after, before] = await Promise.all([fs.readFile(output), fs.readFile(beforeOutput)]);
      return { ...result, url: "data:image/png;base64," + after.toString("base64"),
        beforeUrl: "data:image/png;base64," + before.toString("base64") };
    } finally {
      await Promise.all([output, beforeOutput].map(file => fs.rm(file, { force: true }).catch(() => {})));
    }
  }));
  ipcMain.handle("preview-metrics", (_, message) => previewMetrics.acknowledge(message));
  ipcMain.handle("save-preview-diagnostics", async () => {
    if(!previewMetrics.samples.length) throw new Error("Cargá una foto y probá algunos ajustes primero.");
    const result = await dialog.showSaveDialog(win,{title:"Guardar diagnóstico de respuesta",defaultPath:"FilmLab-preview-diagnostico.json",filters:[{name:"JSON",extensions:["json"]}]});
    if(result.canceled)return false;
    await keepReport(result.filePath,previewMetrics.report());return true;
  });
  ipcMain.handle("export", async (_, m) => {
    const encoding = m.encoding || "auto";
    if (!["auto", "cpu"].includes(encoding)) throw new Error("Modo de codificación desconocido.");
    const chosen = [...new Set(m.ids)].map(ensureFile);
    if (!chosen.length) throw new Error("Seleccioná al menos un archivo.");
    const r = m.proxy
      ? { filePaths: [cache] }
      : await dialog.showOpenDialog(win, {
          title: "Elegí la carpeta de exportación",
          properties: ["openDirectory", "createDirectory"],
        });
    if (r.canceled) return null;
    cancelExport = false;
    return serial(async () => {
      const results = [];
      const batchStart = performance.now();
      const canOverlap = !m.proxy && chosen.length > 1 && os.availableParallelism() >= 6 &&
        os.totalmem() >= 12 * 1024**3;
      const eligible = file => file?.kind === "photo" && !file.missing &&
        /\.jpe?g$/i.test(file.path) && !(file.width * file.height > 32000000);
      let usedPipeline = false;
      try {
      for (const [fileIndex, f] of chosen.entries()) {
        if(cancelExport) throw new Error("Exportación cancelada. Los archivos ya guardados se conservan.");
        if (m.proxy && f.kind !== "video")
          throw new Error("La reproducción es para videos.");
        const settings = m.settings[f.id];
        if (!settings) throw new Error("Faltan los ajustes del archivo.");
        const started = performance.now();
        if (f.missing) throw new Error("Volvé a vincular el original de " + f.name);
        if (f.kind !== "photo") await activate(f.id);
        if(cancelExport) throw new Error("Exportación cancelada.");
        const openMs = performance.now() - started;
        activeExport = { fileName:f.name, fileIndex, fileTotal:chosen.length, kind:f.kind,
          batchStart, completedSeconds:(started-batchStart)/1000, gpuRequested:m.gpu === true };
        sendToWindow("progress", {...activeExport, fraction:0, phase:"preparing", encoder:encoding === "cpu" ? "CPU" : "checking", elapsedSeconds:activeExport.completedSeconds});
        const ext =
          f.kind === "video" ? "mp4" : m.format === "jpg" ? "jpg" : "png";
        const name = m.proxy
          ? crypto.randomUUID()
          : path.parse(f.name).name + "-filmlab";
        let dest = path.join(r.filePaths[0], name + "." + ext);
        if (!m.proxy) {
          for (
            let n = 2;
            await fs.access(dest).then(
              () => true,
              () => false,
            );
            n++
          )
            dest = path.join(r.filePaths[0], name + "-" + n + "." + ext);
        }
        const temp = path.join(
          path.dirname(dest),
          "." + crypto.randomUUID() + "." + ext,
        );
        let nativeResult, reportWarning = null;
        async function recordExport(status, error = null, result = nativeResult) {
          if (m.proxy) return;
          lastReport = makeReport({name:f.name,kind:f.kind,result,status,error,openMs,wallMs:performance.now()-started,redact:[f.path,temp,dest,app.getPath("home")]});
          try {
            await keepReport(path.join(app.getPath("userData"), "last-export-diagnostics.json"), lastReport);
            if (m.saveReport && status === "completed") await fs.writeFile(dest + ".diagnostico.json", JSON.stringify(lastReport,null,2), {flag:"wx"});
          } catch (e) { reportWarning = "El archivo se exportó, pero no se pudo guardar el informe: " + e.message; }
        }
        try {
          const pipeline = canOverlap && eligible(f) && os.freemem() >= 4 * 1024**3;
          usedPipeline ||= pipeline;
          const next = chosen[fileIndex+1], following = chosen[fileIndex+2];
          const nextPhoto = pipeline && eligible(next) ? {path:next.path,settings:m.settings[next.id]} : null;
          nativeResult = await engine.request("export", {
            pipeline, nextPhoto,
            followingPath:nextPhoto && eligible(following) ? following.path : null,
            directPhoto:f.kind === "photo",
            gpu:m.gpu === true,
            key: f.id,
            path: f.path,
            settings,
            output: temp,
            proxy: !!m.proxy,
            encoding,
            delivery: m.proxy ? {} : (m.delivery || {}),
          });
          if(cancelExport) throw new Error("Exportación cancelada.");
          await fs.rename(temp, dest);
          if (nativeResult.diagnostics && f.kind === "photo") {
            nativeResult.diagnostics.batch = {index:fileIndex+1,total:chosen.length,
              elapsedMs:performance.now()-batchStart,pipeline};
          }
          await recordExport("completed");
          sendToWindow("progress", {...activeExport, fraction:1, committed:true, elapsedSeconds:(performance.now()-batchStart)/1000,
            photoBackend:nativeResult.diagnostics?.photoBackend, adapter:nativeResult.diagnostics?.adapter,
            encoder:nativeResult.diagnostics?.actualEncoder});
        } catch (e) {
          await recordExport(e.diagnostics?.status || "failed", e.message, {diagnostics:e.diagnostics});
          await fs.rm(temp, { force: true });
          throw e;
        } finally { activeExport = null; }
        results.push({
          id: f.id,
          path: dest,
          url: m.proxy ? mediaUrl(dest) : null,
          diagnostics:f.kind === "photo" ? undefined : nativeResult?.diagnostics,
          reportWarning,
        });
      }
      return results;
      } finally {
        if (usedPipeline) await engine.request("batch-end").catch(()=>{});
      }
    });
  });
  ipcMain.handle("save-diagnostics", async () => {
    let report = lastReport;
    if (!report) {
      try { report = JSON.parse(await fs.readFile(path.join(app.getPath("userData"), "last-export-diagnostics.json"), "utf8")); }
      catch { throw new Error("Primero exportá un archivo para generar el diagnóstico."); }
    }
    const result = await dialog.showSaveDialog(win, {title:"Guardar diagnóstico",defaultPath:"FilmLab-diagnostico.json",filters:[{name:"JSON",extensions:["json"]}]});
    if(result.canceled) return false;
    await keepReport(result.filePath, report);
    return true;
  });
  ipcMain.on("cancel", () => { cancelExport=true; engine.cancel(); });
  ipcMain.handle("remove-file", (_, selection) => serial(async () => {
    const ids = new Set(Array.isArray(selection) ? selection : [selection]);
    for (const id of ids) ensureFile(id);
    // Release cached inputs first. Only commit the project change after all releases.
    for (const id of ids) {
      if (opened === id) opened = null;
      await engine.request("release", {key:id});
    }
    for (const id of ids) files.delete(id);
    dirty = true;
    return true;
  }));
  ipcMain.handle("autosave", async (_, p) => {
    const copy = snapshot(p);
    dirty = true;
    await store.save(store.recovery, copy);
    return { savedAt: new Date().toISOString() };
  });
  ipcMain.handle("save", async (_, p) => {
    let dest = projectPath;
    if (!dest) {
      const r = await dialog.showSaveDialog(win, {
        title: "Guardar proyecto local",
        defaultPath: "Sin título.flpro",
        filters: [{ name: "Film Lab Professional", extensions: ["flpro"] }],
      });
      if (r.canceled) return null;
      dest = r.filePath;
    }
    await store.save(dest, snapshot(p));
    projectPath = dest;
    dirty = false;
    return { path: dest };
  });
  ipcMain.handle("open-project", async () => {
    if (!(await confirmReplace())) return null;
    const r = await dialog.showOpenDialog(win, {
      filters: [{ name: "Film Lab Professional", extensions: ["flpro"] }],
      properties: ["openFile"],
    });
    if (r.canceled) return null;
    const p = await store.read(r.filePaths[0]);
    const restored = await remember(p);
    projectPath = r.filePaths[0];
    return restored;
  });
  ipcMain.handle("recover", async () => {
    try {
      return await remember(await store.read(store.recovery));
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  });
  ipcMain.handle("new-project", async () => {
    if (!(await confirmReplace())) return false;
    await serial(async () => {
      if (opened) await engine.request("release", { key: opened });
      files.clear();
      opened = null;
    });
    projectPath = null;
    dirty = false;
    await fs.rm(store.recovery, { force: true });
    return true;
  });
  ipcMain.handle("relink", async (_, id) => {
    const f = ensureFile(id);
    const r = await dialog.showOpenDialog(win, {
      title: `Ubicar ${f.name}`,
      properties: ["openFile"],
    });
    if (r.canceled) return null;
    const p = r.filePaths[0];
    const ext = path.extname(p).slice(1).toLowerCase();
    if (!(f.kind === "video" ? videoExt : photoExt).includes(ext))
      throw new Error("Elegí un archivo del mismo tipo.");
    const stat = await fs.stat(p);
    const confirm = await dialog.showMessageBox(win, {
      type: "question",
      message: "¿Vincular este original?",
      detail: `${p}\nLos ajustes se aplicarán a este archivo.`,
      buttons: ["Cancelar", "Vincular"],
      cancelId: 0,
    });
    if (confirm.response !== 1) return null;
    Object.assign(f, {
      path: p,
      name: path.basename(p),
      missing: false,
      identity: { size: stat.size, mtimeMs: stat.mtimeMs },
    });
    opened = null;
    dirty = true;
    return f;
  });
  win = new BrowserWindow({
    ...(process.platform === "win32" ? { icon: path.join(__dirname, "filmlab.ico") } : {}),
    width: 1500,
    height: 980,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: "#151615",
    title: "Film Lab Professional",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => {
    if (
      url !== pathToFileURL(path.join(__dirname, "..", "ui", "index.html")).href
    )
      e.preventDefault();
  });
  win.on("close", (e) => {
    if (closing) return;
    if (sendToWindow("progress", { closing: true })) e.preventDefault();
  });
  win.on("closed", () => { win = null; });
  ipcMain.handle("close-ready", async () => {
    await store.queue.catch(() => {});
    if (closing || !win || win.isDestroyed()) return;
    closing = true;
    win.close();
  }); // Renderer flushes recovery before acknowledging close.
  await win.loadFile(path.join(__dirname, "..", "ui", "index.html"));
});
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {googleImport?.abort();thumbnails?.stop();engine?.stop();});
app.on("will-quit", () => {
  fs.rm(cache, { recursive: true, force: true }).catch(() => {});
});
