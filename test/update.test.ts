import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,symlinkSync,rmSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {updateGlobalInstallation,updateGlobalAndMigrate} from '../src/update.ts';
import {createTestTemp} from '../test-support/temp.ts';

function fixture(t){
 const home=createTestTemp(t,'codex-global-update-');
 const node=join(home,'node-runtime',process.platform==='win32'?'node.exe':'bin/node');
 const npm=process.platform==='win32'?join(dirname(node),'node_modules/npm/bin/npm-cli.js'):resolve(dirname(node),'../lib/node_modules/npm/bin/npm-cli.js');
 const prefix=join(home,'custom-prefix'),root=process.platform==='win32'?join(prefix,'node_modules'):join(prefix,'lib/node_modules'),target=join(root,'aptly');
 const write=(path,value)=>{mkdirSync(dirname(path),{recursive:true});writeFileSync(path,value);};
 write(node,'synthetic executable, never run');write(npm,'synthetic npm, never run');write(join(dirname(dirname(npm)),'package.json'),JSON.stringify({name:'npm'}));
 const packageData={name:'aptly',version:'0.1.2',bin:{aptly:'dist/bin/aptly.js'}};
 write(join(target,'package.json'),JSON.stringify(packageData));write(join(target,'dist/bin/aptly.js'),'synthetic CLI, never run');
 const calls=[];const config={version:'11.19.1',root,prefix,installError:false};
 const run=(exe,args,timeout)=>{
  calls.push({exe,args:[...args],timeout});assert.equal(exe,node);assert.equal(args[0],npm);
  if(args[1]==='--version')return config.version+'\n';
  if(args[1]==='prefix')return config.prefix+'\n';
  if(args[1]==='root')return config.root+'\n';
  if(args[1]==='config'){assert.deepEqual(args.slice(1),['config','get','dry-run','--global','--prefix',prefix]);return 'false\n';}
  assert.equal(args[1],'install');if(config.installError)throw Error('private synthetic error with credential-like data');
  write(join(target,'package.json'),JSON.stringify({...packageData,version:'0.1.3'}));return 'ignored npm output';
 };
 return{home,node,npm,prefix,root,target,write,config,calls,run,update:(packageRoot=target)=>updateGlobalInstallation({packageRoot},{nodePath:node,run})};
}
test('global updater pins latest Aptly to verified custom prefix through sibling npm without shell or lifecycle',t=>{
 const f=fixture(t),settings=join(f.home,'settings.json');f.write(settings,'preserved configuration');
 const r=f.update();assert.deepEqual(r,{status:'complete',codes:['package_updated','host_configuration_preserved','setup_required','mcp_restart_required'],version:'0.1.3'});
 assert.equal(readFileSync(settings,'utf8'),'preserved configuration');
 assert.deepEqual(f.calls.map(c=>c.args.slice(1)),[['--version'],['prefix','--global'],['root','--global'],['config','get','dry-run','--global','--prefix',f.prefix],['install','-g','aptly@latest','--ignore-scripts','--prefix',f.prefix]]);
 assert.ok(f.calls.every(c=>c.exe===f.node&&c.timeout>0&&c.timeout<=120000));assert.ok(f.calls.every(c=>!c.args.includes('setup')));
});
test('source and local package roots are rejected without an install',t=>{
 const f=fixture(t);for(const root of [resolve('.'),join(f.home,'local-source')]){
  const r=f.update(root);assert.equal(r.status,'error');assert.deepEqual(r.codes,['update_global_install_unverified']);
 }
 assert.equal(f.calls.some(c=>c.args[1]==='install'),false);
});
test('global linked source and ambiguous prefix/root mappings are rejected',t=>{
 const f=fixture(t);f.config.root=f.home;assert.equal(f.update().status,'error');f.config.root=f.root;
 const linked=join(f.home,'linked-source');rmSync(f.target,{recursive:true});mkdirSync(linked);symlinkSync(linked,f.target,process.platform==='win32'?'junction':'dir');
 assert.equal(f.update(linked).status,'error');assert.equal(f.calls.some(c=>c.args[1]==='install'),false);
});
test('malformed npm versions require manual fallback and never install',t=>{
 const f=fixture(t);for(const version of ['not npm','11.19.1\nextra','999999999999999999999.1.1']){
  f.config.version=version;assert.deepEqual(f.update(),{status:'error',codes:['update_npm_unsupported']});
 }
 assert.equal(f.calls.some(c=>c.args[1]==='install'),false);
 for(const version of ['10.9.0','11.18.9','11.19.1','12.0.0']){f.config.version=version;assert.equal(f.update().status,'complete');}
});
test('missing sibling npm and mismatched package metadata cannot use PATH as a fallback',t=>{
 const f=fixture(t);rmSync(f.npm);assert.equal(f.update().status,'error');assert.equal(f.calls.length,0);
 f.write(f.npm,'synthetic');f.write(join(f.target,'package.json'),JSON.stringify({name:'different',version:'1.0.0',bin:{aptly:'dist/bin/aptly.js'}}));
 assert.equal(f.update().status,'error');assert.equal(f.calls.some(c=>c.args[1]==='install'),false);
});
test('npm failure is sanitized and does not claim successful update or rollback',t=>{
 const f=fixture(t);f.config.installError=true;const r=f.update();assert.deepEqual(r,{status:'error',codes:['update_install_failed']});
 assert.doesNotMatch(JSON.stringify(r),/private|credential|synthetic|prefix|runtime/);assert.equal(JSON.parse(readFileSync(join(f.target,'package.json'),'utf8')).version,'0.1.2');
});
test('malformed root output and missing compiled CLI refuse update before npm installation',t=>{
 const f=fixture(t);f.config.root=f.root+'\nprivate';assert.equal(f.update().status,'error');f.config.root=f.root;
 rmSync(join(f.target,'dist/bin/aptly.js'));assert.equal(f.update().status,'error');assert.equal(f.calls.some(c=>c.args[1]==='install'),false);
});
test('unexpected installation result never reports verified success',t=>{
 const f=fixture(t);const run=(exe,args,timeout)=>{const out=f.run(exe,args,timeout);if(args[1]==='install')rmSync(join(f.target,'dist/bin/aptly.js'));return out;};
 const r=updateGlobalInstallation({packageRoot:f.target},{nodePath:f.node,run});assert.deepEqual(r,{status:'error',codes:['update_result_unverified']});
});

test('CLI update help and invalid arguments cannot start an installation',async t=>{
 const {spawnSync}=await import('node:child_process');const home=createTestTemp(t,'codex-update-cli-');
 const run=args=>spawnSync(process.execPath,[resolve('bin/aptly.ts'),'update',...args],{env:{PATH:process.env.PATH,HOME:home,USERPROFILE:home,CI:'true'},encoding:'utf8',timeout:15000});
 const help=run(['--help']);assert.equal(help.status,0);assert.match(help.stdout,/Stop other hosts/);
 for(const args of [['--prefix','other'],['--client','codex'],['--launcher','npx'],['--client','all','--launcher','npx'],['--client','codex','--launcher','stable'],['--client','codex','--client','claude','--launcher','npx']]){const invalid=run(args);assert.equal(invalid.status,1);assert.match(invalid.stderr,/update_invalid_options/);}
 const explicit=run(['--client','codex','--launcher','npx','--help']);assert.equal(explicit.status,0);assert.match(explicit.stdout,/selects only one host/);
});

test('explicit npx update invokes the verified new CLI after installation with scoped arguments',async t=>{
 if(process.platform==='win32')return;
 const {updateGlobalAndMigrate}=await import('../src/update.ts');const f=fixture(t);
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  f.calls.push({exe,args:[...args],timeout});
  assert.equal(JSON.parse(readFileSync(join(f.target,'package.json'),'utf8')).version,'0.1.3');
  return JSON.stringify({status:'complete',clients:[{client:'codex',status:'configured',codes:['launcher_migrated','mcp_restart_required'],requires_hook_review:true}]});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target,client:'codex'},{nodePath:f.node,run});
 assert.deepEqual(result,{status:'complete',version:'0.1.3',codes:['package_updated','launcher_migrated','mcp_restart_required'],migration:{client:'codex',status:'configured',codes:['launcher_migrated','mcp_restart_required'],requires_hook_review:true}});
 assert.deepEqual(f.calls.at(-1).args,[join(f.target,'dist/bin/aptly.js'),'setup','--client','codex','--migrate-launcher','--launcher','npx']);
});
test('explicit npx update reports migration failure after update without leaking child output',async t=>{
 if(process.platform==='win32')return;
 const {updateGlobalAndMigrate}=await import('../src/update.ts');
 for(const output of ['private output',JSON.stringify({status:'partial',clients:[]}),JSON.stringify({status:'complete',clients:[{client:'claude',status:'configured',codes:['launcher_migrated']}]}),'x'.repeat(65537)]){
  const f=fixture(t),run=(exe,args,timeout)=>args[0]===f.npm?f.run(exe,args,timeout):output;
  assert.deepEqual(updateGlobalAndMigrate({packageRoot:f.target,client:'codex'},{nodePath:f.node,run}),{status:'error',version:'0.1.3',codes:['package_updated','launcher_migration_failed','mcp_restart_required'],migration:{client:'codex',status:'error',codes:['launcher_migration_failed']}});
 }
});
test('npx update rejects Windows before installation and install errors before migration',async t=>{
 const {updateGlobalAndMigrate}=await import('../src/update.ts');const f=fixture(t);
 assert.deepEqual(updateGlobalAndMigrate({packageRoot:f.target,client:'claude'},{nodePath:f.node,run:f.run,platform:'win32'}),{status:'error',codes:['npx_launcher_platform_unsupported']});assert.equal(f.calls.length,0);
 f.config.installError=true;assert.deepEqual(updateGlobalAndMigrate({packageRoot:f.target,client:'claude'},{nodePath:f.node,run:f.run,platform:'linux'}),{status:'error',codes:['update_install_failed']});assert.equal(f.calls.some(c=>c.args[0]!==f.npm),false);
});

test('timed out npx migration after package update is reported as unverified',async t=>{
 if(process.platform==='win32')return;
 const {updateGlobalAndMigrate}=await import('../src/update.ts');const f=fixture(t);
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  throw Object.assign(Error('private child diagnostic'),{code:'ETIMEDOUT'});
 };
 assert.deepEqual(updateGlobalAndMigrate({packageRoot:f.target,client:'codex'},{nodePath:f.node,run}),
  {status:'error',version:'0.1.3',codes:['package_updated','launcher_migration_unverified','mcp_restart_required'],migration:{client:'codex',status:'error',codes:['launcher_migration_unverified']}});
});

test('explicit migration exposes only allowlisted child reasons and fixed fields',t=>{
 for(const client of ['codex','claude'] as const) for(const [codes,expected,top] of [
  [['launcher_migration_not_owned','launcher_migration_not_owned'],['launcher_migration_not_owned'],'launcher_migration_failed'],
  [['managed_hook_changed','private_secret','rollback_failed'],['managed_hook_changed','launcher_migration_failed','rollback_failed'],'launcher_migration_failed'],
  [['stable_source_unverified','private_secret','stable_plan_unverified'],['stable_source_unverified','launcher_migration_failed'],'launcher_migration_failed'],
  [['stable_plan_unverified'],['launcher_migration_failed'],'launcher_migration_failed'],
  [['stable_source_changed','stable_runtime_limit','stable_source_changed'],['stable_source_changed','stable_runtime_limit'],'launcher_migration_failed'],
  [['mcp_environment_conflict','hook_policy_path_conflict'],['mcp_environment_conflict','hook_policy_path_conflict'],'launcher_migration_failed'],
  [['concurrent_configuration_change','rollback_concurrent_change'],['concurrent_configuration_change','rollback_concurrent_change'],'launcher_migration_failed'],
  [['update_result_unverified'],['launcher_migration_failed'],'update_result_unverified'],
  [['launcher_migration_unverified'],['launcher_migration_failed'],'launcher_migration_unverified'],
 ]){
  const f=fixture(t),run=(exe,args,timeout)=>{
   if(args[0]===f.npm)return f.run(exe,args,timeout);
   throw Object.assign(Error('private child output'),{status:1,stdout:JSON.stringify({status:'partial',path:'/private/path',clients:[{client,status:'error',codes,requires_hook_review:true,recovery:['private environment'],path:'/private/path'}]})});
  };
  const result=updateGlobalAndMigrate({packageRoot:f.target,client},{nodePath:f.node,run,platform:'linux'});
  assert.deepEqual(result,{status:'error',version:'0.1.3',codes:['package_updated',top,'mcp_restart_required'],migration:{client,status:'error',codes:expected}});
  assert.doesNotMatch(JSON.stringify(result),/private_secret|stable_plan_unverified|private environment|\/private\/path|"requires_hook_review"|"recovery"|"path"/);
 }
});

test('plain update retains its existing child reasons for both hosts',t=>{
 const f=fixture(t),codes=['stable_source_unverified','stable_source_changed','stable_runtime_limit','unrecognized_fixture_reason'];
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  throw Object.assign(Error('private diagnostic'),{status:1,stdout:JSON.stringify({status:'partial',clients:[{client:args[3],status:'error',codes}]})});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run,platform:'linux'});
 assert.deepEqual(result,{status:'error',version:'0.1.3',codes:['package_updated','launcher_migration_failed','mcp_restart_required'],migrations:[
  {client:'codex',status:'error',codes},{client:'claude',status:'error',codes},
 ]});
});

test('plain update invokes the fresh CLI for both clients after one global install',t=>{
 const f=fixture(t),migrated=[];
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  const client=args[3];
  assert.equal(exe,f.node);
  assert.deepEqual(args,[join(f.target,'dist/bin/aptly.js'),'setup','--client',client,'--migrate-launcher','--launcher','npx']);
  assert.equal(JSON.parse(readFileSync(join(f.target,'package.json'),'utf8')).version,'0.1.3');
  migrated.push(client);
  return JSON.stringify({status:'complete',clients:[{client,status:'configured',codes:['launcher_migrated']}]});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run,platform:'linux'});
 assert.deepEqual(migrated,['codex','claude']);
 assert.equal(f.calls.filter(c=>c.args[1]==='install').length,1);
 assert.deepEqual(result.codes,['package_updated','launcher_migrated','mcp_restart_required']);
 assert.deepEqual(result.migrations?.map(({client,status})=>[client,status]),[['codex','configured'],['claude','configured']]);
});

test('plain update skips an unmanaged registration and still migrates the other host',t=>{
 const f=fixture(t);
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  if(args[3]==='codex')throw Object.assign(Error('private diagnostic'),{status:1,stdout:JSON.stringify({status:'partial',clients:[{client:'codex',status:'error',codes:['launcher_migration_not_owned']}]})});
  return JSON.stringify({status:'complete',clients:[{client:'claude',status:'unchanged',codes:['launcher_migrated']}]});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run,platform:'darwin'});
 assert.equal(result.status,'complete');
 assert.deepEqual(result.migrations,[
  {client:'codex',status:'skipped',codes:['launcher_migration_not_owned']},
  {client:'claude',status:'unchanged',codes:['launcher_migrated']},
 ]);
 assert.equal(JSON.stringify(result).includes('private'),false);
});

test('plain update reports one host error alongside the other host migration',t=>{
 const f=fixture(t);
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  if(args[3]==='codex')throw Object.assign(Error('private diagnostic'),{status:1,stdout:JSON.stringify({status:'partial',clients:[{client:'codex',status:'error',codes:['managed_hook_changed']}]})});
  return JSON.stringify({status:'complete',clients:[{client:'claude',status:'configured',codes:['launcher_migrated']}]});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run,platform:'linux'});
 assert.equal(result.status,'error');
 assert.deepEqual(result.codes,['package_updated','launcher_migration_failed','mcp_restart_required']);
 assert.deepEqual(result.migrations,[
  {client:'codex',status:'error',codes:['managed_hook_changed']},
  {client:'claude',status:'configured',codes:['launcher_migrated']},
 ]);
});

test('plain update on Windows does not invoke host migration',t=>{
 const f=fixture(t);
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run:f.run,platform:'win32'});
 assert.equal(result.status,'complete');
 assert.ok(result.codes.includes('host_configuration_preserved'));
 assert.equal(result.migrations,undefined);
 assert.ok(f.calls.every(call=>call.args[0]===f.npm));
});

test('interrupted migration is unverified and the other host is still checked',t=>{
 const f=fixture(t);
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  if(args[3]==='codex')throw Object.assign(Error('private diagnostic'),{status:null,signal:'SIGKILL'});
  throw Object.assign(Error('private diagnostic'),{status:1,stdout:JSON.stringify({status:'partial',clients:[{client:'claude',status:'error',codes:['launcher_migration_not_owned']}]})});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run,platform:'linux'});
 assert.equal(result.status,'error');
 assert.deepEqual(result.codes,['package_updated','launcher_migration_unverified','mcp_restart_required']);
 assert.deepEqual(result.migrations,[
  {client:'codex',status:'error',codes:['launcher_migration_unverified']},
  {client:'claude',status:'skipped',codes:['launcher_migration_not_owned']},
 ]);
});

test('plain update never treats failed child execution as a successful migration',t=>{
 const f=fixture(t);
 const run=(exe,args,timeout)=>{
  if(args[0]===f.npm)return f.run(exe,args,timeout);
  throw Object.assign(Error('untrusted child diagnostics'),{status:1,stdout:JSON.stringify({status:'complete',clients:[{client:args[3],status:'configured',codes:['launcher_migrated']}]})});
 };
 const result=updateGlobalAndMigrate({packageRoot:f.target},{nodePath:f.node,run,platform:'linux'});
 assert.equal(result.status,'error');
 assert.deepEqual(result.migrations?.map(r=>r.codes),[['launcher_migration_failed'],['launcher_migration_failed']]);
});
