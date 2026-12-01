import { contextBridge, ipcRenderer } from 'electron';
import type { PetWindowAPI, PetWindowState } from '../shared/pet';

const api: PetWindowAPI = {
  ready: () => ipcRenderer.invoke('lectern-pet:ready'),
  onState: callback => {
    const listener = (_: Electron.IpcRendererEvent, state: PetWindowState) => callback(state);
    ipcRenderer.on('lectern-pet:state', listener);
    return () => ipcRenderer.removeListener('lectern-pet:state', listener);
  },
  layout: size => ipcRenderer.invoke('lectern-pet:layout', size),
  dragStart: point => ipcRenderer.invoke('lectern-pet:dragStart', point),
  dragMove: point => ipcRenderer.invoke('lectern-pet:dragMove', point),
  dragEnd: () => ipcRenderer.invoke('lectern-pet:dragEnd'),
  open: target => ipcRenderer.invoke('lectern-pet:open', target),
  showMain: () => ipcRenderer.invoke('lectern-pet:showMain'),
  contextMenu: () => ipcRenderer.invoke('lectern-pet:contextMenu'),
};

contextBridge.exposeInMainWorld('pet', api);
