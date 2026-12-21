const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld(
  "filmLab",
  Object.freeze({
    cancelScene: () => ipcRenderer.send("cancel-scene"),
    onSceneProgress: fn => {
      const cb=(_,data)=>fn(data);
      ipcRenderer.on("scene-progress",cb);
      return ()=>ipcRenderer.removeListener("scene-progress",cb);
    },
    detectScene: payload => ipcRenderer.invoke("detect-scene", payload),
    selectObject: payload => ipcRenderer.invoke("select-object", payload),
    recordPreviewMetrics: payload => ipcRenderer.invoke("preview-metrics", payload),
    savePreviewDiagnostics: () => ipcRenderer.invoke("save-preview-diagnostics"),
    openRecipeSource: id => ipcRenderer.invoke("open-recipe-source",id),
    googleChooseFolder: () => ipcRenderer.invoke("google-choose-folder"),
    googleSettings: () => ipcRenderer.invoke("google-settings"),
    googleDisconnect: () => ipcRenderer.invoke("google-disconnect"),
    googleImport: connectOnly => ipcRenderer.invoke("google-import", connectOnly),
    googleCancel: () => ipcRenderer.invoke("google-cancel"),
    removeFile: id => ipcRenderer.invoke("remove-file", id),
    onGoogleStatus: fn => {const cb=(_,text)=>fn(text);ipcRenderer.on("google-status",cb);return ()=>ipcRenderer.removeListener("google-status",cb);},
    boot: () => ipcRenderer.invoke("boot"),
    saveDiagnostics: () => ipcRenderer.invoke("save-diagnostics"),
    importFiles: () => ipcRenderer.invoke("import"),
    releaseDetail: payload => ipcRenderer.invoke("detail-release", payload),
    detailPreview: payload => ipcRenderer.invoke("detail-preview", payload),
    navigationPreview: payload => ipcRenderer.invoke("navigation-preview", payload),
    libraryPreview: payload => ipcRenderer.invoke("library-preview", payload),
    recipePreview: payload => ipcRenderer.invoke("recipe-preview", payload),
    preview: (payload) => ipcRenderer.invoke("preview", payload),
    exportFiles: (payload) => ipcRenderer.invoke("export", payload),
    save: (payload) => ipcRenderer.invoke("save", payload),
    openProject: () => ipcRenderer.invoke("open-project"),
    recover: () => ipcRenderer.invoke("recover"),
    autosave: (payload) => ipcRenderer.invoke("autosave", payload),
    newProject: () => ipcRenderer.invoke("new-project"),
    relink: (id) => ipcRenderer.invoke("relink", id),
    closeReady: () => ipcRenderer.invoke("close-ready"),
    cancel: () => ipcRenderer.send("cancel"),
    onProgress: (fn) => {
      const cb = (_, data) => fn(data);
      ipcRenderer.on("progress", cb);
      return () => ipcRenderer.removeListener("progress", cb);
    },
  }),
);
