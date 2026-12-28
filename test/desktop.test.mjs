import test from 'node:test';
import assert from 'node:assert/strict';
import {sites,workspace,official,report} from '../desktop/guard.cjs';

test('desktop pins the workspace origin and confines the official login window',()=>{
  assert.equal(workspace('https://ads.example/#data'),'https://ads.example');
  assert.equal(workspace('http://127.0.0.1:8787/'),'http://127.0.0.1:8787');
  for(const u of ['http://ads.example','https://user@ads.example','file:///tmp/x','javascript:1','https://ads.example/other'])
    assert.equal(workspace(u),'');
  assert.ok(official('https://ad.oceanengine.com/'));
  assert.equal(sites.local,'https://business.oceanengine.com/login?appKey=10168');
  assert.ok(official(sites.local));
  assert.ok(official('https://localads.chengzijianzhan.cn/dashboard'));
  for(const host of ['evil.chengzijianzhan.cn','localads.chengzijianzhan.cn.example.org','localads.chengzijianzhan.cn:9999'])
    assert.ok(!official('https://'+host+'/'));
  assert.ok(official('https://life.douyin.com/'));
  for(const u of ['https://oceanengine.com.evil.test','https://baddouyin.com','https://a@douyin.com','http://douyin.com','file:///etc/hosts'])
    assert.equal(official(u),false);
  assert.ok(report('计划.XLSX',12*1024*1024));
  assert.ok(!report('计划.xlsx.exe',10)&&!report('a.csv',0)&&!report('a.tsv',12*1024*1024+1));
});
