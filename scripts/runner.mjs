import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {version} from '../src/domain.mjs';
const mac=process.platform==='darwin';
if(mac?process.arch!=='arm64':process.platform!=='win32'||process.arch!=='x64')throw Error('Unsupported runner');
const run=(cmd,args,options={})=>execFileSync(cmd,args,{stdio:'inherit',timeout:270000,...options});
const go=(...args)=>run('go',args,{cwd:'runner'});
const payload=readFileSync('desktop/local-report.cjs','utf8').split('module.exports=')[0];
writeFileSync('runner/local-report.js',payload);
const fixture=readFileSync('desktop/main.cjs','utf8').split('return new Response(`<!doctype html><body>')[1].split('</script></body>`')[0];
writeFileSync('runner/fixture.html','<!doctype html><body>'+fixture+'</script></body>');
go('mod','tidy');
go('mod','verify');
go('test','-v','-timeout','120s','.');
const name='AdHub-Runner-'+version;
const root='dist/AdHub Runner.app';
const exe=mac?root+'/Contents/MacOS/AdHubRunner':'dist/'+name+'-win32-x64.exe';
mkdirSync(mac?root+'/Contents/MacOS':'dist',{recursive:true});
go('build','-trimpath','-ldflags=-s -w -X main.version='+version+(mac?'':' -H=windowsgui'),'-o',resolve(exe),'.');
if(mac){
  mkdirSync(root+'/Contents/Resources',{recursive:true});
  copyFileSync('dist/icon.icns',root+'/Contents/Resources/AppIcon.icns');
  writeFileSync(root+'/Contents/Info.plist',`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>AdHub Runner</string>
<key>CFBundleIdentifier</key><string>pet.tmd.ad.runner</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleExecutable</key><string>AdHubRunner</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>LSUIElement</key><true/>
</dict></plist>`);
  run('plutil',['-lint',root+'/Contents/Info.plist']);
  run('codesign',['--force','--sign','-',root]);
  run('codesign',['--verify','--strict',root]);
  run('ditto',['-c','-k','--keepParent',root,'dist/'+name+'-darwin-arm64.zip']);
}
run('go',['test','-count=1','-v','-run','^TestPackageUpdate$','.'],{cwd:'runner',env:{...process.env,ADHUB_PACKAGE:resolve(mac?'dist/'+name+'-darwin-arm64.zip':exe),ADHUB_VERSION:version}});
run(resolve(exe),['--self-test' ,version]);
run(resolve(exe),['--daily'],{env:{...process.env,APPDATA:resolve('dist/test-appdata'),HOME:resolve('dist/test-home')}});
console.log('Runner executable size',statSync(exe).size);
