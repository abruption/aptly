import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { routeAntigravityHook } from '../src/antigravity-hook.ts';
import { validateLedgerState } from '../src/core.ts';
import { createTestTemp } from '../test-support/temp.ts';

const conversationId = 'a542339e-5dbd-4893-beec-e466bf7272a1';
const prompt = 'Analyze a race in a synthetic queue state machine.';
const event = (cwd:string, args:Record<string,unknown> = {}) => ({
  hookEventName: 'PreToolUse', conversationId, stepIdx: 7, cwd, workspacePaths: [cwd],
  toolCall: {name:'invoke_subagent',args:{TypeName:'self',Role:'Synthetic role',Prompt:prompt,...args}},
});

const fixture = (t) => {
  const cwd = realpathSync(createTestTemp(t,'codex-agy-hook-'));
  const state = realpathSync(createTestTemp(t,'codex-agy-hook-state-'));
  const env = {APTLY_ANTIGRAVITY_AUTO_WORKSPACE:cwd,ROUTER_PROVIDER:'fixture',APTLY_ANTIGRAVITY_STATE_DIR:state};
  return {env,cwd,state};
};
const preserve = {decision:'allow'};

test('Antigravity Hook applies only Model for each finite fixture tier', async t => {
  const options = fixture(t);
  for (const [Prompt,Model] of [
    ['Sort three synthetic numbers.', 'flash_lite'],
    ['Implement a bounded CSV converter.', 'flash'],
    [prompt, 'pro'],
  ]) {
    const original = event(options.cwd,{Prompt});
    const snapshot = structuredClone(original);
    assert.deepEqual(await routeAntigravityHook(original,options), {decision:'allow',overwrite:{Model}});
    assert.deepEqual(original,snapshot);
  }
  assert.deepEqual(await routeAntigravityHook(event(options.cwd,{Prompt:'x'.repeat(4001)}),options),preserve);
  assert.deepEqual(await routeAntigravityHook(event(options.cwd,{Prompt:'   '}),options),preserve);
});

test('opt-in, workspace binding, explicit choices and unverifiable shapes stay local', async t => {
  const options=fixture(t);
  const paid={...options,env:{...options.env,ROUTER_PROVIDER:'decisions',OPENAI_API_KEY:'mock-key-for-hook-test'}};
  const fetch = t.mock.method(globalThis,'fetch',()=>assert.fail('must not contact the provider'));
  const input=event(options.cwd);
  for(const env of [
    {...paid.env,APTLY_ANTIGRAVITY_AUTO_WORKSPACE:undefined},
    {...paid.env,APTLY_ANTIGRAVITY_AUTO_WORKSPACE:'relative'},
    {...paid.env,ROUTER_PROVIDER:undefined},
  ]) assert.deepEqual(await routeAntigravityHook(input,{...paid,env}),preserve);
  const other = realpathSync(createTestTemp(t,'codex-agy-hook-other-'));
  for (const bad of [
    null,
    {...input,workspacePaths:[options.cwd,other]}, {...input,workspacePaths:[other]}, {...input,cwd:other}, {...input,cwd:undefined},
    {...input,conversationId:'not-a-uuid'}, {...input,stepIdx:NaN}, {...input,stepIdx:-1},
    {...input,hookEventName:'PostToolUse'},
    {...input,toolCall:{name:'another_tool',args:input.toolCall.args}},
    {...input,toolCall:{name:'invoke_subagent',args:{Subagents:[input.toolCall.args]}}},
    event(options.cwd,{TypeName:'custom'}), event(options.cwd,{Model:'inherit'}), event(options.cwd,{Model:'pro'}),
    event(options.cwd,{Effort:'low'}), event(options.cwd,{ReasoningEffort:'high'}),
    event(options.cwd,{Workspace:'branch'}), event(options.cwd,{UnrecognizedField:true}),
    event(options.cwd,{Prompt:['sk','synthetic-test-value'].join('-')}),
  ]) assert.deepEqual(await routeAntigravityHook(bad,paid),preserve);
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(existsSync(join(options.state,'antigravity-automatic-ledger.json')),false);
});

test('Decisions gets the child prompt and tier catalog; scoped ledger replays safely', async t => {
  const options=fixture(t);
  options.env={...options.env,ROUTER_PROVIDER:'decisions',OPENAI_API_KEY:'mock-key-for-hook-test',APTLY_MAX_TOTAL_CALLS:'2'};
  const ids:string[]=[];
  const first=event(options.cwd,{
    Role:'retained-local-only-role',
  });
  const input={...first,lastUserInput:'private-parent-marker',transcriptPath:'private-transcript-marker',artifactDirectoryPath:'private-artifact-marker'};
  const fetch=t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const payload=JSON.parse(opts.body);
    assert.deepEqual(Object.keys(payload.input?JSON.parse(payload.input):{}).sort(),['client','task']);
    assert.deepEqual(payload.questions[0].choices.map(({value})=>value),[
      'antigravity-tier-simple','antigravity-tier-routine','antigravity-tier-deep','keep_current','needs_context',
    ]);
    assert.ok(!/retained-local-only-role|private-parent-marker|private-transcript-marker|private-artifact-marker/.test(opts.body));
    const id=opts.headers['X-Client-Request-Id'];
    assert.match(id,/^[a-f0-9]{64}$/);
    ids.push(id);
    if(ids.length>1)throw Error('synthetic-network-failure');
    assert.deepEqual(JSON.parse(payload.input),{client:'antigravity',task:{summary:prompt,operation:'analysis',context_sufficient:true}});
    return Response.json({answers:[{name:'profile',type:'choice',choice:'antigravity-tier-deep',confidence:0.8}],usage:{input_tokens:20,output_tokens:0,total_tokens:20}});
  });
  const decision={decision:'allow',overwrite:{Model:'pro'}};
  assert.deepEqual(await routeAntigravityHook(input,options),decision);
  assert.deepEqual(await routeAntigravityHook(input,{...options,env:{...options.env,OPENAI_API_KEY:undefined}}),decision);
  assert.deepEqual(await routeAntigravityHook(event(options.cwd,{Prompt:'Changed prompt.'}),options),preserve);
  assert.deepEqual(await routeAntigravityHook({...input,stepIdx:8},options),preserve);
  assert.deepEqual(await routeAntigravityHook({...input,stepIdx:8},options),preserve);
  assert.deepEqual(await routeAntigravityHook({...input,stepIdx:9},options),preserve);
  assert.equal(fetch.mock.callCount(),2);
  const saved=JSON.parse(readFileSync(join(options.state,'antigravity-automatic-ledger.json'),'utf8'));
  assert.equal(saved.calls,2);
  assert.equal(saved.requests[ids[0]].state,'complete');
  assert.equal(saved.requests[ids[1]].state,'unknown');
  assert.equal(existsSync(join(options.state,'antigravity-advisory-ledger.json')),false);
  assert.throws(()=>validateLedgerState(saved,'antigravity'),/invalid_ledger/);
});

test('workspace replacement during classification discards the recommendation', async t => {
  const options=fixture(t);
  const root=join(options.cwd,'workspace');
  mkdirSync(root);
  const cwd=realpathSync(root);
  const old=join(options.cwd,'old-workspace');
  const env={...options.env,APTLY_ANTIGRAVITY_AUTO_WORKSPACE:cwd,ROUTER_PROVIDER:'decisions',OPENAI_API_KEY:'mock-key-for-hook-test'};
  const fetch=t.mock.method(globalThis,'fetch',async()=>{
    renameSync(root,old);
    mkdirSync(root);
    return Response.json({answers:[{name:'profile',type:'choice',choice:'antigravity-tier-deep',confidence:0.8}],usage:{input_tokens:20,output_tokens:0,total_tokens:20}});
  });
  assert.deepEqual(await routeAntigravityHook(event(cwd),{env}),preserve);
  assert.equal(fetch.mock.callCount(),1);
});

test('the Hook CLI handles newline JSON, oversized input, and invalid UTF-8', t => {
  const {cwd,env}=fixture(t);
  const run=(input:Buffer|string)=>{
    const result=spawnSync(process.execPath,[resolve('bin/aptly.ts'),'antigravity-hook'],{
      cwd:process.cwd(),env:{...env,HOME:cwd,USERPROFILE:cwd,SystemRoot:process.env.SystemRoot},input,encoding:'utf8',timeout:10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status,0);
    assert.equal(result.stderr,'');
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(run(JSON.stringify(event(cwd))+'\n'),{decision:'allow',overwrite:{Model:'pro'}});
  assert.deepEqual(run('x'.repeat(65537)),preserve);
  assert.deepEqual(run(Buffer.from([0xff,0xfe])),preserve);
});
