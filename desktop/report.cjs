// Only the individual preview window can claim its user-approved report once.
const {ipcRenderer,contextBridge}=require('electron');
if(process.isMainFrame)contextBridge.exposeInMainWorld('adhubDesktop',{
  claim:()=>ipcRenderer.invoke('report:claim')
});
