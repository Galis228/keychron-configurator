'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('appApi', {
  listDefinitions: () => ipcRenderer.invoke('defs:list'),
  version: () => ipcRenderer.invoke('app:version'),
  latestFirmware: (vpid) => ipcRenderer.invoke('fw:latest', vpid),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, s) => cb(s)),
  onPickDevice: (cb) => ipcRenderer.on('hid:pick', (_e, req) =>
    cb(req.devices, (deviceId) => ipcRenderer.send(req.id, deviceId))),
});
