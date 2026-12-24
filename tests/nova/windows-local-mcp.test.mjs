import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWindowsLocalIdentityReader, WINDOWS_LOCAL_IDENTITY_URL } from '../../runtime/gateway/src/windows-local-identity.mjs';

const release = {schema:'jaco.full-release/v1',version:'0.23.1',sourceCommit:'a'.repeat(40)};
const identity = {success:true,version:release.version,sourceCommit:release.sourceCommit,primaryPort:3000};
const json = value => new Response(JSON.stringify(value), {headers:{'content-type':'application/json'}});
const read = file => readFileSync(new URL(file,import.meta.url),'utf8');

test('local MCP identity uses only the fixed loopback endpoint and does not send or return secrets', async () => {
  const request = createWindowsLocalIdentityReader(release, async (url, options) => {
    assert.equal(url, WINDOWS_LOCAL_IDENTITY_URL);
    assert.deepEqual(options.headers, {accept:'application/json'});
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    return json({...identity,privateField:'excluded',sourcePath:'excluded'});
  });
  const result=await request();
  assert.equal(result.sourceCommit, release.sourceCommit);
  assert.equal(result.transport, 'local-stdio');
  assert.match(result.observedAt,/Z$/);
  assert.deepEqual(Object.keys(result).sort(), ['observedAt','primaryPort','product','sourceCommit','success','transport','version']);
});

test('wrong build, port and missing release fail closed; offline and oversized content do not echo private details', async () => {
  for (const data of [{...identity,sourceCommit:'b'.repeat(40)},{...identity,primaryPort:3001},{...identity,version:'0.23.2'},{}])
    await assert.rejects(createWindowsLocalIdentityReader(release,async()=>json(data)), /JACO_LOCAL_RUNTIME_BUILD_MISMATCH/);
  await assert.rejects(createWindowsLocalIdentityReader(release,async()=>json({detail:'x'.repeat(17_000)})), /^Error: JACO_LOCAL_RUNTIME_UNAVAILABLE$/);
  await assert.rejects(createWindowsLocalIdentityReader(release,async()=>{throw Error('private detail');}), /^Error: JACO_LOCAL_RUNTIME_UNAVAILABLE$/);
  assert.throws(()=>createWindowsLocalIdentityReader({...release,sourceCommit:null}),/JACO_INSTALLED_RELEASE_INVALID/);
});

test('the installed manifests declare only local stdio and resolve bundled Node from the installer', () => {
  const root='../../windows/product/';
  const portable=JSON.parse(read(root+'local-mcp-plugin/mcp.json')).mcpServers;
  const legacy=JSON.parse(read(root+'local-mcp-plugin/.mcp.json')).mcpServers;
  const manifest=JSON.parse(read(root+'local-mcp-plugin/plugin.json'));
  assert.equal(manifest.extensions['com.openai'].requires_local_executor,true);
  assert.deepEqual(Object.keys(portable),['jaco-local']);
  assert.deepEqual(portable['jaco-local'],{...legacy['jaco-local'],type:'stdio'});
  assert.equal(portable['jaco-local'].command,'powershell.exe');
  const command=portable['jaco-local'].args.at(-1);
  assert.ok(command.indexOf('HKCU:') >= 0 && command.indexOf('HKCU:') < command.indexOf('HKLM:'));
  assert.ok(command.includes('node.exe'));
  assert.ok(command.includes('mcp-windows-local.mjs'));
  assert.doesNotMatch(JSON.stringify(portable),/https?:|api.?key|token/i);
  assert.ok(read(root+'JACO.iss').includes('ValueName: "InstallRoot"; ValueData: "{app}"'));
  assert.ok(read(root+'Prepare-Release.ps1').includes("'local-mcp-plugin'"));
});

test('installed launcher negotiates MCP stdio and reads the running runtime', {
  timeout: 15_000,
  skip: !process.env.JACO_TEST_LOCAL_MCP_ENTRY,
}, async () => {
  const {spawn}=await import('node:child_process');
  const {createInterface}=await import('node:readline');
  const entry=process.env.JACO_TEST_LOCAL_MCP_ENTRY;
  const manifest=JSON.parse(read('../../windows/product/local-mcp-plugin/.mcp.json')).mcpServers['jaco-local'];
  const command=process.env.JACO_TEST_WINDOWS_INSTALL_REGISTRY==='1'
    ? [manifest.command,...manifest.args] : [process.execPath,entry];
  const child=spawn(command[0],command.slice(1),{stdio:['pipe','pipe','pipe'],windowsHide:true});
  const lines=createInterface({input:child.stdout});
  const iterator=lines[Symbol.asyncIterator]();
  try {
    let id=0;
    async function rpc(method,params={}){
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
      const line=await iterator.next();
      assert.equal(line.done,false,'MCP process closed before answering '+method);
      const body=JSON.parse(line.value);
      assert.equal(body.id,id);
      assert.ok(body.result,JSON.stringify(body.error));
      return body.result;
    }
    const init=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'jaco-setup-smoke',version:'1'}});
    assert.ok(init.capabilities.tools);
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
    const list=await rpc('tools/list');
    assert.deepEqual(list.tools.map(t=>t.name),['jaco_identity']);
    const result=await rpc('tools/call',{name:'jaco_identity',arguments:{}});
    assert.equal(result.isError??false,false);
    assert.equal(result.structuredContent.sourceCommit,process.env.JACO_TEST_EXPECTED_SOURCE_COMMIT);
    assert.equal(result.structuredContent.transport,'local-stdio');
  } finally { lines.close();child.kill(); }
});
