import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveAntigravityCatalog } from '../src/antigravity-catalog.ts';
import { antigravityRuntime } from '../src/antigravity-runtime.ts';
import { Router, validateLedgerState } from '../src/core.ts';
import { fixtureProvider } from '../src/provider.ts';
import { runtime } from '../src/runtime.ts';
import { createTestTemp } from '../test-support/temp.ts';

const hydrogen = 'gemini-4-hydrogen-medium';
const carbon = 'gemini-4-carbon-medium';
const neon = 'gemini-4-neon-medium';
const neonHigh = 'gemini-4-neon-high';
const models = JSON.stringify([hydrogen, carbon, neon]);
const task = (summary = 'Sort three provided numbers.') => ({summary, operation: 'analysis', context_sufficient: true});
const input = (request_id, summary, client = 'antigravity') => ({request_id, client, task: task(summary)});
const ledgerFile = 'antigravity-advisory-ledger.json';

function exchange(t) {
  const env = {ROUTER_PROVIDER:'decisions', APTLY_ANTIGRAVITY_STATE_DIR:createTestTemp(t), APTLY_ANTIGRAVITY_MODELS:models, OPENAI_API_KEY:'synthetic-fixture'};
  return {env, ledger:join(env.APTLY_ANTIGRAVITY_STATE_DIR, ledgerFile)};
}

const answer = choice => Response.json({
  answers:[{name:'profile',type:'choice',choice,confidence:0.8}],
  usage:{input_tokens:20,output_tokens:0,total_tokens:20},
});

test('Antigravity recognizes the reviewed tuples and canonicalizes an explicit inventory', () => {
  const full = resolveAntigravityCatalog(models);
  assert.equal(full.status, 'configured');
  assert.deepEqual(full.profiles, [
    {id:'antigravity-simple',client:'antigravity',model:hydrogen},
    {id:'antigravity-routine',client:'antigravity',model:carbon},
    {id:'antigravity-deep',client:'antigravity',model:neon},
  ]);
  assert.deepEqual(resolveAntigravityCatalog(JSON.stringify([neon, hydrogen, carbon])), full);
  assert.notEqual(resolveAntigravityCatalog(JSON.stringify([hydrogen])).version, full.version);
  assert.equal(resolveAntigravityCatalog(undefined).status, 'unconfigured');
  assert.equal(resolveAntigravityCatalog('[]').status, 'empty');
  for (const value of ['null','{}','[1]',JSON.stringify([hydrogen,hydrogen]),'["gemini-4-argon-medium"]','["GEMINI-4-NEON-MEDIUM"]',' '.repeat(257)]) {
    assert.throws(() => resolveAntigravityCatalog(value), /antigravity_models_invalid/);
  }
});

test('Antigravity advice narrows candidates and keeps pins and insufficient context local', async () => {
  const {router} = antigravityRuntime({APTLY_ANTIGRAVITY_MODELS:models});
  for (const [request, model] of [
    [input('simple'), hydrogen],
    [input('routine','Rewrite the provided module following these API and unit test requirements.'), carbon],
    [input('deep','Analyze the architecture and trace race conditions across dependencies.'), neon],
  ]) {
    const advice = await router.advise(request);
    assert.equal(advice.profile?.model, model);
    assert.equal(advice.application, 'advisory_only');
  }
  assert.equal((await router.advise({...input('narrow'),eligible_profile_ids:['antigravity-deep']})).profile?.model, neon);
  assert.equal((await router.advise({...input('cross'),eligible_profile_ids:['codex-simple']})).reason, 'unsupported_profile');
  assert.equal((await router.advise({...input('unconfigured-high'),eligible_profile_ids:['antigravity-deep-high']})).reason, 'unsupported_profile');
  assert.equal((await router.advise({...input('pinned'),constraints:{model_pinned:true}})).reason, 'preserved_constraints');
  assert.equal((await router.advise({...input('context'),task:{...task(),context_sufficient:false}})).reason, 'insufficient_context');
  assert.equal((await router.advise(input('other',undefined,'claude'))).reason, 'invalid_input');
  assert.equal((await router.recommend(input('hook'))).reason, 'invalid_input');
  for (const env of [{},{APTLY_ANTIGRAVITY_MODELS:'[]'}]) {
    const {router:empty} = antigravityRuntime(env);
    assert.equal((await empty.advise(input('empty'))).reason, 'no_candidates');
    assert.equal((await empty.advise({...input('narrow-empty'),eligible_profile_ids:['antigravity-simple']})).reason, 'no_candidates');
    assert.equal(empty.state.calls, 0);
  }
});

test('Antigravity Decisions sends only explicit task fields and respects identity and budget across restarts', async t => {
  const {env, ledger} = exchange(t);
  env.APTLY_MAX_TOTAL_CALLS = '1';
  env.APTLY_ANTIGRAVITY_MODELS = JSON.stringify([hydrogen, carbon, neon, neonHigh]);
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url,'https://api.openai.com/v1/decisions');
    assert.equal(options.headers['X-Client-Request-Id'],'high');
    const payload = JSON.parse(options.body);
    assert.deepEqual(JSON.parse(payload.input), {client:'antigravity',task:task('Review interacting constraints and subtle failure modes.')});
    const choices = payload.questions[0].choices;
    assert.deepEqual(choices.map(({value})=>value), ['antigravity-deep','antigravity-deep-high','keep_current','needs_context']);
    assert.match(choices[1].description,/only when/);
    return answer('antigravity-deep-high');
  });
  const request = {...input('high','Review interacting constraints and subtle failure modes.'),eligible_profile_ids:['antigravity-deep','antigravity-deep-high']};
  const {router} = antigravityRuntime(env);
  const recommended = await router.advise(request);
  assert.equal(recommended.profile.model, neonHigh);
  assert.equal(recommended.application, 'advisory_only');
  const {router: reopened} = antigravityRuntime({...env,APTLY_ANTIGRAVITY_MODELS:JSON.stringify([neonHigh,neon,carbon,hydrogen])});
  assert.equal((await reopened.advise(request)).cached, true);
  assert.equal((await reopened.advise({...request,task:task('Changed task.')})).reason, 'request_conflict');
  assert.equal((await reopened.advise(input('over-budget'))).reason, 'budget_exhausted');
  const reduced = antigravityRuntime({...env,APTLY_ANTIGRAVITY_MODELS:models}).router;
  assert.equal((await reduced.advise(request)).reason, 'unsupported_profile');
  assert.equal((await reduced.advise(input('high',request.task.summary))).reason, 'request_conflict');
  assert.equal(calls.mock.callCount(), 1);
  const state = JSON.parse(readFileSync(ledger,'utf8'));
  assert.equal(state.scope, 'antigravity');
  assert.equal(state.calls, 1);
  assert.throws(() => validateLedgerState(state), /invalid_ledger/);
  delete state.scope;
  assert.throws(() => validateLedgerState(state), /invalid_outcome/);
});

test('Antigravity handles missing credentials, abstention and unknown outcomes without extra dispatches', async t => {
  const {env, ledger} = exchange(t);
  const provider = t.mock.method(globalThis,'fetch', async (_url, options) => {
    const id = options.headers['X-Client-Request-Id'];
    assert.notEqual(id,'no-key');
    if (id === 'uncertain') throw new Error('synthetic network failure');
    return answer(id === 'need' ? 'needs_context' : 'keep_current');
  });
  const {router:unauthorized} = antigravityRuntime({...env,OPENAI_API_KEY:undefined});
  assert.equal((await unauthorized.advise(input('no-key'))).reason, 'unauthorized');
  assert.equal(existsSync(ledger),false);
  const {router} = antigravityRuntime(env);
  assert.equal((await router.advise(input('abstain'))).reason, 'provider_abstained');
  assert.equal((await router.advise(input('need'))).reason, 'provider_needs_context');
  assert.equal((await router.advise(input('uncertain'))).reason, 'network');
  assert.equal((await antigravityRuntime(env).router.advise(input('uncertain'))).reason, 'outcome_unknown');
  assert.equal(provider.mock.callCount(), 3);
  assert.throws(() => antigravityRuntime({...env,APTLY_SECRET_BACKEND:'os'}), /antigravity_credential_reference_unsupported/);
  assert.throws(() => antigravityRuntime({...env,APTLY_ANTIGRAVITY_STATE_DIR:undefined,ROUTER_LEDGER_PATH:ledger}), /antigravity_state_directory_required/);
});

test('scoped ledger readers refuse the other scope and preserve the existing native catalog and request cache', async t => {
  const {env, ledger} = exchange(t);
  const nativeDir = join(env.APTLY_ANTIGRAVITY_STATE_DIR,'native');
  mkdirSync(nativeDir,{mode:0o700});
  const nativePath = join(nativeDir, ledgerFile);
  const native = new Router({ledgerPath:nativePath, provider:fixtureProvider});
  const nativeRequest = input('native',undefined,'codex');
  assert.equal((await native.advise(nativeRequest)).profile_id, 'codex-simple');
  const before = readFileSync(nativePath);
  const provider = t.mock.method(globalThis,'fetch',async () => answer('antigravity-simple'));
  const wrong = antigravityRuntime({...env,APTLY_ANTIGRAVITY_STATE_DIR:nativeDir});
  assert.equal((await wrong.router.advise(input('wrong-scope'))).reason, 'ledger_error');
  assert.deepEqual(readFileSync(nativePath),before);
  assert.equal(provider.mock.callCount(),0);

  const correct = antigravityRuntime({...env,ROUTER_LEDGER_PATH:nativePath});
  assert.equal((await correct.router.advise(input('right-scope'))).profile_id, 'antigravity-simple');
  const scoped = readFileSync(ledger);
  assert.equal((await new Router({ledgerPath:ledger,provider:fixtureProvider}).advise(nativeRequest)).reason, 'ledger_error');
  assert.deepEqual(readFileSync(ledger),scoped);
  assert.deepEqual(runtime({APTLY_ANTIGRAVITY_MODELS:models}).router.capabilities(), runtime({}).router.capabilities());
  assert.equal((await new Router({ledgerPath:nativePath,provider:fixtureProvider}).advise(nativeRequest)).cached, true);
  assert.deepEqual(readFileSync(nativePath),before);
});

test('the first writer holds the shared gate and the other scope cannot replace its ledger', {timeout:10000}, async t => {
  const {env, ledger} = exchange(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.mock.method(globalThis,'fetch', async () => {
    entered.resolve();
    await release.promise;
    return answer('antigravity-simple');
  });
  const {router:antigravity} = antigravityRuntime(env);
  const native = new Router({ledgerPath:ledger,provider:fixtureProvider});
  const competing = input('native-competing',undefined,'claude');
  const first = antigravity.advise(input('antigravity-first'));
  await entered.promise;
  try {
    assert.equal((await native.advise(competing)).reason,'ledger_locked');
  } finally { release.resolve(); }
  assert.equal((await first).status,'recommended');
  const bytes = readFileSync(ledger);
  assert.equal((await native.advise(competing)).reason,'ledger_error');
  assert.deepEqual(readFileSync(ledger),bytes);
  assert.equal(JSON.parse(bytes).calls,1);
});

test('native clients reopen a golden ledger recorded on 0.1.22 without another dispatch', async t => {
  const ledgerPath = join(createTestTemp(t), 'native.json');
  const previous = readFileSync(new URL('./fixtures/native-advisory-ledger-0.1.22.json',import.meta.url));
  writeFileSync(ledgerPath,previous,{mode:0o600});
  const {router} = runtime({ROUTER_PROVIDER:'fixture',ROUTER_LEDGER_PATH:ledgerPath,APTLY_ANTIGRAVITY_MODELS:models});
  router.provider = async () => { throw new Error('native cache unexpectedly missed'); };
  for (const client of ['codex','claude']) {
    const result = await router.advise(input('native-cache-'+client,undefined,client));
    assert.equal(result.cached,true);
    assert.equal(result.profile_id,client+'-simple');
  }
  assert.deepEqual(readFileSync(ledgerPath),previous);
});

test('invalid Antigravity CLI settings are rejected with redacted diagnostics', t => {
  const dir = createTestTemp(t);
  const cli = resolve('bin/aptly.ts');
  const cases = [
    [{ROUTER_PROVIDER:'unknown'},'antigravity_provider_invalid'],
    [{APTLY_ANTIGRAVITY_MODELS:'["unsupported-model"]'},'antigravity_models_invalid'],
    [{ROUTER_PROVIDER:'decisions',ROUTER_LEDGER_PATH:join(dir,'native.json')},'antigravity_state_directory_required'],
  ];
  if (process.platform !== 'win32') {
    const publicDir = join(dir,'public');
    mkdirSync(publicDir);
    chmodSync(publicDir,0o755);
    const redirect = join(dir,'redirect');
    symlinkSync(dir,redirect);
    for (const path of [publicDir, redirect]) {
      cases.push([{ROUTER_PROVIDER:'decisions',APTLY_ANTIGRAVITY_STATE_DIR:path},'antigravity_state_directory_invalid']);
    }
  }
  for (const [env,code] of cases) {
    const result = spawnSync(process.execPath,[cli,'serve','--client','antigravity'],{
      env:{HOME:dir,USERPROFILE:dir,...env},encoding:'utf8',timeout:5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.equal(result.stderr,`aptly: ${code}\n`);
  }
});

test('the explicit stdio CLI exposes advisory tools only and keeps native schemas separate', {timeout:20000}, async t => {
  const dir = createTestTemp(t);
  for (const [dedicated,provider] of [[true,'fixture'],[false,'fixture'],[true,'decisions']]) {
    const env = {HOME:dir,USERPROFILE:dir,ROUTER_PROVIDER:provider,APTLY_ANTIGRAVITY_MODELS:models,
      APTLY_ANTIGRAVITY_STATE_DIR:dir,OPENAI_API_KEY:'  '};
    const client = new Client({name:'antigravity-stdio-test',version:'1'});
    const transport = new StdioClientTransport({command:process.execPath,
      args:[resolve('bin/aptly.ts'),'serve',...(dedicated?['--client','antigravity']:[])],
      env,stderr:'pipe'});
    try {
      await client.connect(transport);
      const {tools} = await client.listTools();
      const names = tools.map(tool=>tool.name).sort();
      const caps = (await client.callTool({name:'get_routing_capabilities',arguments:{}})).structuredContent;
      const result = await client.callTool({name:'recommend_agent',arguments:input('stdio')});
      if (dedicated) {
        assert.deepEqual(names,['get_routing_capabilities','recommend_agent']);
        assert.equal(caps.candidate_status,'configured');
        assert.equal(caps.model_information.native_subagent_application,false);
        const unsafeId = ['workspace_sk', 'synthetic-private-sentinel'].join('-');
        const blocked = await client.callTool({name:'recommend_agent',arguments:input(unsafeId)});
        assert.equal(blocked.structuredContent.reason,'sensitive_input');
        assert.ok(!JSON.stringify(blocked).includes(unsafeId));
        const recommendation = tools.find(tool=>tool.name==='recommend_agent');
        assert.deepEqual(tools.find(tool=>tool.name==='get_routing_capabilities').annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false});
        assert.deepEqual(recommendation.annotations,{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:provider==='decisions'});
        if (provider==='fixture') {
          assert.match(recommendation.description,/local fixture rules.*in-process request cache/);
          assert.doesNotMatch(recommendation.description,/OpenAI Decisions API/);
          assert.equal(result.structuredContent.profile.model,hydrogen);
        } else {
          for (const field of ['If dispatched','request_id as X-Client-Request-Id','client,','task.summary','task.operation','task.context_sufficient','candidate profile IDs and descriptions','OpenAI Decisions API','opaque ID','may incur a charge','local request ledger','budget reservation can remain after cancellation']) {
            assert.ok(recommendation.description.includes(field), 'missing Decisions disclosure: '+field);
          }
          assert.equal(caps.credential_status,'not_configured');
          assert.equal(result.structuredContent.reason,'unauthorized');
          assert.equal(existsSync(join(dir,ledgerFile)),false);
        }
        assert.equal((await client.callTool({name:'recommend_agent',arguments:input('foreign',undefined,'codex')})).isError,true);
      } else {
        assert.ok(names.includes('route_spawn_hook'));
        assert.equal(result.isError,true);
        assert.ok(caps.profiles.every(profile=>profile.client!=='antigravity'));
      }
    } finally { await client.close(); }
  }
});
