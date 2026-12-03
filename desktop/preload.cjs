'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studio', Object.freeze({
  invoke(action, payload) {
    return ipcRenderer.invoke('studio:invoke', action, payload);
  }
}));
