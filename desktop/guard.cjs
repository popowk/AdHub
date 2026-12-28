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
module.exports={sites,workspace,official,report};
