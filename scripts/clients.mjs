import {readFileSync as read,writeFileSync as write,mkdirSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {files,verify,hash} from '../desktop/hot.cjs';
import meta from '../package.json' with {type:'json'};
const {version}=meta;
mkdirSync('dist',{recursive:true});
const payload=Object.fromEntries(files.map(n=>[n,read(n==='mark.svg'?'public/mark.svg':'desktop/'+n,'utf8')]));
const bytes=Buffer.from(JSON.stringify({runtime:1,version,files:payload}));
verify(bytes,{version,sha:hash(bytes)});
write('dist/AdHub-Desktop-'+version+'-hot.json',bytes);
const folder=mkdtempSync(join(tmpdir(),'adhub-extension-'));
try{
  for(const name of ['manifest.json','popup.html','popup.js','worker.js'])copyFileSync('chrome/'+name,join(folder,name));
  if(JSON.parse(read(join(folder,'manifest.json'))).version!==version)throw Error('Chrome version mismatch');
  write(join(folder,'local-report.js'),payload['local-report.cjs'].split('module.exports=')[0]);
  write(join(folder,'home.css'),payload['home.css']);
  const zip=resolve('dist/AdHub-Chrome-'+version+'.zip');
  rmSync(zip,{force:true});
  execFileSync('zip',['-q',zip,'manifest.json','worker.js','popup.js','popup.html','local-report.js','home.css'],{cwd:folder});
}finally{rmSync(folder,{recursive:true,force:true})}
