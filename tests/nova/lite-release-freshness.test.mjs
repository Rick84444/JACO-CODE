import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const workflow=fs.readFileSync(new URL('../../.github/workflows/lite-release.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const step=name=>{
 const start=workflow.indexOf('      - name: '+name+'\n');
 assert.ok(start>=0,name);
 const end=workflow.indexOf('\n      - name:',start+1);
 return workflow.slice(start,end<0?undefined:end);
};
const run=name=>{
 const lines=step(name).split('\n'),start=lines.indexOf('        run: |');
 assert.ok(start>=0,name);
 return lines.slice(start+1).filter(line=>line.startsWith('          ')).map(line=>line.slice(10)).join('\n');
};
const initial='Check main freshness before any public release mutation';
const create='Publish the archives as a GitHub release';
const final='Refuse to publish a superseded main revision';
const sha='a'.repeat(40), stale='b'.repeat(40);
const gitBash=process.platform==='win32'?path.join(process.env.ProgramFiles||'C:\\Program Files','Git','bin','bash.exe'):'bash';
function fixture(t,main=sha) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lite-freshness-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.mkdirSync(path.join(dir,'site/jacocode.com/public/download'),{recursive:true});
 fs.mkdirSync(path.join(dir,'release-assets'));
 const manifest=JSON.stringify({version:'1.2.3',files:{shared:{file:'jaco-lite.zip',sha256:'f'.repeat(64)}}});
 fs.writeFileSync(path.join(dir,'site/jacocode.com/public/download/latest.json'),manifest);
 fs.writeFileSync(path.join(dir,'release-assets/jaco-lite-1.2.3.zip'),'fixture');
 const mock=String.raw`
git() {
  test "$1 $2 $3" = "ls-remote origin refs/heads/main" || return 99
  if [ -n "$MOCK_MAIN" ]; then printf '%s\trefs/heads/main\n' "$MOCK_MAIN"; fi
}
gh() {
  case "$1 $2" in
    "release view") return 1 ;;
    "release create") printf '%s\n' "$*" >> gh-create-receipt; return 0 ;;
    *) return 99 ;;
  esac
}
`;
 const execute=(name,remote=main)=>spawnSync(gitBash,['-e','-o','pipefail','-c',mock+'\n'+run(name)],{
  cwd:dir,encoding:'utf8',env:{...process.env,GITHUB_SHA:sha,GITHUB_OUTPUT:'freshness-output',RUNNER_TEMP:'.',LITE_VERSION:'1.2.3',MOCK_MAIN:remote}
 });
 return {execute,output:()=>fs.readFileSync(path.join(dir,'freshness-output'),'utf8'),created:()=>fs.existsSync(path.join(dir,'gh-create-receipt')),receipt:()=>fs.readFileSync(path.join(dir,'gh-create-receipt'),'utf8')};
}
test('initial freshness runs before release reuse or creation; post-publication gate still protects Worker',()=>{
 const reuse='Reuse the archives of an already published release', deploy='Publish existing jacocode.com Worker';
 assert.ok(workflow.indexOf('      - name: '+initial)<workflow.indexOf('      - name: '+reuse));
 assert.ok(workflow.indexOf('      - name: '+reuse)<workflow.indexOf('      - name: '+create));
 assert.match(step(reuse),/if: steps\.prepublish_freshness\.outputs\.publish == 'true'/);
 assert.match(step(create),/if: steps\.prepublish_freshness\.outputs\.publish == 'true' && steps\.reuse\.outputs\.reuse != 'true'/);
 assert.match(step(final),/if: steps\.prepublish_freshness\.outputs\.publish == 'true'/);
 assert.match(step(deploy),/if: steps\.freshness\.outputs\.publish == 'true'/);
 assert.match(step('Verify the public site matches what was published'),/if: steps\.freshness\.outputs\.publish == 'true'/);
 assert.match(workflow,/needs: \[verified-lite, pixel-arm64-smoke, windows-lite-smoke\]/);
 assert.match(workflow,/needs\.verified-lite\.outputs\.auto_publish == 'true'/);
});
test('superseded revision initial check says publish=false, no release create occurs',t=>{
 const f=fixture(t,stale), result=f.execute(initial);
 assert.equal(result.status,0,result.stderr);
 assert.match(f.output(),/publish=false/);
 assert.equal(f.created(),false);
});
test('main changed after initial green check: actual create block refuses any public release creation',t=>{
 const f=fixture(t), first=f.execute(initial);
 assert.equal(first.status,0,first.stderr);assert.match(f.output(),/publish=true/);
 const result=f.execute(create,stale);
 assert.notEqual(result.status,0);
 assert.match(result.stdout+' '+result.stderr,/superseded/i);
 assert.equal(f.created(),false);
});
test('missing current main fails closed in actual create block',t=>{
 const f=fixture(t), result=f.execute(create,'');
 assert.notEqual(result.status,0);
 assert.equal(f.created(),false);
});
test('current verified revision reaches existing create command with exact SHA and never makes Lite latest',t=>{
 const f=fixture(t), r=f.execute(initial);
 assert.equal(r.status,0,r.stderr);assert.match(f.output(),/publish=true/);
 const result=f.execute(create);
 assert.equal(result.status,0,result.stderr);
 assert.equal(f.created(),true);
 assert.match(f.receipt(),/release create lite-v1\.2\.3/);
 assert.ok(f.receipt().includes('--target '+sha));
 assert.ok(f.receipt().includes('--latest=false'));
});
