const {ipcRenderer,contextBridge}=require('electron');
contextBridge.exposeInMainWorld('launcher',{
  read:()=>ipcRenderer.invoke('home:read'),
  run:(op,origin,profile)=>ipcRenderer.invoke('home:run',op,origin,profile)
});
