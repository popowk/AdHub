import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { root } from '../runtime.mjs';
import meta from '../package.json' with {type:'json'};

export const version=meta.version.replace(/\d+$/,n=>String(+n+1));
export const sha='a'.repeat(40);
export function fixture({broken=false,badHash=false,unsafe=false,failed=false,changedLauncher=false,changedEngine=false}={}){
  const files=new Map();
  for(const name of ['app.js','server.mjs','runtime.mjs','mcp.mjs','package.json',...['src','public'].flatMap(folder=>
    readdirSync(join(root,folder)).filter(v=>!v.startsWith('.')).map(v=>folder+'/'+v))]){
    files.set(name,readFileSync(join(root,name)));
  }
  files.set('package.json',Buffer.from(JSON.stringify({...meta,version,...changedEngine?{engines:{node:'27.x'}}:{}})));
  if(broken)files.set('src/web.mjs',Buffer.from('invalid javascript source'));
  if(changedLauncher)files.set('server.mjs',Buffer.from('changed'));
  const tree=Array.from(files,([path,b])=>({path,mode:'100644',type:'blob',size:b.length,
    sha:createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')}));
  if(badHash)tree.find(x=>x.path==='src/store.mjs').sha='b'.repeat(40);
  if(unsafe)tree.find(x=>x.path==='src/web.mjs').mode='120000';
  return async(url,options)=>{
    if(options.redirect!=='error')throw Error('unexpected redirect mode');
    const u=new URL(url);
    if(u.origin==='https://api.github.com'){
      if(u.pathname==='/repos/popowk/AdHub/actions/runs')return Response.json({workflow_runs:[
        {path:'.github/workflows/check.yml',head_sha:sha,head_repository:{full_name:'popowk/AdHub'},head_branch:'main',event:'push',conclusion:failed?'failure':'success'}
      ]});
      if(u.pathname==='/repos/popowk/AdHub/git/trees/'+sha)return Response.json({tree});
    }
    const prefix='https://raw.githubusercontent.com/popowk/AdHub/'+sha+'/';
    if(u.href.startsWith(prefix)&&files.has(u.href.slice(prefix.length)))return new Response(files.get(u.href.slice(prefix.length)));
    throw Error('no external connections during tests');
  };
}
