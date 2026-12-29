import {readFileSync as read,writeFileSync as write,mkdirSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import meta from '../package.json' with {type:'json'};
const {version}=meta;
mkdirSync('dist',{recursive:true});
const folder=mkdtempSync(join(tmpdir(),'adhub-extension-'));
try{
  for(const name of ['manifest.json','popup.html','popup.js','worker.js'])copyFileSync('chrome/'+name,join(folder,name));
  if(JSON.parse(read(join(folder,'manifest.json'))).version!==version)throw Error('Chrome version mismatch');
  write(join(folder,'local-report.js'),read('runner/local-report.cjs','utf8').split('module.exports=')[0]);
  copyFileSync('chrome/home.css',join(folder,'home.css'));
  const zip=resolve('dist/AdHub-Chrome-'+version+'.zip');
  rmSync(zip,{force:true});
  execFileSync('zip',['-q',zip,'manifest.json','worker.js','popup.js','popup.html','local-report.js','home.css'],{cwd:folder});
}finally{rmSync(folder,{recursive:true,force:true})}
