const {ipcRenderer,contextBridge}=require('electron');
contextBridge.exposeInMainWorld('launcher',{
  task:(op,origin,account)=>ipcRenderer.invoke('home:task',op,origin,account),
  read:()=>ipcRenderer.invoke('home:read'),
  run:(op,origin,profile)=>ipcRenderer.invoke('home:run',op,origin,profile)
});
