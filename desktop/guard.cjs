'use strict';
const sites={ad:'https://ad.oceanengine.com/',local:'https://business.oceanengine.com/login?appKey=10168'};
function workspace(value){
  try{
    const u=new URL(value);
    if(u.username||u.password||u.pathname!=='/'||u.search)return '';
    if(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))return u.origin;
  }catch{}
  return '';
}
function official(value){
  try{
    const u=new URL(value);
    return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&
      (u.hostname==='localads.chengzijianzhan.cn'||['oceanengine.com','douyin.com','bytedance.com','jinritemai.com','toutiao.com'].some(d=>u.hostname===d||u.hostname.endsWith('.'+d)));
  }catch{return false}
}
function report(name,size){
  return /\.(csv|tsv|xlsx)$/i.test(name)&&size>0&&size<=12*1024*1024;
}
function schedule(value){
  if(!value||typeof value.clock!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.clock)||
    ![0,15,30,60,120,180,240,360,480,720].includes(value.minutes)||typeof value.preview!=='boolean')return null;
  return {clock:value.clock,minutes:value.minutes,preview:value.preview};
}
function due(task,now){
  const {clock,minutes}=schedule(task.timing)||{clock:'08:00',minutes:0};
  const [h,m]=clock.split(':').map(Number);
  const anchor=(h*60+m-480)*60000,period=(minutes||1440)*60000;
  const slot=anchor+Math.floor((now-anchor)/period)*period;
  const today=Math.floor((now+28800000)/86400000)*86400000-28800000;
  return slot>=today&&slot>(task.lastSuccess||0)&&now>=(task.retry||0);
}
module.exports={sites,workspace,official,report,schedule,due};
