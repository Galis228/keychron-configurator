'use strict';
const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('appApi', {
  listDefinitions: () => ipcRenderer.invoke('defs:list'),
  version: () => ipcRenderer.invoke('app:version'),
  gpuEnabled: () => ipcRenderer.invoke('gpu:get'),
  setGpu: (on) => ipcRenderer.invoke('gpu:set', on),
  setZoom: (factor) => webFrame.setZoomFactor(factor),
  setThrottle: (on) => ipcRenderer.send('bg:throttle', on),
  latestFirmware: (vpid) => ipcRenderer.invoke('fw:latest', vpid),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, s) => cb(s)),
  onPickDevice: (cb) => ipcRenderer.on('hid:pick', (_e, req) =>
    cb(req.devices, (deviceId) => ipcRenderer.send(req.id, deviceId))),
});
