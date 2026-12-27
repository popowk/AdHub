import test from 'node:test';
import assert from 'node:assert/strict';
import {workspace,official,report} from '../desktop/guard.cjs';

test('desktop pins the workspace origin and confines the official login window',()=>{
  assert.equal(workspace('https://ads.example/#data'),'https://ads.example');
  assert.equal(workspace('http://127.0.0.1:8787/'),'http://127.0.0.1:8787');
  for(const u of ['http://ads.example','https://user@ads.example','file:///tmp/x','javascript:1','https://ads.example/other'])
    assert.equal(workspace(u),'');
  assert.ok(official('https://ad.oceanengine.com/'));
  assert.ok(official('https://life.douyin.com/'));
  for(const u of ['https://oceanengine.com.evil.test','https://baddouyin.com','https://a@douyin.com','http://douyin.com','file:///etc/hosts'])
    assert.equal(official(u),false);
  assert.ok(report('计划.XLSX',12*1024*1024));
  assert.ok(!report('计划.xlsx.exe',10)&&!report('a.csv',0)&&!report('a.tsv',12*1024*1024+1));
});
