const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("audioHost", {
  sendAudio: ({ track, startMs, endMs, pcm }) => ipcRenderer.invoke("meeting:audio", {
    track, startMs, endMs, pcm: new Uint8Array(pcm).slice()
  }),
  notify: (event) => ipcRenderer.send("meeting:audio-capture-state", event)
});
