import {mountSurface} from "./surface.js";
import { mountGpuPreview } from "./gpu-preview.js";
import {Navigation} from "./navigation.js";
import {FilmstripPreviews} from "./filmstrip-previews.js";
import {addCurvePoint, moveCurvePoint} from "./curve-tools.js";
import { drawGlowControls } from "./glow-controls.js";
import { mountDetailInspector } from "./detail-inspector.js";
import { mountEditVersions } from "./edit-versions.js";
import { mountLibrary } from "./library.js";
import { mountRecipePreviews } from "./recipe-previews.js";
import { mountScopes } from "./scopes.js";
import {mountEffects} from "./lab-effects.js";
import {mountDelivery} from "./delivery.js";
import {fittedPreview, colorTrack, panPreview} from "./display-controls.js";
import {clamp, createShape, linearGeometry, transformShape, shapeAlpha, brushAlpha, maskCoverage, maskPreview} from "./mask-geometry.js";
import webCatalog from "./catalog/web-recipes.js";
import {PreviewQueue} from "./preview-queue.js";
import {progressView, exportSummary} from "./export-progress.js";
let cancelPending = false;
import {
  defaults,
  restoreSettings,
  installCatalog,
  settingValue,
  setSettingValue,
  recipes,
  newFile,
  commitEdit,
  undo,
  redo,
  projectSnapshot,
  exportBatch,
  adjustmentGroups,
  copyAdjustments,
  applyAdjustments,
  historyBlocker,
  forgetFileHistory,
} from "./model.js";
installCatalog(webCatalog);
let mixerBand=0;
let activeMaskId=null, brushSize=.05, brushFeather=60, brushErase=false, maskDrag=null;
const $ = (id) => document.getElementById(id),
  api = window.filmLab;
mountScopes($);
let displayedDraft = null;
const gpu = mountGpuPreview($, () => { previewQueue.invalidate(); schedulePreview(); });
const state = { name: "Sin título", files: [], activeId: null };
const thumbnails = new WeakMap();
const thumbnailCanvas = document.createElement("canvas");
thumbnailCanvas.width = 112;
thumbnailCanvas.height = 72;
function thumbnailNode(file) {
  const src = thumbnails.get(file);
  return src ? makeEl("img", { className: "file-thumb", src, alt: "", draggable: false })
    : makeEl("span", { className: "file-icon" }, file.kind === "video" ? "▷" : "▧");
}
function updateThumbnail(file, image) {
  const ctx = thumbnailCanvas.getContext("2d");
  const { width, height } = thumbnailCanvas;
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
  try {
    ctx.fillStyle = "#0c0d0c";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
    const src = thumbnailCanvas.toDataURL("image/jpeg", .72);
    thumbnails.set(file, src);
    const card = $("filmstrip").children[state.files.indexOf(file)];
    const icon = card?.querySelector(".file-icon, .file-thumb");
    if (icon?.tagName === "IMG") icon.src = src;
    else if (icon) icon.replaceWith(thumbnailNode(file));
  } catch {
    // A thumbnail is optional. It must not interrupt the editor preview.
  }
}
const filmstripPreviews = new FilmstripPreviews({
  request: file => api.libraryPreview({id:file.id}),
  has: file => file === current() || thumbnails.has(file),
  present: async (file,source) => { const image=new Image(); image.src=source; await image.decode(); updateThumbnail(file,image); },
  canRun: () => !!api && !libraryOpen() && panelState.files && !busy && !previewQueue.running && !previewQueue.pending,
});
let busy = false,
  group = "light",
  tab = "edit",
  previewRevision = 0,
  saveTimer,
  savePromise = Promise.resolve(),
  renderTimer,
  before = false,
  originalUrl = null,
  previewUrl = null,
  gesture = null,
  curveDrag = null,
  closing = false,
  saveError = null,
  toastTimer;
const definitions = {
  light: [
    ["exposure", "Exposición", -5, 5, 0.05, " EV"],
    ["contrast", "Contraste"],
    ["highlights", "Altas luces"],
    ["shadows", "Sombras"],
    ["whites", "Blancos"],
    ["blacks", "Negros"],
  ],
  color: [
    ["temperature", "Temperatura"],
    ["tint", "Matiz"],
    ["vibrance", "Intensidad"],
    ["saturation", "Saturación"],
  ],
  detail: [
    ["texture", "Textura"],
    ["clarity", "Claridad"],
    ["dehaze", "Borrar neblina"],
    ["grain", "Grano", 0, 100],
    ["grainSize", "Tamaño del grano", 0, 100],

    ["vignette", "Viñeta", 0, 100],
  ],
  precision: [
    ["sharpness", "Cantidad de nitidez", 0, 100],
    ["sharpenRadius", "Radio", 0, 3, 0.1, " px"],
    ["sharpenMasking", "Máscara de nitidez", 0, 100],
    ["denoise", "Ruido de luminancia", 0, 100],
    ["denoiseDetail", "Conservar detalle", 0, 100],
    ["denoiseColor", "Ruido de color", 0, 100],
  ],
  lab: [
    ["lightLeak", "Fuga de luz", 0, 100],
    ["leakSize", "Difusión", 0.05, 1, 0.01],
    ["leakTemperature", "Temperatura de la fuga"],
    ["grain", "Grano", 0, 100],
    ["shadowHue", "Color de sombras", 0, 360, 1, "°"],
    ["shadowAmount", "Intensidad en sombras", 0, 100],
    ["highlightHue", "Color de luces", 0, 360, 1, "°"],
    ["highlightAmount", "Intensidad en luces", 0, 100],
  ],
};
const current = () => state.files.find((f) => f.id === state.activeId);
let copiedAdjustments = null;
let syncSelecting = false;
const syncSelection = new Set();
let adjustmentAction = "copy";
let adjustmentSource = null;
const syncEligible = file => file.id !== state.activeId && !file.missing;
const syncTargets = () => state.files.filter(file => syncEligible(file) && syncSelection.has(file.id));
function resetSyncSelection() {
  syncSelecting = false;
  syncSelection.clear();
}
function drawAdjustmentActions() {
  const file = current(), enabled = !!file && !busy;
  const count = syncTargets().length;
  $("copyAdjustments").hidden = syncSelecting;
  $("pasteAdjustments").hidden = syncSelecting;
  $("copyAdjustments").disabled = !enabled;
  $("pasteAdjustments").disabled = !enabled || !copiedAdjustments;
  $("pasteAdjustments").title = copiedAdjustments ? "Ajustes de " + copiedAdjustments.name : "Primero copiá los ajustes de un archivo";
  $("startSync").disabled = !enabled || (syncSelecting ? !count : !state.files.some(syncEligible));
  $("startSync").textContent = syncSelecting ? `Sincronizar ${count}…` : "Sincronizar…";
  $("cancelSync").hidden = !syncSelecting;
  $("cancelSync").disabled = busy;
  $("fileSelectionLabel").textContent = syncSelecting ? "Selección para sincronizar" : "Selección para exportar";
  $("syncSelectionStatus").textContent = syncSelecting ? `Origen: ${file?.name ?? ""}` : "";
}
function setSyncTarget(file, checked) {
  if (!syncEligible(file)) return;
  if (checked) syncSelection.add(file.id);
  else syncSelection.delete(file.id);
  drawAdjustmentActions();
}
function showAdjustmentDialog(action) {
  const file = current();
  if (!file || busy || (action === "sync" && !syncTargets().length)) return;
  adjustmentAction = action;
  adjustmentSource = file;
  const copying = action === "copy";
  $("adjustmentTitle").textContent = copying ? "Copiar ajustes" : "Sincronizar ajustes";
  const count = syncTargets().length;
  $("adjustmentSource").textContent = copying ? `Origen: ${file.name}` :
    `De ${file.name} a ${count} ${count === 1 ? "archivo" : "archivos"}.`;
  $("confirmAdjustment").textContent = copying ? "Copiar" : "Sincronizar";
  $("confirmAdjustment").disabled = false;
  const groupBox = $("adjustmentGroups");
  groupBox.replaceChildren(makeEl("legend", {}, "Ajustes a incluir"));
  for (const group of adjustmentGroups) {
    const label = makeEl("label", { className: "adjustment-group" });
    const check = makeEl("input", { type: "checkbox", value: group.id, checked: true });
    check.onchange = () => {
      item.setAttribute("aria-pressed", String(check.checked));
      $("confirmAdjustment").disabled = !groupBox.querySelector("input:checked");
    };
    label.append(check, document.createTextNode(group.label));
    groupBox.append(label);
  }
  $("adjustmentDialog").showModal();
}
function refreshSyncedFiles() {
  drawFiles();
  drawControls();
  edited();
}
$("copyAdjustments").onclick = () => showAdjustmentDialog("copy");
$("pasteAdjustments").onclick = () => {
  const file = current();
  if (busy || !file || !copiedAdjustments || syncSelecting) return;
  endMask(true);
  const count = applyAdjustments([file], copiedAdjustments.patch);
  if (count) refreshSyncedFiles();
  toast(count ? "Ajustes pegados" : "El archivo ya tenía esos ajustes");
};
$("startSync").onclick = () => {
  if (busy || !current()) return;
  if (syncSelecting) { showAdjustmentDialog("sync"); return; }
  syncSelecting = true;
  drawFiles();
};
$("cancelSync").onclick = () => {
  resetSyncSelection();
  drawFiles();
};
$("cancelAdjustment").onclick = () => $("adjustmentDialog").close();
$("confirmAdjustment").onclick = () => {
  if (busy || current() !== adjustmentSource) return;
  const groups = [...$("adjustmentGroups").querySelectorAll("input:checked")].map(input => input.value);
  if (!groups.length) return;
  $("adjustmentDialog").close();
  endMask(true);
  const patch = copyAdjustments(adjustmentSource.settings, groups);
  if (adjustmentAction === "copy") {
    copiedAdjustments = { name: adjustmentSource.name, patch };
    drawAdjustmentActions();
    toast("Ajustes copiados");
  } else {
    const count = applyAdjustments(syncTargets(), patch, adjustmentSource);
    resetSyncSelection();
    if (count) refreshSyncedFiles();
    else drawFiles();
    toast(count ? `Ajustes sincronizados en ${count} ${count === 1 ? "archivo" : "archivos"}` : "Los archivos ya tenían esos ajustes");
  }
};
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}
function message(title, text) {
  $("messageTitle").textContent = title;
  $("messageText").textContent = text;
  if (!$("messageDialog").open) $("messageDialog").showModal();
}
$("messageClose").onclick = () => $("messageDialog").close();
function makeEl(tag, attrs = {}, text) {
  const el = document.createElement(tag);
  Object.assign(el, attrs);
  if (text !== undefined) el.textContent = text;
  return el;
}
function stopPlayback() {
  const v = $("playback");
  v.pause();
  v.hidden = true;
  v.removeAttribute("src");
  v.load();
  recipePreviews.wake();
  if (previewUrl) {
    $("preview").hidden = false;
  }
}
function edited({ render = true, finalOnly = false } = {}) {
  stopPlayback();
  originalUrl = null;
  saveSoon();
  updateButtons();
  drawRecipes();
  if (render) schedulePreview(false, finalOnly);
}
function updateButtons() {
  library.refresh();
  const f = current(),
    enabled = !!f && !busy;
  for (const id of ["reset", "before", "resetCurve"]) $(id).disabled = !enabled;
  $("undo").disabled = !enabled || !f.history.length;
  $("redo").disabled = !enabled || !f.future.length;
  drawExportActions();
  $("removeSelected").disabled = busy || !state.files.some(file => file.selected);
  $("removeAll").disabled = busy || !state.files.length;
  $("removeSelected").hidden = $("removeAll").hidden = syncSelecting;
  $("fileCount").textContent = state.files.length;
  $("workspaceFileCount").textContent = state.files.length;
  $("controlsEmpty").hidden = !!f;
  $("importButton").disabled = $("settingsButton").disabled = busy;
  for (const id of ["zoomFit", "zoomOut", "zoomReset", "zoomIn"]) $(id).disabled = !enabled;
  $("emptyImport").disabled = busy;
  $("projectButton").disabled = busy;
  drawAdjustmentActions();
  $("filmstrip").querySelectorAll(".file > input").forEach((check, index) => {
    check.disabled = busy || (syncSelecting && !syncEligible(state.files[index]));
  });
  document
    .querySelectorAll(
      ".controls input,.controls button:not([data-tab]):not([data-group]):not([data-tool]):not(#toggleInspector)",
    )
    .forEach((el) => {
      el.disabled = !enabled;
    });
  editVersions.draw();
  detailInspector.draw();
  for (const id of ["undo", "redo"])
    $(id).disabled =
      !enabled || !(id === "undo" ? f?.history.length : f?.future.length);
}
function filmstripCaption(file) {
  if (file.missing) return "Original no encontrado";
  const adjustment = file.recipe
    ? recipes.find(recipe => recipe.id === file.recipe)?.name || "Editada"
    : "Ajustes propios";
  const megapixels = Math.round(file.width * file.height / 1e6);
  return megapixels > 0 ? `${adjustment} · ${megapixels} MP` : adjustment;
}
const visibleStrip = new Map();
const stripObserver = new IntersectionObserver(changes => {
  for (const { target, isIntersecting } of changes) {
    if (target.parentElement !== $("filmstrip")) continue;
    if (isIntersecting) visibleStrip.set(target, target.stripFile);
    else visibleStrip.delete(target);
  }
  filmstripPreviews.setFiles([...visibleStrip.values()]);
}, { root: $("filmstrip"), rootMargin: "0px 160px" });
function drawFiles() {
  stripObserver.disconnect();
  stripObserver.takeRecords();
  visibleStrip.clear();
  filmstripPreviews.setFiles([]);
  const list = $("filmstrip");
  const scrollLeft = list.scrollLeft;
  list.replaceChildren();
  for (const f of state.files) {
    const item = makeEl("div", {
      className: "file" + (f.id === state.activeId ? " active" : "") +
        (syncSelecting && syncSelection.has(f.id) ? " sync-target" : ""),
      tabIndex: 0,
      role: "button",
      title: f.path,
    });
    const name = f.name.replace(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-(?=.+\.[^.]+$)/i, "");
    item.dataset.fileId = f.id;
    item.title = name;
    item.setAttribute("aria-label", `${syncSelecting ? "Sincronizar" : "Seleccionar para exportar"} ${name}`);
    item.setAttribute("aria-pressed", String(syncSelecting ? syncSelection.has(f.id) : !!f.selected));
    const check = makeEl("input", {
      type: "checkbox",
      tabIndex: -1,
      checked: syncSelecting ? syncSelection.has(f.id) : !!f.selected,
      disabled: busy || (syncSelecting && !syncEligible(f)),
      title: syncSelecting ? "Seleccionar para sincronizar" : "Seleccionar para exportar",
    });
    check.setAttribute("aria-hidden", "true");
    check.onclick = e => e.stopPropagation();
    check.onkeydown = e => e.stopPropagation();
    check.onchange = () => {
      if (syncSelecting) {
        setSyncTarget(f, check.checked);
        item.classList.toggle("sync-target", check.checked);
      } else {
        f.selected = check.checked;
        updateButtons();
        saveSoon();
      }
    };
    item.append(
      check,
      makeEl(
        "span",
        { className: "type" },
        f.kind === "video" ? "VIDEO" : f.name.split(".").pop().toUpperCase(),
      ),
      thumbnailNode(f),
      makeEl("strong", {}, name),
      makeEl(
        "small",
        {},
        filmstripCaption(f),
      ),
    );
    const remove=makeEl('button',{className:'remove-file',disabled:busy,title:'Quitar del proyecto'},'×');
    remove.setAttribute('aria-label','Quitar '+f.name+' del proyecto');
    remove.onclick=e=>{e.stopPropagation();askRemoval([f]);};
    remove.onkeydown=e=>e.stopPropagation();item.append(remove);
    item.onclick = () => {
      if (check.disabled) return;
      check.click();
      if (!syncSelecting) activate(f.id);
    };
    item.onkeydown = (e) => {
      if (e.target === item && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        item.onclick();
      }
    };
    list.append(item);
    item.stripFile = f;
    if (f.kind === "photo" && !thumbnails.has(f)) {
      stripObserver.observe(item);
    }
  }
  list.scrollLeft = scrollLeft;
  updateButtons();
}
function drawRecipes() {
  const list = $("recipeList");
  list.replaceChildren();
  const items = [];
  syncRecipeContext();
  const term = $("search").value.toLowerCase();
  for (const r of recipes.filter((r) =>
    (!r.hiddenFromCatalog || r.id===current()?.recipe) &&
    (r.name + " " + (r.creator||"") + " " + r.description).toLowerCase().includes(term) &&
    ($("recipeScene").value==="all" || r.recommendation?.scenes.includes($("recipeScene").value)) &&
    ($("recipeLook").value==="all" || r.recommendation?.looks.includes($("recipeLook").value)),
  )) {
    const button = makeEl("button", {
      className: "recipe" + (current()?.recipe === r.id ? " active" : ""),
      disabled: !current() || busy,
    });
    button.dataset.recipe=r.id;
    button.title=[r.name,r.creator,r.description].filter(Boolean).join(" · ");
    button.setAttribute("aria-pressed", String(current()?.recipe === r.id));
    const tile = makeEl("span", { className: "recipe-preview" });
    tile.setAttribute("aria-hidden", "true");
    items.push([tile, r]);
    const text = makeEl("span");
    text.append(makeEl("strong", {}, r.name), makeEl("p", {}, r.description));
    if(r.creator) text.append(makeEl("small",{className:"recipe-credit"},r.creator));
    if(r.adaptation) text.append(makeEl("small",{className:"recipe-credit"},"Adaptación Professional"));
    button.append(tile, text);
    button.onclick = () => {
      const f = current();
      const old = structuredClone(f.settings);
      f.settings = { ...defaults(f), ...structuredClone(r.settings), surface: f.settings.surface, masks: structuredClone(f.settings.masks || []), labEffects: structuredClone(f.settings.labEffects || defaults().labEffects) };
      f.recipe = r.id;
      commitEdit(f, old);
      drawControls();
      edited();
    };
    const row=makeEl("div",{className:"recipe-row"});row.append(button);
    if(r.source){const source=makeEl("button",{className:"plain recipe-source"},"Ver receta del filtro");source.onclick=async()=>{try{await api.openRecipeSource(r.id);}catch(error){message("Fuente",error.message);}};row.append(source);}
    list.append(row);
  }
  if(!list.children.length)list.append(makeEl("p",{className:"help"},"No hay recetas para esa búsqueda."));
  recipePreviews.setItems(items);
}
function format(v, step = 1, suffix = "") {
  return Number(v).toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0) + suffix;
}
function slider(def, scope = "") {
  const [key, label, min = -100, max = 100, step = 1, suffix = ""] = def;
  const el = makeEl("div", { className: "control" });
  const row = makeEl("div", { className: "slider-heading" });
  const controlId = "control-" + (scope === "lab" ? "lab-" : "") + key;
  const labelNode = makeEl("label", { htmlFor: controlId }, label);
  const output = makeEl("input", {
    type: "number", min, max, step,
    value: settingValue(current()?.settings,key),
    disabled: !current() || busy,
  });
  output.setAttribute("aria-label", `Valor de ${label}`);
  const reset = makeEl("button", { type: "button", className: "slider-reset", title: `Restablecer ${label}` }, "↶");
  reset.setAttribute("aria-label", `Restablecer ${label}`);
  const input = makeEl("input", {
    id: controlId,
    type: "range",
    min,
    max,
    step,
    value: settingValue(current()?.settings,key),
    disabled: !current() || busy,
  });
  row.append(labelNode, output);
  if (suffix.trim()) row.append(makeEl("span", { className: "slider-unit" }, suffix.trim()));
  row.append(reset);
  const track=colorTrack(key);if(track){input.style.background=track;input.classList.add("color-track");}
  el.append(row, input);
  const start = () => {
    if (!gesture && current()) {
      gesture = {
        id: current().id,
        before: structuredClone(current().settings),
      };
    }
  };
  input.onpointerdown = start;
  input.onkeydown = (e) => {
    if (
      e.key.startsWith("Arrow") ||
      ["Home", "End", "PageUp", "PageDown"].includes(e.key)
    )
      start();
  };
  input.oninput = () => {
    start();
    const f = current();
    if (!f || busy) return;
    if (gesture) gesture.input = true;
    setSettingValue(f.settings,key,Number(input.value));
    f.recipe = null;
    output.value = input.value;
    schedulePreview(true);
  };
  const finish = () => {
    const f = current();
    if (gesture && gesture.id === f?.id) {
      const gestureInput = gesture.input;
      const changed = commitEdit(f, gesture.before);
      gesture = null;
      if (!changed && !gestureInput) return;
      edited({ finalOnly: f.kind === "photo" });
    }
  };
  input.onchange = finish;
  input.onpointerup = finish;
  input.onpointercancel = finish;
  input.onblur = finish;
  reset.onclick = input.ondblclick = () => {
    const f = current();
    if (!f) return;
    const old = structuredClone(f.settings);
    setSettingValue(f.settings,key,settingValue(defaults(f),key));
    commitEdit(f, old);
    drawControls();
    edited();
  };
  output.onchange = () => {
    if (output.value === "" || !Number.isFinite(output.valueAsNumber)) {
      output.value = input.value;
      return;
    }
    input.value = output.value;
    input.oninput();
    finish();
  };
  output.onkeydown = event => { if (event.key === "Enter") output.blur(); };
  return el;
}
function drawControls() {
  drawGlowControls({current, busy, slider, commitEdit, edited, drawControls});
  const f = current();
  $("editPanel").hidden = tab !== "edit";
  $("editorTools").hidden = tab === "effects";
  document.querySelectorAll("[data-tool]").forEach(button => {
    const active = tab === "edit" && button.dataset.tool === group;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $("labPanel").hidden = tab === "edit";
  $("maskPanel").hidden = tab !== "masks";
  $("effectsPanel").hidden = tab !== "effects";
  $("panelTitle").textContent = { edit: "Revelar.", effects: "Laboratorio.", masks: "Máscaras." }[tab];
  $("detailIntro").hidden = group !== "precision";
  $("sliders").replaceChildren(
    ...(definitions[group] || []).map((def) => slider(def)),
  );
  $("labSliders").replaceChildren(
    ...definitions.lab.map((def) => slider(def, "lab")),
  );
  if(group==="color"){
    const box=makeEl("label",{className:"mixer-label"},"Mezclador de color");
    const select=makeEl("select",{disabled:!current()||busy});
    ["Rojo","Naranja","Amarillo","Verde","Aqua","Azul","Púrpura","Magenta"].forEach((name,i)=>select.append(makeEl("option",{value:i,selected:i===mixerBand},name)));
    select.onchange=()=>{mixerBand=Number(select.value);drawControls();};box.append(select);$("sliders").append(box);
    ["Tono","Saturación","Luminosidad"].forEach((name,i)=>$("sliders").append(slider([`hsl.${mixerBand}.${i}`,name,-100,100])));
  }
  document.querySelectorAll("[data-group]").forEach(button => {
    const active = button.dataset.group === group;
    button.classList.toggle("active", active);
    button.setAttribute("aria-expanded", String(active));
    if (active && button.nextElementSibling !== $("groupContent")) button.after($("groupContent"));
  });
  $("sliders").hidden = group === "curve";
  $("curvePanel").hidden = group !== "curve";
  drawCurve();
  drawMasks();
  effects.draw();
  surface.draw();
  updateButtons();
}
function curveValues() {
  return current()?.settings.curve.length >= 2 && current()?.settings.curve.length <=32
    ? current().settings.curve
    : [
        [0, 0],
        [0.25, 0.25],
        [0.5, 0.5],
        [0.75, 0.75],
        [1, 1],
      ];
}
function drawCurve() {
  const pts = curveValues();
  $("curvePath").setAttribute(
    "d",
    pts
      .map((p, i) => `${i ? "L" : "M"}${p[0] * 300},${(1 - p[1]) * 240}`)
      .join(" "),
  );
  const points = $("curvePoints");
  points.replaceChildren();
  pts.forEach((p, i) => {
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("cx", p[0] * 300);
    c.setAttribute("cy", (1 - p[1]) * 240);
    c.setAttribute("r", 6);
    c.classList.toggle("selected", i === selectedCurvePoint);
    c.dataset.index = i;
    points.append(c);
  });
  const fields = $("curveInputs");
  fields.classList.toggle("many-points",pts.length>5);
  fields.replaceChildren();
  pts.forEach((p, i) => {
    const label = makeEl(
      "label",
      {},
      pts.length===5 ? ["Negros", "Sombras", "Medios", "Luces", "Blancos"][i] : `Entrada ${Math.round(p[0]*100)}`,
    );
    const input = makeEl("input", {
      type: "number",
      min: 0,
      max: 100,
      step: 1,
      value: Math.round(p[1] * 100),
      disabled: !current() || busy,
    });
    input.onchange = () => {
      const f = current();
      if (!f) return;
      const old = structuredClone(f.settings),
        curve = structuredClone(curveValues());
      curve[i][1] = Math.max(0, Math.min(100, Number(input.value) || 0)) / 100;
      f.settings.curve = curve;
      f.recipe = null;
      commitEdit(f, old);
      drawCurve();
      edited();
    };
    label.append(input);
    fields.append(label);
  });
}
let selectedCurvePoint = null;
function curvePosition(e) {
  const svg = $("curveSvg"), point = svg.createSVGPoint();
  point.x = e.clientX; point.y = e.clientY;
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const local = point.matrixTransform(matrix.inverse());
  return [Math.max(0, Math.min(1, local.x / 300)), Math.max(0, Math.min(1, 1 - local.y / 240))];
}
$("curveSvg").onpointerdown = (e) => {
  const file = current();
  if (!file || busy || e.button !== 0) return;
  const pos = curvePosition(e); if (!pos) return;
  const before = structuredClone(file.settings), beforeRecipe = file.recipe, points = curveValues();
  let i = e.target.dataset.index === undefined ? -1 : Number(e.target.dataset.index);
  if (i < 0) {
    const added = addCurvePoint(points, ...pos);
    if (!added) return;
    file.settings.curve = added.curve; file.recipe = null; i = added.index;
  }
  selectedCurvePoint = i;
  curveDrag = { i, before, beforeRecipe, fileId:file.id };
  $("curveSvg").focus();
  $("curveSvg").setPointerCapture(e.pointerId);
  drawCurve(); schedulePreview(true);
  e.preventDefault();
};
$("curveSvg").onpointermove = (e) => {
  if (!curveDrag || current()?.id !== curveDrag.fileId) return;
  const pos = curvePosition(e); if (!pos) return;
  current().settings.curve = moveCurvePoint(curveValues(), curveDrag.i, ...pos);
  current().recipe = null;
  drawCurve(); schedulePreview(true);
};
function endCurve(event) {
  if (!curveDrag) return;
  const file = current(), gesture = curveDrag; curveDrag = null;
  if (!file || file.id !== gesture.fileId) return;
  if (event?.type === "pointercancel") { file.settings = gesture.before; file.recipe = gesture.beforeRecipe; }
  else commitEdit(file, gesture.before);
  drawCurve(); edited();
}
$("curveSvg").onpointerup = endCurve;
$("curveSvg").onpointercancel = endCurve;
$("curveSvg").onlostpointercapture = endCurve;
$("curveSvg").onkeydown = e => {
  if (!["Delete","Backspace"].includes(e.key) || busy || curveDrag) return;
  const file = current(), points = curveValues();
  if (!file || selectedCurvePoint == null || selectedCurvePoint <= 0 || selectedCurvePoint >= points.length - 1) return;
  e.preventDefault();
  const old = structuredClone(file.settings);
  file.settings.curve = points.filter((_,i) => i !== selectedCurvePoint);
  file.recipe = null; selectedCurvePoint = null;
  commitEdit(file,old); drawCurve(); edited();
};
$("resetCurve").onclick = () => {
  const f = current();
  if (!f || busy) return;
  const old = structuredClone(f.settings);
  f.settings.curve = [];
  f.recipe = null;
  commitEdit(f, old);
  drawCurve();
  edited();
};
const provisional = document.createElement("canvas");
provisional.hidden = true;
provisional.setAttribute("aria-hidden", "true");
provisional.style.cssText = "width:100%;height:100%;object-fit:contain;pointer-events:none";
$("imageWrap").prepend(provisional);
let direction = 1;
const navigation = new Navigation({
  ready: () => !busy && !libraryOpen() && !before && !previewQueue.running && !previewQueue.pending,
  request: api?.navigationPreview && (async (id, settings) => {
    const src = await api.navigationPreview({ id, settings });
    if (!src) return null;
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  }),
});
function showProvisional(file) {
  provisional.hidden = true;
  if (file.missing || file.kind !== "photo") return;
  const revision = previewRevision;
  function show(image) {
    if (current() !== file || !$("preview").hidden || previewUrl) return;
    provisional.width = image.naturalWidth;
    provisional.height = image.naturalHeight;
    provisional.getContext("2d").drawImage(image, 0, 0);
    provisional.hidden = false;
  }
  const draft = navigation.get(file);
  if (draft) show(draft);
  else if (thumbnails.has(file)) {
    const thumb = new Image();
    thumb.src = thumbnails.get(file);
    thumb.decode().then(() => {
      if (previewRevision === revision) show(thumb);
    }).catch(() => {});
  }
}
function activate(id) {
  if (busy) return;
  detailInspector.close();
  const previous = current();
  const wasSync = syncSelecting;
  if (id !== state.activeId && syncSelecting) resetSyncSelection();
  endMask(true);
  maskPicker=null;hoverMask=null;
  pendingMask=null;toolOperation="new";$("maskType").value="";activeComponent=0;resetZoom();
  gesture = null;
  before = false;
  stopPlayback();
  state.activeId = id;
  previewRevision++;
  navigation.cancel();
  provisional.hidden = true;
  gpu.stop();
  displayedDraft = null;
  previewQueue.invalidate();
  originalUrl = null;
  objectSource=null;cancelSceneAnalysis();sceneResult=null;sceneHover=null;
  previewUrl = null;
  previewAspect=null;
  $("preview").hidden = true;
  $("emptyState").hidden = true;
  $("renderTime").textContent = "";
  const f = current();
  $("fileName").textContent = f.name;
  $("fileKind").textContent =
    f.kind === "video"
      ? "VIDEO · PROCESAMIENTO POR FOTOGRAMA"
      : "FOTOGRAFÍA · REVELADO NO DESTRUCTIVO";
  $("warning").hidden = true;
  const strip = $("filmstrip");
  const index = state.files.indexOf(f);
  if (previous && previous !== f) direction = index > state.files.indexOf(previous) ? 1 : -1;
  if (!wasSync && previous && previous !== f && strip.children.length === state.files.length &&
      strip.children[index]?.stripFile === f) {
    strip.querySelector(".file.active")?.classList.remove("active");
    strip.children[index].classList.add("active");
    updateButtons();
  } else drawFiles();
  drawRecipes();
  drawControls();
  schedulePreview();
  showProvisional(f);
  saveSoon();
}
const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const previewQueue = new PreviewQueue({
  render: job => api.preview(job),
  onBusy: active => {
    $("renderStatus").hidden = !active;
    if (!active) { recipePreviews.wake(); filmstripPreviews.wake(); }
  },
  onError: (error, job) => {
    if (job.id !== state.activeId) return;
    gpu.stop();
    provisional.hidden = true;
    $("warning").textContent = error.message;
    $("warning").hidden = false;
    $("renderTime").textContent = "Error al revelar";
    if (current()?.missing) toast("Buscá el original desde Proyecto → Volver a vincular.");
  },
  present: async (result, job, isCurrent) => {
    // Decode before replacing the visible image, retaining the previous preview meanwhile.
    const image = new Image(); image.crossOrigin = "anonymous"; image.src = result.url;
    await image.decode();
    if (!isCurrent() || job.id !== state.activeId || busy) return false;
    if (!before && current().kind === "photo") gpu.present(image,result);
    else gpu.stop();
    displayedDraft = { id: job.id, revision: job.revision, image };
    provisional.hidden = true;
    if (job.draft && job.revision === previewRevision && current().kind === "photo")
      navigation.remember(current(), job.settings, image);
    if (job.refinement && job.revision === previewRevision)
      navigation.plan(state.files, current(), direction);
    previewAspect??=image.naturalWidth/image.naturalHeight;
    fitPreview();
    previewUrl = result.url;
    const target = before && originalUrl ? originalUrl : result.url;
    if ($("preview").src !== target) $("preview").src = target;
    $("preview").hidden = false;
    $("emptyState").hidden = true;
    $("renderTime").textContent = "";
    const file = current();
    if ((!job.draft && !job.interactive) || !thumbnails.has(file)) updateThumbnail(file, image);
    Object.assign(file, {width:result.meta.width,height:result.meta.height,duration:result.meta.duration,raw:result.meta.raw});
    const caption = $("filmstrip").querySelector(`[data-file-id="${CSS.escape(file.id)}"] small`);
    if (caption) caption.textContent = filmstripCaption(file);
    $("precision").textContent = file.raw ? "RAW → 32 bits lineales" : "32 bits · color lineal";
    $("warning").textContent = (result.meta.warnings || []).join(" ");
    $("warning").hidden = !$("warning").textContent;
    // Measure presentation without holding up the next native render for two frames.
    result.paintReady = nextPaint();
    return true;
  },
  onSample: sample => {
    if (!sample.result.traceId) return;
    const measuredAt = performance.now();
    void Promise.resolve(sample.result.paintReady).then(() => {
      const paintedAt = performance.now();
      const presented = sample.presented && sample.job.epoch === previewQueue.epoch &&
        sample.job.id === state.activeId;
      return api.recordPreviewMetrics({traceId:sample.result.traceId,presented,
        inputToPaintMs:presented ? paintedAt-sample.job.inputAt : null,
        ipcMs:sample.ipcMs,presentationMs:sample.presentationMs+paintedAt-measuredAt,
        coalescedInputs:sample.coalesced});
    }).catch(()=>{});

  },
});
const recipePreviews = mountRecipePreviews({
  scroll: $("filtersPanel"),
  request: api?.recipePreview && (job => api.recipePreview({...job,gpu:gpu.enabled})),
  canRender: () => !libraryOpen() && !!previewUrl && !busy && !before && $("playback").hidden
    && !previewQueue.running && !previewQueue.pending,
});
function syncRecipeContext() {
  const file = current();
  recipePreviews.setContext(file && !file.missing
    ? { id: file.id, file, time: 0 }
    : null);
}
function schedulePreview(draft = false, finalOnly = false) {
  navigation.cancel();
  detailInspector.update();
  recipePreviews.pause();
  clearTimeout(renderTimer);
  const file = current();
  if (!file || busy || libraryOpen()) return;
  const revision = ++previewRevision;
  const inputAt = performance.now();
  const job = {id:file.id,settings:structuredClone(file.settings),time:0,revision,inputAt,gpu:gpu.enabled};
  // Only navigation gets a reduced draft. A drag uses the same native settings,
  // size and stage cache as its commit, even before the first photo has loaded.
  if (file.kind === "photo" && (draft || finalOnly || displayedDraft?.id === file.id)) {
    const reused = previewQueue.requestPhoto({...job,draft:false,interactive:draft,refinement:!draft});
    if (reused && !draft && !previewQueue.running && !previewQueue.pending) {
      if (displayedDraft?.id === file.id) {
        displayedDraft.revision = revision;
        updateThumbnail(file, displayedDraft.image);
        navigation.plan(state.files, file, direction);
      }
      recipePreviews.wake();
      filmstripPreviews.wake();
    }
    return;
  }
  previewQueue.request({...job,draft:true});
  function refine() {
    if (revision !== previewRevision || file.id !== state.activeId || busy || libraryOpen()) return;
    // A slow open must not displace the latest pending interactive draft.
    if (previewQueue.running || previewQueue.pending) {
      renderTimer = setTimeout(refine, 80);
      return;
    }
    previewQueue.request({...job,draft:false,inputAt:performance.now(),refinement:true});
  }
  if (!draft) renderTimer = setTimeout(refine, 320);
}
async function importFiles() {
  if (busy) return;
  try {
    const added = await api.importFiles();
    if (!added.length) return;
    state.files.push(...added.map(newFile));
    activate(added[0].id);
    toast(
      `${added.length} archivo(s) agregados. Los originales permanecen en disco.`,
    );
  } catch (e) {
    message("No se pudo importar", e.message);
  }
}
function closeImportSources(restoreFocus = false) {
  $("importSources").hidden = true;
  $("importButton").setAttribute("aria-expanded", "false");
  if (restoreFocus) $("importButton").focus();
}
$("importButton").onclick = () => {
  if (!$("importSources").hidden) return closeImportSources();
  closeProject();
  $("importSources").hidden = false;
  $("importButton").setAttribute("aria-expanded", "true");
  $("importLocal").focus();
};
$("importLocal").onclick = () => { closeImportSources(); importFiles(); };
$("importGoogle").onclick = () => { closeImportSources(); openGoogle(false); };
document.addEventListener("pointerdown", event => {
  if (!event.target.closest("#importActions")) closeImportSources();
});
$("importActions").addEventListener("focusout", event => {
  if (!$("importActions").contains(event.relatedTarget)) closeImportSources();
});
$("emptyImport").onclick = importFiles;
$("search").oninput = drawRecipes;
$("recipeScene").onchange = drawRecipes;
$("recipeLook").onchange = drawRecipes;
$("catalogCount").textContent = String(webCatalog.visibleCount);
function selectWorkspaceTab(next) {
  if (libraryOpen()) showEditor();
  if (tab === next) return;
  detailInspector.close();
  endMask(true);
  pendingMask=null;toolOperation="new";$("maskType").value="";
  cancelSceneAnalysis();
  tab = next;
  document.querySelectorAll("[data-tab]").forEach(button => {
    const active = button.dataset.tab === (tab === "masks" && button.closest(".workspace-nav") ? "edit" : tab);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  drawControls();
}
document.querySelectorAll("[data-tab]").forEach(button => {
  button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
  button.onclick = () => selectWorkspaceTab(button.dataset.tab);
});
document.querySelectorAll("[data-tool]").forEach(button => {
  button.onclick = () => {
    group = button.dataset.tool;
    if (tab === "edit") drawControls();
    else selectWorkspaceTab("edit");
  };
});
document.querySelectorAll("[data-group]").forEach(
  (b) =>
    (b.onclick = () => {
      group = b.dataset.group;
      drawControls();
    }),
);
function stepEditorHistory(direction) {
  if (busy) return;
  endMask(true);pendingMask=null;toolOperation="new";$("maskType").value="";
  const file = current(), blockedBy = historyBlocker(file, direction);
  if (blockedBy) {
    const action = direction === "redo" ? "Rehacé" : "Deshacé";
    toast(`${action} primero los cambios pendientes de ${blockedBy.name}.`);
    return;
  }
  if ((direction === "redo" ? redo : undo)(file)) refreshSyncedFiles();
}
$("undo").onclick = () => stepEditorHistory("undo");
$("redo").onclick = () => stepEditorHistory("redo");
$("reset").onclick = () => {
  const f = current(),
    old = structuredClone(f.settings);
  f.settings = defaults(f);
  f.recipe = null;
  commitEdit(f, old);
  drawControls();
  edited();
};
function timeLabel(s) {
  return Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
}
let beforeToken = 0;
$("before").onpointerdown = async (e) => {
  if (!current() || busy) return;
  e.preventDefault();
  $("before").setPointerCapture(e.pointerId);
  gpu.stop();
  before = true;
  drawMaskOutline();
  const token = ++beforeToken;
  $("before").textContent = "Original";
  const id = state.activeId;
  if (originalUrl) {
    $("preview").src = originalUrl;
    return;
  }
  try {
    const r = await api.preview({
      gpu:gpu.enabled,
      id,
      settings: {},
      original: true,
      time: 0,
      draft: false,
    });
    if (token === beforeToken && id === state.activeId) {
      originalUrl = r.url;
      if (before) $("preview").src = r.url;
    }
  } catch (e) {
    toast(e.message);
  }
};
function endBefore() {
  before = false;
  recipePreviews.wake();
  drawMaskOutline();
  beforeToken++;
  $("before").textContent = "Antes / Después";
  if (previewUrl) $("preview").src = previewUrl;
  if (current()?.kind === "photo" && displayedDraft?.id === state.activeId) gpu.present(displayedDraft.image);
}
$("before").onpointerup = endBefore;
$("before").onpointercancel = endBefore;
$("before").onlostpointercapture = endBefore;
$("before").oncontextmenu = (e) => e.preventDefault();
let leakGesture = null;
$("preview").onpointerdown = (e) => {
  if (surface.active() || effects.active() || tab !== "effects" || !current() || busy || current().settings.lightLeak === 0)
    return;
  leakGesture = structuredClone(current().settings);
  $("preview").setPointerCapture(e.pointerId);
  moveLeak(e);
  e.preventDefault();
};
function moveLeak(e) {
  if (!leakGesture) return;
  const box = $("preview").getBoundingClientRect();
  current().settings.leakX = Math.max(
    0,
    Math.min(1, (e.clientX - box.left) / box.width),
  );
  current().settings.leakY = Math.max(
    0,
    Math.min(1, (e.clientY - box.top) / box.height),
  );
  schedulePreview(true);
}
$("preview").onpointermove = moveLeak;
function endLeak() {
  if (leakGesture) {
    current().recipe = null;
    commitEdit(current(), leakGesture);
    leakGesture = null;
    edited();
  }
}
$("preview").onpointerup = endLeak;
$("preview").onpointercancel = endLeak;
function showProjectStatus(text) {
  $("projectSaved").textContent = text;
  $("projectSaved").hidden = !text;
}
function saveSoon() {
  showProjectStatus("Guardando…");
  clearTimeout(saveTimer);
  $("saveStatus").hidden = true;
  saveTimer = setTimeout(flushSave, 500);
}
function flushSave() {
  clearTimeout(saveTimer);
  if (!api) return Promise.resolve();
  const copy = projectSnapshot(state);
  // Persist only the last completed gesture, never a half-drawn mask.
  if(maskDrag){const file=copy.files.find(f=>f.id===maskDrag.file);if(file)file.settings=structuredClone(maskDrag.before);}
  savePromise = savePromise
    .catch(() => {})
    .then(() => api.autosave(copy))
    .then(() => {
      saveError = null;
      showProjectStatus("Guardado");
      $("saveStatus").hidden = true;
    })
    .catch((e) => {
      saveError = e;
      showProjectStatus("Sin guardar");
      $("saveStatus").hidden = false;
      $("saveStatus").textContent = "No se pudo guardar la sesión";
    });
  return savePromise;
}
$("selectAll").onclick = () => {
  if (busy) return;
  if (syncSelecting) {
    state.files.filter(syncEligible).forEach(file => syncSelection.add(file.id));
    drawFiles();
    return;
  }
  state.files.forEach((f) => (f.selected = true));
  drawFiles();
  saveSoon();
};
$("selectNone").onclick = () => {
  if (busy) return;
  if (syncSelecting) { syncSelection.clear(); drawFiles(); return; }
  state.files.forEach((f) => (f.selected = false));
  drawFiles();
  saveSoon();
};
function closeProject() {
  $("projectMenu").hidden = true;
  $("projectButton").setAttribute("aria-expanded","false");
}
$("projectButton").onclick = () => {
  closeImportSources();
  $("projectMenu").hidden = !$("projectMenu").hidden;
  $("projectButton").setAttribute("aria-expanded",String(!$("projectMenu").hidden));
};
$("closeProject").onclick = closeProject;
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#projectMenu,#projectButton")) closeProject();
});
$("projectName").oninput = () => {
  state.name = $("projectName").value;
  $("projectTitle").textContent = state.name.trim() || "Sin título";
  saveSoon();
};
$("saveProject").onclick = async () => {
  try {
    await flushSave();
    const r = await api.save(projectSnapshot(state));
    if (r) {
      toast("Proyecto guardado en disco");
      closeProject();
    }
  } catch (e) {
    message("No se pudo guardar", e.message);
  }
};
async function restore(p) {
  if (!p) return;
  clearTimeout(saveTimer);
  resetSyncSelection();
  state.name = p.name;
  showProjectStatus("Guardado");
  navigation.cache.clear();
  state.files = p.files.map((f) => ({
    ...newFile(f),
    settings: restoreSettings(f, f.settings),
    recipe: f.recipe,
    selected: f.selected !== false,
  }));
  state.activeId = null;
  library.reset();
  $("projectName").value = state.name;
  $("projectTitle").textContent = state.name || "Sin título";
  if (state.files.length)
    activate(
      state.files.find((f) => f.id === p.activeId)?.id || state.files[0].id,
    );
  else clearEditor();
  closeProject();
  if (state.files.some((f) => f.missing || f.changed))
    message(
      "Revisá los originales",
      "Hay archivos movidos, eliminados o modificados desde que guardaste el proyecto. Hacé doble clic en su tarjeta para volver a vincularlos.",
    );
}
$("openProject").onclick = async () => {
  try {
    await flushSave();
    await restore(await api.openProject());
  } catch (e) {
    message("No se pudo abrir el proyecto", e.message);
  }
};
$("newProject").onclick = async () => {
  try {
    await flushSave();
    if (await api.newProject()) {
      resetSyncSelection();
      state.files = [];
      state.activeId = null;
      library.reset();
      state.name = "Sin título";
      showProjectStatus("");
      $("projectName").value = state.name;
      $("projectTitle").textContent = state.name;
      clearEditor();
      closeProject();
    }
  } catch (e) {
    message("No se pudo crear el proyecto", e.message);
  }
};
$("filmstrip").ondblclick = async (e) => {
  const card = e.target.closest(".file");
  if (!card || busy || syncSelecting) return;
  const i = [...$("filmstrip").children].indexOf(card);
  try {
    const f = state.files[i],
      updated = await api.relink(f.id);
    if (updated) {
      thumbnails.delete(f);
      navigation.cache.delete(f);
      Object.assign(f, updated);
      library.invalidate(f);
      recipePreviews.setContext(null);
      activate(f.id);
    }
  } catch (e) {
    message("No se pudo vincular", e.message);
  }
};
function clearEditor() {
  navigation.cache.clear();
  detailInspector.close();
  maskPicker=null;hoverMask=null;
  resetZoom();
  endMask(true);
  pendingMask=null;
  previewRevision++;
  navigation.cancel();
  provisional.hidden = true;
  gpu.stop();
  displayedDraft = null;
  previewQueue.invalidate();
  clearTimeout(renderTimer);
  stopPlayback();
  objectSource=null;cancelSceneAnalysis();sceneResult=null;sceneHover=null;
  previewUrl = null;
  originalUrl = null;
  $("preview").hidden = true;
  $("preview").removeAttribute("src");
  $("emptyState").hidden = false;
  $("fileName").textContent = "Empezá con una fotografía";
  $("fileKind").textContent = "TU ESPACIO DE TRABAJO";
  $("renderTime").textContent = "";
  $("warning").hidden = true;
  drawFiles();
  drawRecipes();
  drawControls();
}
let pendingExport = [];
function drawExportActions() {
  const manual = exportBatch(state.files, "manual").items.length;
  const picked = exportBatch(state.files, "picked").items.length;
  $("selectedCount").textContent = manual || picked;
  $("exportButton").disabled = busy || (!manual && !picked);
}
function showExportBatch(source) {
  const { items, unavailable } = exportBatch(state.files, source);
  pendingExport = items;
  const picked = source === "picked", singular = items.length === 1;
  $("exportTitle").textContent = `Exportar ${items.length} ${singular ? "archivo" : "archivos"}`;
  $("exportSummary").textContent = picked
    ? `${items.length} ${singular ? "foto elegida" : "fotos elegidas"} del proyecto`
    : `${items.length} ${singular ? "seleccionado" : "seleccionados"} a mano`;
  $("confirmExport").disabled = !items.length;
  $("exportBatch").open = false;
  if (!$("exportDialog").open) $("exportAdvanced").open = false;
  $("exportBatchList").replaceChildren(...items.map(file => makeEl("li", {}, file.name)));
  const skipped = $("exportUnavailable");
  skipped.hidden = !unavailable.length;
  skipped.textContent = unavailable.length
    ? `Fuera del lote porque no se encontró el original: ${unavailable.map(file => file.name).join(", ")}.`
    : "";
}
$("exportSource").onchange = () => showExportBatch($("exportSource").value);
$("exportButton").onclick = () => {
  if (busy || $("exportDialog").open) return;
  const manual = exportBatch(state.files, "manual").items.length;
  const picked = exportBatch(state.files, "picked").items.length;
  const source = $("exportSource");
  source.options[0].disabled = !manual;
  source.options[1].disabled = !picked;
  $("exportSourceLabel").hidden = !(manual && picked);
  source.value = manual ? "manual" : "picked";
  showExportBatch(source.value);
  $("exportDialog").showModal();
};
$("closeExport").onclick = () => $("exportDialog").close();
$("exportDialog").addEventListener("close", () => {
  if (!$("exportDialog").open) pendingExport = [];
});
$("confirmExport").onclick = () => {
  if (!$("exportDialog").open || busy) return;
  const invalid=$("exportDialog").querySelector(":invalid"); if (invalid) {$("exportAdvanced").open=true; invalid.reportValidity(); return;}
  const d=delivery.read();
  if ((d.width===0)!==(d.height===0)) {message("Dimensiones", "Indicá ancho y alto, o dejá ambos en cero para conservar el original."); return;}
  const files = pendingExport;
  $("exportDialog").close();
  if (files.some(file => !state.files.includes(file))) {
    message("El lote cambió", "Volvé a abrir la exportación para revisar los archivos del proyecto.");
    return;
  }
  void doExport(files);
};
$("cancelExport").onclick = () => {
  cancelPending = true;
  api.cancel();
  $("cancelExport").disabled = true;
  $("progressEta").textContent = "";
  $("progressText").textContent = "Cancelando…";
};
$("progressDialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  if (!cancelPending) $("cancelExport").click();
});
async function doExport(files, proxy = false) {
  if (busy || !files.length) return;
  endMask();
  pendingMask=null;
  drawMaskOutline();
  busy = true;
  cancelPending = false;
  navigation.cancel();
  provisional.hidden = true;
  gpu.stop();
  displayedDraft = null;
  previewQueue.invalidate();
  clearTimeout(renderTimer);
  previewRevision++;
  updateButtons();
  drawRecipes();
  closeProject();
  $("progressTitle").textContent = proxy
    ? "Preparando reproducción"
    : "Exportando archivos";
  $("progress").value = 0;
  $("progressText").textContent = "Preparando archivo…";
  $("progressEta").textContent = "";
  $("cancelExport").disabled = false;
  $("progressDialog").showModal();
  try {
    const result = await api.exportFiles({
      gpu:gpu.enabled,
      ids: files.map(file => file.id),
      settings: Object.fromEntries(
        files.map((f) => [f.id, structuredClone(f.settings)]),
      ),
      format: $("photoFormat").value,
      delivery: proxy ? {} : delivery.read(),
      encoding: "auto",
      saveReport: $("saveExportReport").checked,
      proxy,
    });
    if (result?.length) {
      if (proxy) {
        $("preview").hidden = true;
        $("playback").hidden = false;
        $("playback").src = result[0].url;
        await $("playback").play();
      } else {
        toast(exportSummary(result));
        const warning=result.find(r=>r.reportWarning)?.reportWarning;
        if(warning) message("Exportación completada",warning);
      }
    }
  } catch (e) {
    const reason = String(e.message || "").replace(/^Error invoking remote method [^:]+:\s*/i, "").replace(/^Error:\s*/i, "");
    if (cancelPending && /cancel/i.test(reason)) {
      toast("Exportación cancelada. Los archivos ya guardados se conservan.");
    } else {
      const hint = /ENOSPC|disk full|espacio insuficiente/i.test(reason)
        ? "Liberá espacio en el disco o elegí otra carpeta."
        : /EACCES|EPERM|denegado|permission denied/i.test(reason)
        ? "Elegí una carpeta donde tengas permiso para guardar archivos."
        : /ENOENT|original no|vincular/i.test(reason)
        ? "Revisá la ubicación de los originales y la carpeta de destino."
        : "Revisá los originales y la carpeta de destino, y volvé a intentarlo.";
      message("No pudimos completar la exportación", hint);
    }
  } finally {
    busy = false;
    $("progressDialog").close();
    updateButtons();
    drawRecipes();
  }
}
window.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") {
    if (syncSelecting) { resetSyncSelection(); drawFiles(); }
    endMask(true);
    cancelMaskTool();
    closeProject();
    if (!$("importSources").hidden) closeImportSources(true);
    endBefore();
  }
  if (e.ctrlKey || e.metaKey) {
    const shortcut = { o: "importButton", ",": "settingsButton", e: "exportButton" }[e.key.toLowerCase()];
    if (shortcut) {
      e.preventDefault();
      $(shortcut).click();
      return;
    }
    if (e.key.toLowerCase() === "s") {
      e.preventDefault();
      $("saveProject").click();
    }
    if (e.key.toLowerCase() === "z" && !e.target.matches("input,textarea")) {
      e.preventDefault();
      (e.shiftKey ? $("redo") : $("undo")).click();
    }
  }
});
const delivery = mountDelivery();
const effects = mountEffects({current, commit:(old)=>{const f=current();if(f&&commitEdit(f,old))f.recipe=null;}, preview:()=>schedulePreview(true), finished:()=>edited(), box:maskBox, isVisible:()=>tab==='effects'&&!before&&!$('preview').hidden&&$('playback').hidden, exclusive:()=>{activeMaskId=-1;pendingMask=null;maskPicker=null;drawMasks();}});
const surface = mountSurface({current,toast,detect:detectSurfaceObject, box:maskBox, preview:()=>schedulePreview(true), isVisible:()=>tab==="effects" && !before && !$("preview").hidden && $("playback").hidden && !busy, commit:(old)=>{const f=current();if(f && commitEdit(f,old)){f.recipe=null;edited({finalOnly:true});}}});
async function boot() {
  drawFiles();
  drawRecipes();
  drawControls();
  if (!api) {
    $("engineError").hidden = false;
    $("engineError").textContent =
      "Abrí esta aplicación con npm start. El motor nativo no funciona desde un navegador.";
    return;
  }
  api.onProgress(async (p) => {
    if (p.closing && !closing) {
      closing = true;
      await flushSave();
      if (saveError) {
        closing = false;
        message(
          "No se pudo guardar la recuperación",
          saveError.message + "\nGuardá el proyecto antes de cerrar.",
        );
        return;
      }
      await api.closeReady();
    }
    if (p.error) {
      $("engineError").hidden = false;
      $("engineError").textContent = p.error;
    }
    if (p.fraction !== undefined) {
      const view = progressView(p);
      $("progress").value = view.fraction;
      if (!cancelPending) {
        const count = p.fileTotal > 1 ? `${p.fileIndex+1} de ${p.fileTotal} · ` : "";
        $("progressText").textContent = count + Math.floor(view.fraction * 100) + " %";
        $("progressEta").textContent = view.eta;
      }
    }
  });
  try {
    const b = await api.boot();
    if (b.error) {
      $("engineError").hidden = false;
      $("engineError").textContent = b.error;
    }
    const p = await api.recover();
    if (p) {
      await restore(p);
      toast("Sesión recuperada desde este equipo");
    }
  } catch (e) {
    message("No se pudo recuperar la sesión", e.message);
  } finally {
    library.ready();
  }
}

let googleRunning = false;
let googleConnectOnly = false;
async function updateGoogleSettings() {
  const { connected, destination } = await api.googleSettings();
  $("googleConnectionStatus").textContent = connected ? "Conexión guardada en este equipo" : "Sin conexión";
  $("googleFolderPath").value = destination;
  $("googleConnectionStatus").classList.toggle("connected", connected);
  $("googleConnect").hidden = connected;
  $("googleDisconnect").hidden = !connected;
}
$("settingsButton").onclick = async () => {
  if (busy || googleRunning) return;
  try {
    await updateGoogleSettings();
    if (!$("settingsDialog").open) $("settingsDialog").showModal();
  } catch (error) {
    toast(error.message);
  }
};
function openGoogle(connectOnly) {
  if (busy || googleRunning) return;
  googleConnectOnly = connectOnly;
  $("googleDialogTitle").textContent = connectOnly ? "Conectar con Google" : "Importar desde Google Fotos";
  $("googleImportHelp").hidden = connectOnly;
  if ($("settingsDialog").open) $("settingsDialog").close();
  $("googleDialog").showModal();
  startGoogleImport();
}
$("googleButton").onclick = () => openGoogle(false);
$("googleConnect").onclick = () => openGoogle(true);
$("googleDisconnect").onclick = async () => {
  try {
    await api.googleDisconnect();
    await updateGoogleSettings();
  } catch (error) {
    toast(error.message);
  }
};
$("googleChooseFolder").onclick = async () => {
  try {
    if (await api.googleChooseFolder()) await updateGoogleSettings();
  } catch (error) {
    toast(error.message);
  }
};
api?.onGoogleStatus(text=>$("googleStatus").textContent=text);
function closeGoogle(){if(googleRunning){api.googleCancel();$("googleStatus").textContent="Cancelando…";}else $("googleDialog").close();}
$("googleClose").onclick=closeGoogle;
$("googleDialog").addEventListener("cancel",e=>{e.preventDefault();closeGoogle();});
async function startGoogleImport() {
  if(googleRunning || busy)return;
  googleRunning = true;
  $("googleStart").hidden = true;
  $("googleStatus").textContent = "Abriendo Google Fotos…";
  $("googleClose").textContent = "Cancelar";
  try{
    const result = await api.googleImport(googleConnectOnly);
    if (googleConnectOnly) {
      await updateGoogleSettings();
      $("googleDialog").close();
      $("settingsDialog").showModal();
      return;
    }
    if(result.files.length){state.files.push(...result.files.map(newFile));activate(result.files[0].id);}
    if (result.files.length && !result.canceled && !result.failures.length) {
      $("googleDialog").close();
      return;
    }
    $("googleStatus").textContent=`${result.files.length} archivo(s) importados en disco.`+(result.canceled?" Importación cancelada; se conservaron las descargas completas.":"")+(result.failures.length?" No se pudieron importar: "+result.failures.join("; "):"");
  }catch(e){
    $("googleStatus").textContent=e.message.replace(/^Error invoking remote method 'google-import': (?:Error: )?/,'');
  }
  finally {
    googleRunning = false;
    $("googleStart").hidden = !$("googleDialog").open;
    $("googleClose").textContent = "Cerrar";
  }
}
$("googleStart").onclick = startGoogleImport;


function maskEdit(fn){const f=current();if(!f||busy)return;const old=structuredClone(f.settings);f.settings.masks??=[];fn(f.settings.masks);if(commitEdit(f,old)){f.recipe=null;edited();}drawMasks();}
function chosenComponent(){const m=chosenMask();activeComponent=Math.min(activeComponent,Math.max(0,(m?.components.length||1)-1));return m?.components[activeComponent];}
function chosenMask(){return current()?.settings.masks?.find(m=>m.id===activeMaskId);}
let activeComponent=0, toolOperation="new";
let maskPicker=null,hoverMask=null;
const collapsedMasks=new Set(),maskThumbCache=new Map();
let pendingMask=null, brushFlow=100, brushDensity=100, brushPointer=null, maskPaintFrame=0;
let overlayCache={key:null};
const brushRasterCache={};
function makeMask(shape) {
  const masks=current().settings.masks??=[],id=Math.max(0,current().settings.surface?.maskId??0,...masks.map(m=>m.id))+1;
  const names={object:'Objeto',brush:'Pincel',radial:'Radial',linear:'Degradado lineal',luminanceRange:'Luminancia'};
  return {id,name:`Máscara ${id}`,visible:true,invert:false,
    components:[{op:'add',invert:false,shape}],adjust:{exposure:0,temp:0,tint:0,contrast:0,highlights:0,shadows:0,whites:0,blacks:0,saturation:0,texture:0,clarity:0,dehaze:0,sharpness:0,noise:0,amount:100}};
}
function cancelMaskTool(){objectEpoch++;endMask(true);maskPicker=null;hoverMask=null;pendingMask=null;toolOperation='new';$('maskType').value='';drawMasks();}
function startMaskTool(operation='new'){
  if(!current()||busy)return;
  endMask(true);
  const target=operation==='new'?null:chosenMask();
  if(target&&target.components.length>=16){toast('Máximo 16 zonas por máscara.');return;}
  if(!target&&(current().settings.masks?.length||0)>=32){toast('Podés crear hasta 32 máscaras por archivo.');return;}
  toolOperation=target?operation:'new';
  const type=$('maskType').value;
  objectBox=null;
  if(['radial','linear','brush','object','frame'].includes(type)){
    if(type==='brush')brushErase=false;
    pendingMask=type;if(toolOperation==='new')activeMaskId=-1;
    $('maskOutline').checked=true;drawMasks();return;
  }
  pendingMask=null;drawMasks();
}
$('maskType').onchange=()=>startMaskTool(toolOperation);
$('addMask').onclick=()=>{
  const type=$('maskType').value;if(!['shadows','midtones','lights'].includes(type))return;
  maskEdit(masks=>{
    const ranges={shadows:[0,.35],midtones:[.25,.75],lights:[.65,1]},[lo,hi]=ranges[type];
    const shape={kind:'luminanceRange',lo,hi,lo_feather:.15,hi_feather:.15};
    const target=toolOperation==='new'?null:chosenMask();
    if(target){if(target.components.length>=16)return;target.components.push({op:toolOperation,invert:false,shape});activeComponent=target.components.length-1;}
    else{if(masks.length>=32)return;const m=makeMask(shape);m.name={shadows:'Sombras',midtones:'Tonos medios',lights:'Luces'}[type]+' '+m.id;masks.push(m);activeMaskId=m.id;activeComponent=0;}
  });toolOperation='new';$('maskType').value='';drawMasks();
};

function openMaskPicker(op,maskId=null){
  objectEpoch++;
  endMask(true);pendingMask=null;hoverMask=null;toolOperation=op;
  if(maskId!==null)activeMaskId=maskId;
  maskPicker=maskPicker?.op===op&&maskPicker?.maskId===maskId?null:{op,maskId};
  drawMasks();
}
$('newMaskGroup').onclick=()=>openMaskPicker('new');
function maskToolPicker(op){
  const grid=makeEl('div',{className:'mask-tool-picker'});
  for(const [type,icon,label]of [['object','◎','Objeto'],['frame','▣','Encuadrar'],['radial','◯','Radial'],['linear','▱','Lineal'],['brush','✎','Pincel'],['shadows','◕','Sombras'],['midtones','◐','Medios tonos'],['lights','◔','Luces']]){
    if(['object','frame'].includes(type) && current()?.kind!=='photo')continue;
    const b=makeEl('button',{className:'mask-tool-option',disabled:busy});b.setAttribute('aria-label',label);b.append(makeEl('span',{className:'mask-tool-icon'},icon),makeEl('span',{},label));
    b.onclick=()=>{maskPicker=null;$('maskType').value=type;startMaskTool(op);if(['shadows','midtones','lights'].includes(type))$('addMask').onclick();};grid.append(b);
  }
  return grid;
}
function previewMaskOnHover(maskId,index){hoverMask={maskId,index};drawMaskOutline();}
function clearMaskHover(){hoverMask=null;drawMaskOutline();}
function maskThumbnail(m,index=null){
  const view=maskPreview(m,index),f=current(),aspect=(f?.width||4)/(f?.height||3),w=aspect>=1?36:Math.max(1,Math.round(36*aspect)),h=aspect>=1?Math.max(1,Math.round(36/aspect)):36;
  const key=JSON.stringify([w,h,view.components,view.invert]);
  const canvas=makeEl('canvas',{className:'mask-thumb',width:40,height:40});canvas.setAttribute('aria-hidden','true');const ctx=canvas.getContext('2d');
  if(maskThumbCache.has(key)){ctx.putImageData(maskThumbCache.get(key),0,0);return canvas;}
  ctx.fillStyle='#25362d';ctx.fillRect(0,0,40,40);const alpha=maskCoverage(view,{width:w,height:h});
  if(alpha){const image=ctx.createImageData(w,h);for(let i=0;i<alpha.length;i++){image.data[i*4]=image.data[i*4+1]=image.data[i*4+2]=Math.round(25+alpha[i]*220);image.data[i*4+3]=255;}ctx.putImageData(image,Math.floor((40-w)/2),Math.floor((40-h)/2));}
  else{ctx.fillStyle='#dce9cc';ctx.font='22px sans-serif';ctx.fillText('◐',9,28);}
  if(maskThumbCache.size>=128)maskThumbCache.delete(maskThumbCache.keys().next().value);maskThumbCache.set(key,ctx.getImageData(0,0,40,40));return canvas;
}
function maskGroupCard(m){
  const key=current().id+':'+m.id,collapsed=collapsedMasks.has(key),active=m.id===activeMaskId;
  const card=makeEl('section',{className:'mask-group-card'+(active?' active':'')});card.dataset.maskId=m.id;
  card.setAttribute('aria-label',m.name);
  card.onpointerenter=()=>previewMaskOnHover(m.id,null);card.onpointerleave=clearMaskHover;
  const head=makeEl('div',{className:'mask-group-head'});
  const fold=makeEl('button',{className:'mask-fold',disabled:busy},collapsed?'▸':'▾');fold.setAttribute('aria-label',(collapsed?'Desplegar ':'Contraer ')+m.name);fold.setAttribute('aria-expanded',String(!collapsed));fold.onclick=()=>{if(collapsed)collapsedMasks.delete(key);else collapsedMasks.add(key);drawMasks();};
  const choose=makeEl('button',{className:'mask-group-select',disabled:busy});choose.append(maskThumbnail(m),makeEl('strong',{},m.name));choose.setAttribute('aria-pressed',String(active));
  choose.onclick=()=>{endMask(true);maskPicker=null;pendingMask=null;toolOperation='new';activeMaskId=m.id;activeComponent=0;drawMasks();};
  choose.onfocus=()=>previewMaskOnHover(m.id,null);choose.onblur=clearMaskHover;
  const eye=makeEl('button',{className:'mask-eye',disabled:busy},m.visible?'◉':'○');eye.setAttribute('aria-label',(m.visible?'Ocultar ':'Mostrar ')+m.name);eye.setAttribute('aria-pressed',String(m.visible));eye.onclick=()=>maskEdit(()=>m.visible=!m.visible);
  const menu=makeEl('details',{className:'mask-menu'});menu.append(makeEl('summary',{title:'Opciones de '+m.name},'⋯'));
  const duplicate=makeEl('button',{className:'plain',disabled:busy},'Duplicar');duplicate.onclick=()=>maskEdit(list=>{if(list.length>=32)return;const copy=structuredClone(m);copy.id=Math.max(...list.map(x=>x.id))+1;copy.name+=' · copia';list.push(copy);activeMaskId=copy.id;activeComponent=0;});
  const remove=makeEl('button',{className:'plain',disabled:busy},'Eliminar máscara');remove.onclick=()=>maskEdit(list=>list.splice(list.indexOf(m),1));menu.append(duplicate,remove);head.append(fold,choose,eye,menu);card.append(head);
  if(!collapsed){
    const children=makeEl('div',{className:'mask-group-zones'});
    m.components.forEach((c,i)=>{
      const row=makeEl('div',{className:'mask-child'+(active&&activeComponent===i?' active':'')});row.dataset.component=i;
      const names={object:'Objeto',radial:'Radial',linear:'Degradado lineal',brush:'Pincel',luminanceRange:'Luminosidad'};
      const button=makeEl('button',{className:'mask-child-select',disabled:busy});button.append(maskThumbnail(m,i),makeEl('span',{},names[c.shape.kind]+' '+(i+1)));
      const operation=makeEl('span',{className:'mask-operation'},({add:'+',subtract:'-',intersect:'∩'}[c.op||'add']));operation.title={add:'Añadir',subtract:'Restar',intersect:'Intersectar'}[c.op||'add'];if(c.op==='intersect')operation.innerHTML='<svg viewBox="0 0 18 18" width="14" height="14" aria-hidden="true"><path d="M4 15V8a5 5 0 0 1 10 0v7" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';button.append(operation);
      button.setAttribute('aria-pressed',String(active&&activeComponent===i));button.onclick=()=>{endMask(true);maskPicker=null;pendingMask=null;toolOperation='new';activeMaskId=m.id;activeComponent=i;drawMasks();};
      row.onpointerenter=e=>{e.stopPropagation();previewMaskOnHover(m.id,i);};row.onpointerleave=()=>previewMaskOnHover(m.id,null);button.onfocus=()=>previewMaskOnHover(m.id,i);button.onblur=clearMaskHover;
      row.append(button);
      const options=makeEl('details',{className:'mask-menu'});options.append(makeEl('summary',{title:'Opciones de zona '+(i+1)},'⋯'));
      if(i>0){const select=makeEl('select',{disabled:busy});select.setAttribute('aria-label','Operación de zona '+(i+1));for(const [v,t]of [['add','Añadir'],['subtract','Restar'],['intersect','Intersectar']])select.append(makeEl('option',{value:v,selected:(c.op||'add')===v},t));select.onchange=()=>maskEdit(()=>c.op=select.value);options.append(select);}
      if(m.components.length>1){const del=makeEl('button',{className:'plain',disabled:busy},'Eliminar zona');del.onclick=()=>maskEdit(()=>{m.components.splice(i,1);m.components[0].op='add';activeComponent=Math.min(activeComponent,m.components.length-1);});options.append(del);}
      if(options.children.length>1)row.append(options);children.append(row);
    });card.append(children);
    const actions=makeEl('div',{className:'mask-group-actions'});
    for(const [op,label]of [['add','Añadir'],['subtract','Restar'],['intersect','Intersectar']]){
      const b=makeEl('button',{className:'outline',disabled:busy||m.components.length>=16},label);b.onclick=()=>openMaskPicker(op,m.id);actions.append(b);
    }card.append(actions);
    if(maskPicker?.maskId===m.id&&maskPicker.op!=='new')card.append(maskToolPicker(maskPicker.op));
  }
  return card;
}
// Keep one photo's suggestions outside the project and undo stack.
let sceneEnabled=false,sceneJob=null,sceneResult=null,sceneHover=null;
try{sceneEnabled=localStorage.getItem('filmlab.scene')==='on';}catch{}
function cancelSceneAnalysis(){
  if(!sceneJob||sceneJob.cancelled)return;
  sceneJob.cancelled=true;
  api.cancelScene();
}
api?.onSceneProgress?.(({index,total,stage})=>{
  if(!sceneJob||sceneJob.cancelled)return;
  sceneJob.status=(stage==='portrait'?'Analizando retrato · ':'Refinando contornos · ')+index+' de '+total+
    (stage==='portrait'?' · Hasta 118 MB la primera vez.':'');
  if(sceneJob.file===current()&&tab==='masks')drawScene();
});
function setSceneEnabled(enabled){
  cancelSceneAnalysis();
  sceneEnabled=enabled;
  try{localStorage.setItem('filmlab.scene',enabled?'on':'off');}catch{}
  sceneResult=null;sceneHover=null;
  drawMasks();
}
async function analyzePhoto(file){
  sceneJob={file};
  const relevant=()=>!sceneJob.cancelled&&sceneEnabled&&file===current()&&tab==='masks';
  try{
    const img=await originalForObject(file);
    if(!relevant())return;
    const canvas=document.createElement('canvas'),scale=1024/Math.max(img.naturalWidth,img.naturalHeight);
    const width=canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    const height=canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    if(Math.min(width,height)<32)throw Error('panorama');
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0,width,height);
    const rgba=new Uint8Array(ctx.getImageData(0,0,width,height).data.buffer);
    const result=await api.detectScene({rgba,width,height});
    if(relevant()&&result)sceneResult={file,items:result.items,failed:result.failed,portraitFailed:result.portraitFailed,expanded:new Set()};
  }catch(error){
    if(relevant())sceneResult={file,error:error.message==='panorama'?'La foto es demasiado panorámica. Usá Objeto.':'No se pudo analizar. Verificá la conexión para la primera descarga o usá Objeto.'};
  }finally{
    sceneJob=null;
    drawScene();
  }
}
function chooseSuggestion(item,label,invert){
  const file=current();
  if(!sceneResult?.items?.some(row=>row===item||row.parts?.includes(item))||sceneResult.file!==file||tab!=='masks'||busy||maskDrag||selectingObject||pendingMask)return;
  if((file.settings.masks?.length||0)>=32){toast('Podés crear hasta 32 máscaras por archivo.');return;}
  maskPicker=null;hoverMask=null;
  toolOperation='new';$('maskOutline').checked=true;
  maskEdit(list=>{
    const m=makeMask(structuredClone(item.shape));
    m.name=label;m.invert=invert;list.push(m);activeMaskId=m.id;activeComponent=0;
  });
}

function drawScene(){
  const panel=$('sceneMasks'),file=current();
  sceneHover=null;
  panel.hidden=tab!=='masks'||file?.kind!=='photo'||file.missing||!!pendingMask;
  panel.replaceChildren();
  if(panel.hidden)return;
  const header=makeEl('div',{className:'scene-title'});
  header.append(makeEl('strong',{},'Selección automática'));
  panel.append(header);
  const note=text=>panel.append(makeEl('p',{className:'help',role:'status'},text));
  const action=(parent,label,fn)=>{
    const b=makeEl('button',{className:'outline',type:'button',disabled:busy},label);
    b.onclick=fn;parent.append(b);return b;
  };
  if(!sceneEnabled){
    note('Detección y refinamiento en tu equipo. Descarga inicial de hasta 101 MB y hasta 118 MB adicionales si se detectan retratos.');
    action(panel,'Activar detección',()=>setSceneEnabled(true));return;
  }
  action(header,'Desactivar',()=>setSceneEnabled(false)).className='plain';
  if(sceneResult?.file!==file){
    note(sceneJob?.cancelled?'Finalizando el análisis anterior…':sceneJob?.status||'Analizando foto en tu equipo…');
    if(!sceneJob&&!busy)void analyzePhoto(file);
    return;
  }
  if(sceneResult.error){
    note(sceneResult.error);
    action(panel,'Reintentar',()=>{sceneResult=null;drawScene();});return;
  }
  if(sceneResult.failed)note('SlimSAM no pudo terminar. Las zonas pendientes conservan su detección inicial.');
  if(sceneResult.portraitFailed)note('No se pudo terminar el análisis de retratos. Las máscaras generales siguen disponibles.');
  const {items}=sceneResult;
  if(!items.length){note('Sin detecciones claras. Probá con Objeto o Encuadrar.');return;}
  const grid=makeEl('div',{className:'scene-options'});panel.append(grid);
  function option(item,label,invert=false,key=false,parent=grid,maskName=label){
    const suggestion={visible:true,invert,components:[{shape:item.shape,op:'add',invert:false}]};
    const b=action(parent,label,()=>chooseSuggestion(item,maskName,invert));
    b.title='Crear máscara · '+maskName;
    if(key)b.classList.add('scene-key');
    const show=()=>{if(file===current()&&!maskDrag){sceneHover=suggestion;drawMaskOutline();}};
    const hide=()=>{if(sceneHover===suggestion){sceneHover=null;drawMaskOutline();}};
    b.onpointerenter=b.onfocus=show;b.onpointerleave=b.onblur=hide;
  }
  const subject=items.find(item=>item.primary);
  if(subject){
    option(subject,'Sujeto principal',false,true);
    option(subject,'Fondo',true,true);
  }
  for(const item of items)option(item,item.name);
  const result=sceneResult;
  const portraits=items.filter(o=>o.parts?.length);
  for(const person of portraits){
    const group=makeEl('details',{className:'scene-portrait',open:result.expanded.has(person)});
    group.ontoggle=()=>group.open?result.expanded.add(person):result.expanded.delete(person);
    const summary=makeEl('summary',{},person.name+' · Zonas de retrato');
    const zones=makeEl('div',{className:'scene-options'});
    group.append(summary,zones);
    for(const part of person.parts){
      const name=person.name+' · '+part.name;
      option(part,part.name+(part.estimated?' *':''),false,false,zones,name);
    }
    if(person.parts.some(p=>p.estimated))group.append(makeEl('p',{className:'help'},'* Estimación visual. Revisá el contorno al ampliar.'));
    panel.append(group);
  }
}

function drawMasks(){
  drawScene();
  if(tab==='masks' && (pendingMask || (typeof activeMaskId==='number'&&activeMaskId>=0))) $('motionPanel').open=false;
  requestAnimationFrame(drawMaskOutline);
  const f=current(),masks=f?.settings.masks||[];
  $('addMask').disabled=!f||busy;$('maskType').disabled=!f||busy;
  $('addMask').hidden=true;
  $('addMask').textContent=toolOperation==='new'?'+ Crear máscara':'Aplicar rango a la máscara';
  if(activeMaskId!==-1&&!masks.some(m=>m.id===activeMaskId))activeMaskId=masks[0]?.id??null;
  hoverMask=null;
  $('newMaskGroup').disabled=!f||busy;
  $('newMaskTools').replaceChildren();
  if(maskPicker?.op==='new')$('newMaskTools').append(maskToolPicker('new'));
  $('maskList').replaceChildren(...masks.map(m=>maskGroupCard(m)));
  const box=$('maskControls');box.replaceChildren();
  const scope = $("maskScope");
  const mask = chosenMask();
  const scopedShape = chosenComponent()?.shape;
  const shapeNames = { object:'Objeto', radial: "Radial", linear: "Lineal", brush: "Pincel", luminanceRange: "Luminosidad" };
  scope.hidden = tab !== "masks" || !mask || Boolean(pendingMask);
  scope.textContent = mask ? [mask.name, shapeNames[scopedShape?.kind]].filter(Boolean).join(" · ") : "";
  $("workspace").classList.toggle("mask-active", !scope.hidden);
  $("viewerMaskScope").hidden = scope.hidden;
  $("viewerMaskScope").textContent = scope.textContent;
  if(pendingMask){
    const help=makeEl('div',{className:'mask-tool-hint'});
    if(pendingMask==='frame'){
      help.append(makeEl('p',{},selectingObject?'Seleccionando objeto…':objectBox?'Hacé clic o trazá una línea dentro del sujeto. La selección se limita al recuadro.':'Arrastrá un recuadro alrededor del sujeto. Después marcalo por dentro. La primera vez se descargan 14 MB.'),makeEl('button',{className:'plain'},'Cancelar'));
      help.lastChild.onclick=cancelMaskTool;box.append(help);return;
    }
    if(isCorrection()){
      help.append(makeEl('p',{},selectingObject?'Refinando contorno…':pendingMask==='exclude'?'Hacé clic en la zona que sobra.':'Hacé clic en la parte que falta.'),makeEl('button',{className:'plain'},'Cancelar'));
      help.lastChild.onclick=cancelMaskTool;box.append(help);return;
    }
    help.append(makeEl('p',{},(toolOperation==='new'?'Nueva máscara. ':({add:'Añadir zona. ',subtract:'Restar zona. ',intersect:'Intersectar zona. '}[toolOperation]))+(pendingMask==='object'?(selectingObject?'Seleccionando objeto…':'Hacé clic o trazá una línea dentro del objeto. La primera vez se descarga el modelo (14 MB). La foto queda en tu equipo.'):pendingMask==='brush'?'Pintá sobre la fotografía.':'Hacé clic y arrastrá sobre la fotografía.')),makeEl('button',{className:'plain'},'Cancelar'));
    help.lastChild.onclick=cancelMaskTool;box.append(help);
    if(pendingMask==='brush')brushControls(box);
    return;
  }
  const m=chosenMask();if(!m)return;
  const name=makeEl('input',{type:'text',value:m.name,maxLength:160,disabled:busy});name.setAttribute('aria-label','Nombre de la máscara');name.onchange=()=>maskEdit(()=>m.name=name.value||'Máscara');box.append(name);
  const actions=makeEl('div',{className:'mask-actions'});
  for(const [label,key]of [['Invertir máscara','invert']]){
    const row=makeEl('label',{className:'help'}),check=makeEl('input',{type:'checkbox',checked:m[key],disabled:busy});
    check.onchange=()=>maskEdit(()=>m[key]=check.checked);row.append(check,document.createTextNode(' '+label));actions.append(row);
  }
  box.append(actions);
  function control(parent,target,key,label,min,max,step=1){
    const row=makeEl('div',{className:'control'}),text=makeEl('label',{},label),output=makeEl('output',{},format(target[key]??0,step));text.append(output);
    const input=makeEl('input',{type:'range',min,max,step,value:target[key]??0,disabled:busy});input.setAttribute('aria-label',label);const track=colorTrack(key);if(track){input.style.background=track;input.classList.add('color-track');}let old;
    input.oninput=()=>{
      if(!old)old=structuredClone(f.settings);target[key]=Number(input.value);
      if(key==='lo')target.lo=Math.min(target.lo,target.hi);if(key==='hi')target.hi=Math.max(target.hi,target.lo);
      input.value=target[key];output.textContent=format(target[key],step);drawMaskOutline();schedulePreview(true);
    };
    const finish=()=>{if(old){commitEdit(f,old);old=null;f.recipe=null;edited();}};
    input.onchange=finish;input.onpointerup=finish;input.onpointercancel=finish;input.onblur=finish;row.append(text,input);parent.append(row);
  }
  chosenComponent();
  if(m.components.some(c=>c.shape.kind==='luminanceRange'))box.append(makeEl('p',{className:'help'},'La luminosidad se calcula al revelar. Las guías muestran la zona activa; la superposición verde no se muestra en esta combinación.'));
  const shape=chosenComponent().shape;
  if(shape.kind==='radial')control(box,shape,'feather','Desvanecer',0,100);
  else if(shape.kind==='object'){
    const actions=makeEl('div',{className:'mask-tool-picker'});
    for(const [mode,label] of [['include','＋ Incluir'],['exclude','− Excluir']]){
      const button=makeEl('button',{className:'mask-tool-option',disabled:busy||selectingObject},label);
      button.onclick=()=>{
        maskPicker=null;hoverMask=null;pendingMask=mode;toolOperation='new';
        $('maskOutline').checked=true;drawMasks();
      };
      actions.append(button);
    }
    box.append(actions,makeEl('p',{className:'help'},'Corregí con un clic dentro de la zona que querés incluir o excluir. Para retoques finos, usá el pincel.'));
    control(box,shape,'softness','Borde · duro / suave',-100,100);
  }
  else if(shape.kind==='brush')brushControls(box);
  else if(shape.kind==='luminanceRange'){
    box.append(makeEl('p',{className:'help'},'Selección por luminosidad. La superposición verde se muestra en las máscaras dibujadas.'));
    for(const [key,label]of [['lo','Luminosidad mínima'],['hi','Luminosidad máxima'],['lo_feather','Transición inferior'],['hi_feather','Transición superior']])control(box,shape,key,label,0,1,.01);
  }
  else box.append(makeEl('p',{className:'help'},'Punto central: mover. Línea central: girar. Líneas exteriores: ampliar o comprimir la transición.'));
  control(box,m.adjust,'amount','Intensidad de la máscara',0,100);
  const groups=[
    ['Luz',[['exposure','Exposición',-5,5,.05],['contrast','Contraste'],['highlights','Altas luces'],['shadows','Sombras'],['whites','Blancos'],['blacks','Negros']]],
    ['Color',[['temp','Temperatura'],['tint','Matiz'],['hue','Tono',-180,180],['saturation','Saturación']]],
    ['Textura y efectos',[['texture','Textura'],['clarity','Claridad'],['dehaze','Borrar neblina']]],
    ['Detalle',[['sharpness','Nitidez',0,100],['noise','Reducción de ruido',0,100],['moire','Reducir moiré',0,100],['defringe','Eliminar halos de color',0,100]]]
  ];
  for(const [label,defs]of groups){
    const details=makeEl('details',{className:'mask-adjust-group',open:maskGroups.has(label)}),summary=makeEl('summary',{},label);details.append(summary);
    details.ontoggle=()=>{if(details.open)maskGroups.add(label);else maskGroups.delete(label);};
    for(const [key,title,min=-100,max=100,step=1]of defs)control(details,m.adjust,key,title,min,max,step);
    box.append(details);
  }
}
const maskGroups=new Set(['Luz']);
function brushControls(box){
  const group=makeEl('div',{className:'brush-controls'});
  for(const [label,min,max,step,get,set]of [
    ['Tamaño del pincel',.005,.3,.005,()=>brushSize,v=>brushSize=v],
    ['Desvanecer pincel',0,100,1,()=>brushFeather,v=>brushFeather=v],
    ['Flujo',1,100,1,()=>brushFlow,v=>brushFlow=v],
    ['Densidad',1,100,1,()=>brushDensity,v=>brushDensity=v]]){
    const row=makeEl('label',{},label),output=makeEl('output',{},label==='Tamaño del pincel'?Math.round(get()*1000):get());
    const input=makeEl('input',{type:'range',min,max,step,value:get(),disabled:busy});input.setAttribute('aria-label',label);
    input.oninput=()=>{set(Number(input.value));output.textContent=label==='Tamaño del pincel'?Math.round(get()*1000):get();drawBrushCursor();};
    row.append(output,input);group.append(row);
  }
  const erase=makeEl('button',{className:'outline',disabled:busy},brushErase?'Borrar pinceladas':'Pintar zona');erase.setAttribute('aria-pressed',String(brushErase));erase.onclick=()=>{brushErase=!brushErase;drawMasks();};group.append(erase);box.append(group);
}
function maskBox(){const b=$('preview').getBoundingClientRect(),w=$('imageWrap').getBoundingClientRect();return {x:(b.left-w.left)/viewZoom,y:(b.top-w.top)/viewZoom,width:b.width/viewZoom,height:b.height/viewZoom};}
function queueMaskPaint(){if(!maskPaintFrame)maskPaintFrame=requestAnimationFrame(()=>{maskPaintFrame=0;drawMaskOutline();});}
function drawMaskOutline(){
  effects.refresh();
  surface.refresh();
  const svg=$('maskOverlay'),canvas=$('maskTint'),selected=chosenMask(),hovered=hoverMask&&current()?.settings.masks?.find(m=>m.id===hoverMask.maskId),m=sceneHover||hovered||selected,img=$('preview');
  const hidden=effects.active()||tab!=='masks'||(!m&&!pendingMask)||img.hidden||before||!$('playback').hidden;
  svg.toggleAttribute('hidden',hidden);canvas.hidden=hidden;svg.replaceChildren();if(hidden)return;
  const b=maskBox();if(b.width<=0||b.height<=0)return;
  for(const el of [svg,canvas])Object.assign(el.style,{left:b.x+'px',top:b.y+'px',width:b.width+'px',height:b.height+'px'});
  svg.setAttribute('viewBox',`0 0 ${b.width} ${b.height}`);
  if(sceneHover){
    svg.style.pointerEvents='none';canvas.hidden=false;
    paintMaskTint(canvas,sceneHover,b);return;
  }
  const component=hovered?m.components[hoverMask.index??0]:chosenComponent();
  const shape=component?.shape,show=$('maskOutline').checked||!!hovered;
  svg.style.pointerEvents=pendingMask||shape?.kind==='brush'?'auto':'none';
  svg.style.cursor=pendingMask==='brush'||(!pendingMask&&shape?.kind==='brush')?'none':pendingMask?'crosshair':'default';
  canvas.hidden=!show||!shape||!m.visible||(hovered&&hoverMask.index!==null?!['radial','linear','brush','object'].includes(shape.kind):m.components.some(c=>!['radial','linear','brush','object'].includes(c.shape.kind)));
  if(!canvas.hidden)paintMaskTint(canvas,maskPreview(m,hovered?hoverMask.index:null),b);
  const element=(name,attrs,action)=>{
    const el=document.createElementNS('http://www.w3.org/2000/svg',name);for(const[k,v]of Object.entries(attrs))el.setAttribute(k,v);
    if(action){el.dataset.action=action;el.style.pointerEvents='all';el.style.cursor=action==='rotate'?rotateCursor:action==='center'?'move':resizeCursor(shape,b,action);const title=document.createElementNS(el.namespaceURI,'title');title.textContent=action==='rotate'?'Arrastrar para girar':action==='center'?'Arrastrar para mover':'Arrastrar para cambiar el tamaño';el.append(title);}
    svg.append(el);return el;
  };
  const pin=(x,y,action)=>element('circle',{cx:x,cy:y,r:6,fill:'#faf8f0',stroke:'#3f6551','stroke-width':2},action);
  const line=(a,z,action,dashed=false)=>{
    element('line',{x1:a.x,y1:a.y,x2:z.x,y2:z.y,stroke:'#163c2b','stroke-width':3,'stroke-opacity':.65,'pointer-events':'none'});
    element('line',{x1:a.x,y1:a.y,x2:z.x,y2:z.y,stroke:'#f5fff8','stroke-width':1,'stroke-dasharray':dashed?'5 4':'none','pointer-events':'none'});
    element('line',{x1:a.x,y1:a.y,x2:z.x,y2:z.y,stroke:'transparent','stroke-width':16},action);
  };
  const bounds=pendingMask==='frame'?(maskDrag?.drawingBox?boundsOf(maskDrag.samples):objectBox):isCorrection()?shape?.box:null;
  if(bounds){
    const [x,y,r,z]=bounds;
    element('rect',{x:x*b.width,y:y*b.height,width:(r-x)*b.width,height:(z-y)*b.height,fill:'none',stroke:'#e0fcd1','stroke-width':2,'stroke-dasharray':'6 3','pointer-events':'none'});
    if(maskDrag?.drawingBox)return;
  }
  if(isCorrection()&&shape?.kind==='object'){
    for(const p of shape.hint){
      const x=p.x*b.width,y=p.y*b.height;
      element('circle',{cx:x,cy:y,r:7,stroke:'white',fill:p.negative?'#9f3533':'#326345','pointer-events':'none'});
      element('path',{d:'M'+(x-4)+' '+y+'h8'+(p.negative?'':'m-4 -4v8'),stroke:'white','stroke-width':2,'pointer-events':'none'});
    }
  }
  if(maskDrag?.samples){
    element('polyline',{points:maskDrag.samples.map(p=>[p.x*b.width,p.y*b.height].join(',')).join(' '),fill:'none',stroke:'#c8efbc','stroke-width':6,'stroke-linecap':'round','stroke-linejoin':'round','pointer-events':'none'});
    return;
  }
  if(show&&shape?.kind==='radial'){
    const x=shape.center.x*b.width,y=shape.center.y*b.height,long=Math.max(b.width,b.height),rx=shape.rx*long,ry=shape.ry*long,a=shape.angle*Math.PI/180;
    const attrs={cx:x,cy:y,rx,ry,transform:`rotate(${shape.angle} ${x} ${y})`,fill:'none'};
    element('ellipse',{...attrs,stroke:'#163c2b','stroke-width':3,'stroke-opacity':.65,'pointer-events':'none'});
    element('ellipse',{...attrs,stroke:'#f5fff8','stroke-width':1,'pointer-events':'none'});
    element('ellipse',{...attrs,stroke:'transparent','stroke-width':16},'rotate');
    const f=1-Math.max(.01,shape.feather/100);element('ellipse',{...attrs,rx:rx*f,ry:ry*f,stroke:'#f5fff8','stroke-width':1,'stroke-dasharray':'4 5','stroke-opacity':.7,'pointer-events':'none'});
    for(const sign of [-1,1]){pin(x+sign*Math.cos(a)*rx,y+sign*Math.sin(a)*rx,'rx');pin(x-sign*Math.sin(a)*ry,y+sign*Math.cos(a)*ry,'ry');}pin(x,y,'center');
  }else if(show&&shape?.kind==='linear'){
    const {center,n,half}=linearGeometry(shape,b),t={x:-n.y,y:n.x},length=Math.hypot(b.width,b.height)*2;
    for(const k of [-1,0,1]){
      const c={x:center.x+n.x*half*k,y:center.y+n.y*half*k};
      line({x:c.x-t.x*length,y:c.y-t.y*length},{x:c.x+t.x*length,y:c.y+t.y*length},k===0?'rotate':'spread',k!==0);
    }pin(center.x,center.y,'center');
  }
  // Cursor is a separate group, updated without rasterizing the overlay on hover.
  const cursor=element('g',{id:'brushCursor','pointer-events':'none'});
  for(const [r,stroke]of [[1,'#163c2b'],[1,'#fff'],[.5,'#fff']]){
    const c=document.createElementNS(cursor.namespaceURI,'circle');c.setAttribute('r',r);c.setAttribute('fill','none');c.setAttribute('stroke',stroke);c.setAttribute('stroke-width',stroke==='#163c2b'?3:1);cursor.append(c);
  }
  const cross=document.createElementNS(cursor.namespaceURI,'path');cross.setAttribute('d','M-4 0H4M0-4V4');cross.setAttribute('stroke','#fff');cursor.append(cross);drawBrushCursor();
}
const rotateCursor='url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'32\' height=\'32\' viewBox=\'0 0 32 32\'%3E%3Cpath d=\'M7 17a9 9 0 1 1 15 6M7 17V9M7 17h8\' fill=\'none\' stroke=\'white\' stroke-width=\'5\'/%3E%3Cpath d=\'M7 17a9 9 0 1 1 15 6M7 17V9M7 17h8\' fill=\'none\' stroke=\'%232c5140\' stroke-width=\'2\'/%3E%3C/svg%3E") 16 16, crosshair';
function resizeCursor(shape,b,action){
  const angle=shape?.kind==='linear'?Math.atan2((shape.end.y-shape.start.y)*b.height,(shape.end.x-shape.start.x)*b.width)*180/Math.PI:(shape?.angle||0)+(action==='ry'?90:0);
  return ['ew-resize','nwse-resize','ns-resize','nesw-resize'][((Math.round(angle/45)%4)+4)%4];
}
function drawBrushCursor(){
  const c=$('brushCursor'),svg=$('maskOverlay');if(!c)return;
  const enabled=pendingMask==='brush'||(!pendingMask&&chosenComponent()?.shape.kind==='brush');
  c.style.display=enabled&&brushPointer?'':'none';if(!brushPointer)return;
  const b=svg.getBoundingClientRect(),x=(brushPointer.x-b.left)/viewZoom,y=(brushPointer.y-b.top)/viewZoom,r=brushSize*Math.max(b.width,b.height)/viewZoom;
  c.setAttribute('transform',`translate(${x} ${y})`);[...c.querySelectorAll('circle')].forEach((circle,i)=>circle.setAttribute('r',i===2?r*(1-brushFeather/100):r));
}
function paintMaskTint(canvas,m,b){
  const scale=Math.min(1,384/Math.max(b.width,b.height)),w=Math.max(1,Math.round(b.width*scale)),h=Math.max(1,Math.round(b.height*scale));
  const key=JSON.stringify([w,h,m.components,m.invert]);
  if(overlayCache.key===key&&canvas.width===w&&canvas.height===h)return;
  const context=canvas.getContext('2d');canvas.width=w;canvas.height=h;
  const image=context.createImageData(w,h),coverage=maskCoverage(m,{width:w,height:h},brushRasterCache);
  if(!coverage)return;
  for(let i=0;i<coverage.length;i++){const p=i*4;image.data[p]=104;image.data[p+1]=168;image.data[p+2]=125;image.data[p+3]=Math.round(coverage[i]*90);}

  context.putImageData(image,0,0);overlayCache={key};
}
$('maskOutline').onchange=drawMaskOutline;
new ResizeObserver(()=>{fitPreview();queueMaskPaint();}).observe($('imageWrap'));
$('preview').addEventListener('load',()=>{fitPreview();queueMaskPaint();});
const svg=$('maskOverlay');
function eventPoint(e){const b=svg.getBoundingClientRect();return {x:clamp(e.clientX-b.left,0,b.width),y:clamp(e.clientY-b.top,0,b.height)};}
let objectBox=null;
function boundsOf(samples){
  const a=samples[0],b=samples.at(-1);
  return [Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y)];
}
let selectingObject=false, objectEpoch=0, objectSource=null;
function isCorrection(){return pendingMask==='include'||pendingMask==='exclude';}
async function originalForObject(file){
  if(objectSource?.file===file)return objectSource.img;
  const img=new Image();
  img.src=await api.libraryPreview({id:file.id,detail:true});
  await img.decode();
  if(current()===file)objectSource={file,img};
  return img;
}
function objectInput(img){
    const canvas=document.createElement('canvas'),scale=1024/Math.max(img.naturalWidth,img.naturalHeight);
    const width=canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    const height=canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0,width,height);
    const rgba=new Uint8Array(ctx.getImageData(0,0,width,height).data.buffer);
    return {rgba,width,height};
}
async function detectSurfaceObject(file,samples){
  const img=await originalForObject(file);
  if(file!==current())return;
  const n=Math.min(samples.length,6);
  const points=Array.from({length:n},(_,i)=>samples[Math.round(i*(samples.length-1)/Math.max(1,n-1))]);
  const shape=await api.selectObject({...objectInput(img),points});
  if(file!==current()||busy||tab!=='effects')return;
  const mask=makeMask(structuredClone(shape));
  mask.name='Objeto '+mask.id;
  return mask;
}
async function finishObject(d,f){
  const preview=$('preview'),epoch=++objectEpoch,op=toolOperation,mode=pendingMask;
  const component=isCorrection()?chosenComponent():null;
  if(isCorrection()&&component?.shape.kind!=='object')return;
  const previous=component?.shape;
  if(previous?.hint.length>=32){toast('Se alcanzó el límite de puntos. Usá el pincel para continuar.');cancelMaskTool();return;}
  const target=op==='new'?null:chosenMask();
  if(!previewUrl||preview.src!==previewUrl||!preview.complete||!preview.naturalWidth){
    toast('Esperá a que cargue la fotografía.');return;
  }
  selectingObject=true;
  drawMasks();
  try{
    const img=await originalForObject(f);
    if(epoch!==objectEpoch||current()!==f||pendingMask!==mode)return;
    const {rgba,width,height}=objectInput(img);
    const box=previous?.box??(mode==='frame'?objectBox:undefined);
    const count=Math.min(6,d.samples.length);
    const inverted=component&&Boolean(chosenMask()?.invert)!==Boolean(component.invert);
    const points=previous?[...previous.hint,{...d.samples[0],negative:(mode==='exclude')!==!!inverted}]:Array.from({length:count},(_,i)=>d.samples[Math.round(i*(d.samples.length-1)/Math.max(1,count-1))]);
    if(box&&points.some(p=>p.x<box[0]||p.x>box[2]||p.y<box[1]||p.y>box[3])){
      toast('Marcá un punto dentro del recuadro.');return;
    }
    const shape=structuredClone(await api.selectObject({rgba,width,height,points,box,prior:previous?.raster}));
    if(epoch!==objectEpoch||current()!==f||tab!=='masks'||pendingMask!==mode||busy||
       (component&&(component!==chosenComponent()||component.shape!==previous))||
       op!==toolOperation||(target&&target!==chosenMask())||JSON.stringify(f.settings)!==JSON.stringify(d.before))return;
    pendingMask=null;toolOperation='new';$('maskType').value='';
    maskEdit(list=>{
      if(component){
        component.shape={...shape,softness:previous.softness??0};
      }else if(target){
        target.components.push({op,invert:false,shape});
        activeComponent=target.components.length-1;
      }else{
        const m=makeMask(shape);m.name='Objeto '+m.id;
        list.push(m);activeMaskId=m.id;activeComponent=0;
      }
    });
  }catch(error){
    if(epoch===objectEpoch&&current()===f)toast(error.message.includes('vacía')?'Probá con otro punto dentro del objeto.':'No se pudo seleccionar el objeto. Verificá la conexión para la descarga inicial.');
  }finally{selectingObject=false;drawMasks();}
}
svg.onpointerdown=e=>{
  if(e.button!==0||maskDrag||!current()||busy||before)return;
  const f=current(),b=svg.getBoundingClientRect(),from=eventPoint(e),old=structuredClone(f.settings),previous=activeMaskId;
  if(pendingMask==='object'||pendingMask==='frame'||isCorrection()){
    if(selectingObject||f.kind!=='photo')return;
    maskDrag={drawingBox:pendingMask==='frame'&&!objectBox,file:f.id,before:old,samples:[{x:from.x/b.width,y:from.y/b.height}]};
    svg.setPointerCapture(e.pointerId);e.preventDefault();return;
  }
  if(pendingMask){
    const shape=pendingMask==='brush'?{kind:'brush',strokes:[]}:createShape(pendingMask,from,{x:from.x+1,y:from.y+1},b);
    const target=toolOperation==='new'?null:chosenMask();
    if(target){if(target.components.length>=16)return;target.components.push({op:toolOperation,invert:false,shape});activeComponent=target.components.length-1;}
    else{if((f.settings.masks?.length||0)>=32)return;const m=makeMask(shape);f.settings.masks??=[];f.settings.masks.push(m);activeMaskId=m.id;activeComponent=0;}
  }
  const m=chosenMask(),shape=chosenComponent()?.shape,action=e.target.closest('[data-action]')?.dataset.action;
  if(!shape||(!pendingMask&&shape.kind!=='brush'&&!action))return;
  if(shape.kind==='brush'&&(shape.strokes.length>=128||shape.strokes.reduce((sum,s)=>sum+s.points.length,0)>=10000)){
    toast('Límite de pinceladas alcanzado. Creá otra máscara para continuar.');return;
  }
  maskDrag={file:f.id,before:old,previous,previousComponent:activeComponent,creating:pendingMask,from,action,original:structuredClone(shape),shape};
  if(shape.kind==='brush'){
    const stroke={points:[],size:brushSize,feather:brushFeather,flow:brushFlow,density:brushDensity,erase:brushErase,auto_mask:false};
    shape.strokes.push(stroke);maskDrag.stroke=stroke;
  }
  svg.setPointerCapture(e.pointerId);moveMask(e);e.preventDefault();
};
function moveMask(e){
  brushPointer={x:e.clientX,y:e.clientY};drawBrushCursor();
  if(!maskDrag||maskDrag.file!==current()?.id)return;
  const d=maskDrag,b=svg.getBoundingClientRect(),point=eventPoint(e);
  if(d.samples){
    if(isCorrection())return;
    const last=d.samples.at(-1);
    if(Math.hypot(point.x-last.x*b.width,point.y-last.y*b.height)>=4){
      d.samples.push({x:point.x/b.width,y:point.y/b.height});queueMaskPaint();
    }
    return;
  }
  d.distance=Math.hypot(point.x-d.from.x,point.y-d.from.y);
  if(d.stroke){
    const p={x:point.x/b.width,y:point.y/b.height},total=d.shape.strokes.reduce((sum,s)=>sum+s.points.length,0);
    if(total>=10000)return;
    const last=d.stroke.points.at(-1);if(last&&Math.hypot((last.x-p.x)*b.width,(last.y-p.y)*b.height)<1)return;d.stroke.points.push(p);
  }else{
    const next=d.creating?createShape(d.creating,d.from,point,b):transformShape(d.original,d.action,d.from,point,b);
    Object.assign(d.shape,next);
  }
  queueMaskPaint();
  if(!d.creating||d.creating==='brush'||d.distance>=4)schedulePreview(true);
}
svg.onpointermove=moveMask;
svg.onpointerenter=e=>{brushPointer={x:e.clientX,y:e.clientY};drawBrushCursor();};
svg.onpointerleave=()=>{brushPointer=null;drawBrushCursor();};
function endMask(cancel=false){
  if(!maskDrag)return;const d=maskDrag;maskDrag=null;
  const f=current();
  if(f?.id===d.file){
    if(d.samples){
      if(d.drawingBox){
        const bounds=boundsOf(d.samples);
        if(!cancel&&bounds[2]-bounds[0]>=.01&&bounds[3]-bounds[1]>=.01)objectBox=bounds;
        else if(!cancel)toast('Arrastrá para dibujar un recuadro más grande.');
        drawMasks();return;
      }
      if(!cancel&&(pendingMask==='object'||pendingMask==='frame'||isCorrection()))void finishObject(d,f);
      else drawMaskOutline();
      return;
    }
    const tooSmall=d.creating&&d.creating!=='brush'&&(d.distance||0)<4;
    if(cancel||tooSmall){f.settings=d.before;activeMaskId=d.previous;activeComponent=Math.min(activeComponent,(chosenMask()?.components.length||1)-1);schedulePreview();}
    else{pendingMask=null;toolOperation="new";$("maskType").value="";commitEdit(f,d.before);f.recipe=null;edited();}
  }
  drawMasks();
}
svg.onpointerup=()=>endMask();svg.onpointercancel=()=>endMask(true);svg.onlostpointercapture=()=>endMask(true);
svg.oncontextmenu=e=>e.preventDefault();
$('playback').addEventListener('play',()=>{pendingMask=null;drawMaskOutline();});

let removalIds = [];
function askRemoval(files) {
  if (busy || !files.length) return;
  removalIds = files.map(f => f.id);
  const single = files.length === 1;
  const all = files.length === state.files.length;
  $("removeFileName").textContent = single ? files[0].name :
    all ? `Todos los archivos (${files.length})` : `${files.length} archivos seleccionados`;
  $("removeNote").textContent = single
    ? "Se quitarán la foto y sus ajustes. El original seguirá en tu disco."
    : "Se quitarán los archivos y sus ajustes. Los originales seguirán en tu disco.";
  $("confirmRemoveFile").textContent = all && !single ? "Quitar todos" : "Quitar";
  $("removeFileDialog").showModal();
}
$("removeSelected").onclick = () => askRemoval(state.files.filter(f => f.selected));
$("removeAll").onclick = () => askRemoval(state.files);
$("cancelRemoveFile").onclick = () => $("removeFileDialog").close();
$("removeFileDialog").onclose = () => { removalIds = []; };
$("confirmRemoveFile").onclick = async () => {
  if (busy) return;
  const ids = new Set(removalIds);
  const removed = state.files.filter(f => ids.has(f.id));
  $("removeFileDialog").close();
  if (!removed.length) return;
  const wasActive = ids.has(state.activeId);
  const index = state.files.findIndex(f => f.id === state.activeId);
  const next = state.files.slice(index + 1).find(f => !ids.has(f.id));
  endMask(true);
  cancelMaskTool();
  stopPlayback();
  navigation.cancel();
  provisional.hidden = true;
  gpu.stop();
  displayedDraft = null;
  previewQueue.invalidate();
  clearTimeout(renderTimer);
  previewRevision++;
  busy = true;
  updateButtons();
  try {
    await api.removeFile(removed.map(f => f.id));
    for (const file of removed) {
      navigation.cache.delete(file);
      forgetFileHistory(file);
      syncSelection.delete(file.id);
    }
    pendingExport = [];
    state.files = state.files.filter(f => !ids.has(f.id));
    busy = false;
    if (wasActive) resetSyncSelection();
    if (!state.files.length) {
      state.activeId = null;
      clearEditor();
    } else if (wasActive) {
      activate((next || state.files.at(-1)).id);
    } else {
      drawFiles();
      schedulePreview();
    }
    saveSoon();
    toast(removed.length === 1 ? "Archivo quitado del proyecto." : `${removed.length} archivos quitados del proyecto.`);
  } catch (error) {
    busy = false;
    schedulePreview();
    message("No se pudo actualizar el proyecto", error.message);
  } finally {
    busy = false;
    updateButtons();
    drawRecipes();
  }
};

let previewAspect=null;
function fitPreview(){
  const wrap=$('imageWrap'),size=fittedPreview(wrap.clientWidth,wrap.clientHeight,previewAspect);
  if(!size)return;
  $('preview').style.width=size.width+'px';$('preview').style.height=size.height+'px';
}
let viewZoom=1,viewPan={x:0,y:0};
function applyZoom(){
  $('imageWrap').style.transform=`translate(${viewPan.x}px, ${viewPan.y}px) scale(${viewZoom})`;
  $('zoomReset').setAttribute('aria-pressed', String(viewZoom === actualZoom()));$('photoArea').classList.toggle('zoomed',viewZoom>1);queueMaskPaint();
}
function resetZoom(){viewZoom=1;viewPan={x:0,y:0};applyZoom();}
function actualZoom() {
  const width = $("preview").clientWidth;
  return width && current()?.width ? clamp(current().width / width, 1, 8) : 1;
}
function centerZoom(next) {
  if (!current() || busy) return;
  viewZoom = clamp(next, 1, 8);
  viewPan = { x: 0, y: 0 };
  applyZoom();
}
$("zoomFit").onclick = resetZoom;
$("zoomReset").onclick = () => centerZoom(actualZoom());
$("zoomOut").onclick = () => centerZoom(viewZoom / 1.25);
$("zoomIn").onclick = () => centerZoom(viewZoom * 1.25);
$('imageWrap').parentElement.addEventListener('wheel',e=>{
  if(!e.ctrlKey)return;e.preventDefault();
  if(!current()||maskDrag||busy)return;
  const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?300:1);
  const next=clamp(viewZoom*Math.exp(-delta*.002),1,8);if(next===viewZoom)return;
  const b=$('imageWrap').getBoundingClientRect(),ratio=next/viewZoom;
  viewPan.x+=(e.clientX-(b.left+b.width/2))*(1-ratio);viewPan.y+=(e.clientY-(b.top+b.height/2))*(1-ratio);
  viewZoom=next;if(viewZoom===1)viewPan={x:0,y:0};applyZoom();
},{passive:false});
let photoPan=null, panSpace=false;
const photoArea=$('photoArea');
window.addEventListener('keydown',e=>{if(e.code==='Space'&&!e.target.closest('input,textarea,select,button,summary,dialog')){panSpace=true;if(viewZoom>1)e.preventDefault();}});
window.addEventListener('keyup',e=>{if(e.code==='Space')panSpace=false;});
window.addEventListener('blur',()=>{panSpace=false;photoPan=null;photoArea.classList.remove('panning');});
photoArea.addEventListener('pointerdown',e=>{
  if(e.button!==0||viewZoom<=1||busy||!current()||!e.target.closest('#imageWrap'))return;
  const hasTool=tab==='masks'||surface.active()||effects.active()||(tab==='effects'&&current().settings.lightLeak>0);
  if(hasTool&&!panSpace)return;
  photoPan={id:e.pointerId,x:e.clientX,y:e.clientY,pan:{...viewPan}};
  photoArea.setPointerCapture(e.pointerId);photoArea.classList.add('panning');
  e.preventDefault();e.stopImmediatePropagation();
},true);
photoArea.addEventListener('pointermove',e=>{
  if(!photoPan||e.pointerId!==photoPan.id)return;
  viewPan=panPreview(photoPan.pan,e.clientX-photoPan.x,e.clientY-photoPan.y,$('preview').clientWidth,$('preview').clientHeight,viewZoom,photoArea.clientWidth,photoArea.clientHeight);
  applyZoom();e.preventDefault();e.stopImmediatePropagation();
},true);
function endPhotoPan(e){
  if(!photoPan||e.pointerId!==photoPan.id)return;
  photoPan=null;photoArea.classList.remove('panning');
  if(photoArea.hasPointerCapture(e.pointerId))photoArea.releasePointerCapture(e.pointerId);
  e.stopImmediatePropagation();
}
for(const event of ['pointerup','pointercancel','lostpointercapture'])photoArea.addEventListener(event,endPhotoPan,true);
$('preview').title='Ctrl + rueda: zoom. Arrastrá para mover. Con una herramienta activa, mantené Espacio.';
let panelState={filters:false,files:true,inspector:true};
try{const saved=JSON.parse(localStorage.getItem('filmlab.workspace.panels'));if(saved)panelState={filters:saved.filters===true,files:saved.files===true,inspector:saved.inspector!==false};}catch{}
function drawWorkspace(){
  $('workspace').classList.toggle('filters-open',panelState.filters);$('filtersPanel').hidden=!panelState.filters;$('filesPanel').hidden=!panelState.files;
  $("workspace").classList.toggle("inspector-closed", !panelState.inspector);
  $("toggleInspector").setAttribute("aria-expanded", String(panelState.inspector));
  $("toggleInspector").setAttribute("aria-label", panelState.inspector ? "Ocultar herramientas" : "Mostrar herramientas");
  recipePreviews.setEnabled(panelState.filters);
  $('toggleFilters').setAttribute('aria-expanded',String(panelState.filters));$('toggleFilters').title=panelState.filters?'Ocultar filtros':'Mostrar filtros';
  $('toggleFilters').setAttribute('aria-label',$('toggleFilters').title);
  for (const id of ['toggleFiles']) $(id).setAttribute('aria-expanded',String(panelState.files));
  requestAnimationFrame(() => { fitPreview(); queueMaskPaint(); });
}
for(const [id,key]of [['toggleFilters','filters'],['toggleFiles','files'],['toggleInspector','inspector']])$(id).onclick=()=>{if(libraryOpen())showEditor();panelState[key]=!panelState[key];drawWorkspace();try{localStorage.setItem('filmlab.workspace.panels',JSON.stringify(panelState));}catch{}};
const libraryOpen = () => !$("library").hidden;
function showLibrary() {
  if (busy) return;
  detailInspector.close();
  endMask(true);
  endBefore();
  stopPlayback();
  previewRevision++;
  navigation.cancel();
  provisional.hidden = true;
  gpu.stop();
  displayedDraft = null;
  previewQueue.invalidate();
  clearTimeout(renderTimer);
  recipePreviews.pause();
  $("workspace").hidden = true;
  $("navLibrary").classList.add("active");
  $("navLibrary").setAttribute("aria-pressed", "true");
  document.querySelectorAll(".workspace-nav [data-tab]").forEach(button => {
    button.classList.remove("active");
    button.setAttribute("aria-pressed", "false");
  });
  library.open();
}
function showEditor(refresh = true) {
  if (!libraryOpen()) return;
  library.close();
  $("workspace").hidden = false;
  $("navLibrary").classList.remove("active");
  $("navLibrary").setAttribute("aria-pressed", "false");
  document.querySelectorAll(".workspace-nav [data-tab]").forEach(button => {
    const selected = button.dataset.tab === (tab === "masks" ? "edit" : tab);
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  if (refresh) schedulePreview();
}
const library = mountLibrary({
  $, state, api, isBusy: () => busy, enter: showLibrary, leave: showEditor,
  save() {
    saveSoon();
    drawExportActions();
  },
  reveal(id) {
    showEditor(false);
    selectWorkspaceTab("edit");
    activate(id);
    document.querySelector('.workspace-nav [data-tab="edit"]').focus();
  },
});
const editVersions = mountEditVersions({
  $, current, isBusy: () => busy,
  prepare() {
    endMask(true);
    pendingMask = null;
    toolOperation = "new";
    $("maskType").value = "";
    if (gesture && gesture.id === current()?.id) {
      commitEdit(current(), gesture.before);
      gesture = null;
    }
  },
  saved: saveSoon,
  restored: refreshSyncedFiles,
  notify: toast,
});
const detailInspector = mountDetailInspector({
  $, current, api, time: () => 0, isBusy: () => busy,
  available: () => tab === "edit" && !libraryOpen(),
  prepare() { stopPlayback(); endMask(true); pendingMask = null; toolOperation = "new"; $("maskType").value = ""; },
});
drawWorkspace();
// Install tools before boot draws their initial state.
boot();
