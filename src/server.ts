import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Client } from './types.ts';
import { pathToFileURL } from 'node:url';
import { runtime } from './runtime.ts';
import { antigravityRuntime } from './antigravity-runtime.ts';
import { VERSION } from './version.ts';
import { hookInput, hookOutput } from './hook.ts';
import { resolveProvenance } from './provenance.ts';
import { loadConfiguration, loadHostContext } from './config.ts';
import { automaticHook, effectiveTransmission, loadAutomaticHookPolicy, initialHookObservation } from './automatic-hook.ts';
import { SpawnContexts } from './spawn-context.ts';
import { RoutingObservations } from './routing-observations.ts';
import { ContextRetries } from './context-retry.ts';
import { statisticsState } from './statistics-policy.ts';
import { CODEX_HOME_POLICY_SOURCE, resolvePolicySource } from './policy-source.ts';

const taskSchema=z.object({summary:z.string().min(1).max(4000),operation:z.enum(['read_only','write','review','analysis']),context_sufficient:z.boolean()}).strict();
const constraintsSchema=z.object({model_pinned:z.boolean().optional(),effort_pinned:z.boolean().optional(),role_pinned:z.boolean().optional(),fork_inherits:z.boolean().optional(),provenance_verified:z.boolean().optional()}).strict();
const hookSchema={client:z.enum(['codex','claude']),event:z.record(z.string(),z.unknown())};
const observationSchema=z.object({client:hookSchema.client.optional(),event:hookSchema.event.optional(),retry_id:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict().superRefine((input,ctx)=>{
 const valid=input.retry_id!==undefined?input.client===undefined&&input.event===undefined:input.client!==undefined&&input.event!==undefined;
 if(!valid)ctx.addIssue({code:'custom',message:'Supply only {client,event} or only {retry_id}.'});
});
const content=(result:Record<string,unknown>):CallToolResult=>({content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result});

interface ServerOptions { env?: NodeJS.ProcessEnv; advisoryClient?: 'antigravity'; }

const localQuery={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const localMutation={readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false};
const decisionsCancellation=' A dispatched request and its local budget reservation can remain after cancellation. Its outcome may remain unknown (outcome_unknown).';
const decisionsAdviceDisclosure=' If dispatched, the request sends request_id as X-Client-Request-Id and includes client, task.summary, task.operation, task.context_sufficient, and candidate profile IDs and descriptions in the body sent to the OpenAI Decisions API. Use an opaque ID free of sensitive information. Calls may incur a charge and update the local request ledger.'+decisionsCancellation;

function createAntigravityServer(env: NodeJS.ProcessEnv) {
 const {router,mode,budget,candidateStatus,credentialStatus}=antigravityRuntime(env);
 const server=new McpServer({name:'aptly',version:VERSION});
 const recommendationAnnotations={...localMutation,openWorldHint:mode==='decisions'};
 server.registerTool('get_routing_capabilities',{
  description:'Antigravity advisory profiles and budget limits. No provider call.',annotations:localQuery,inputSchema:{},
 },async()=>content({
  ...router.capabilities(),provider:mode,client:'antigravity',candidate_status:candidateStatus,credential_status:credentialStatus,
  model_information:{selection:'agy_cli_model_argument',account_access_verified:false,native_subagent_application:false},
  budget_configuration:{...budget,zero_ceiling_means_unlimited:true,settings_require_mcp_restart:true,cost_guard:'local_estimate_not_billing_cap'},
  runtime_diagnostics:{version:VERSION},
 }));
 server.registerTool('recommend_agent',{
  description:'Recommend an allowlisted model ID for manual agy --model selection using a bounded task description. Advisory only.'+
   (mode==='decisions'?decisionsAdviceDisclosure:' Uses local fixture rules and may update the in-process request cache.'),
  annotations:recommendationAnnotations,inputSchema:{request_id:z.string().min(1).max(96),client:z.literal('antigravity'),task:taskSchema,eligible_profile_ids:z.array(z.string()).min(1).max(20).optional(),constraints:constraintsSchema.optional()},
 },async(input,extra)=>content({...await router.advise(input,extra.signal),provider:mode}));
 return server;
}

export function createServer({env:inputEnv=process.env,advisoryClient}:ServerOptions={}) {
 if(advisoryClient==='antigravity')return createAntigravityServer(inputEnv);
 const codexBound=inputEnv.APTLY_HOOK_POLICY_PATH===CODEX_HOME_POLICY_SOURCE;
 const policySourceKind=codexBound?'codex_home':inputEnv.APTLY_HOOK_POLICY_PATH===undefined?'unconfigured':'fixed';
 const env={...inputEnv,APTLY_HOOK_POLICY_PATH:resolvePolicySource(inputEnv.APTLY_HOOK_POLICY_PATH,inputEnv)};
 const {router,budget,mode,modelInfo,credentialStatus,disabledClients}=runtime(env);
 const observations=new RoutingObservations();
 const contexts=new SpawnContexts();
 const retries=new ContextRetries(router,env.APTLY_HOOK_POLICY_PATH);
 const server=new McpServer({name:'aptly',version:VERSION});
 // Durable statistics are a separate, opt-in best-effort projection after routing settles.
 const trackStatistics=async(client:Client,input:{event?:Record<string,unknown>;observation?:Record<string,unknown>;requestId?:string;recommendation?:Record<string,unknown>})=>{
  if(process.platform==='win32')return;
  try{
   const stateDirectory=statisticsState(env.APTLY_HOOK_POLICY_PATH);if(!stateDirectory)return;
   const stats=await import('./statistics.ts'),options={stateDirectory};if(!stats.loadStatisticsConfig(options)?.enabled_clients.includes(client))return;
   const observation=input.observation,result=input.recommendation;
   const profileId=typeof observation?.profile_id==='string'?observation.profile_id:typeof result?.profile_id==='string'?result.profile_id:undefined;
   const profile=router.policy.profiles.find(p=>p.id===profileId&&p.client===client);
   const expected=profile?{profileId:profile.id,model:profile.model,...(profile.reasoning_effort?{effort:profile.reasoning_effort}:{}),catalogVersion:router.policy.catalog_version}:undefined;
   if(input.event&&observation){
    const disposition=observation.status==='arguments_updated'?'auto':observation.status==='advisory'?'advisory':['blocked','awaiting_context'].includes(String(observation.status))?'blocked':String(observation.reason).startsWith('explicit_')?'explicit_preserved':undefined;
    if(!disposition)return;
    stats.recordStatisticsRecommendation(options,{client,sessionId:typeof input.event.session_id==='string'?input.event.session_id:undefined,toolUseId:typeof(input.event.tool_use_id??input.event.tool_call_id)==='string'?String(input.event.tool_use_id??input.event.tool_call_id):undefined,requestId:typeof observation.request_id==='string'?observation.request_id:undefined,disposition,expected});
   }else if(expected&&input.requestId&&(result?.status==='recommended'||result?.status==='prepared'))stats.recordStatisticsRecommendation(options,{client,requestId:input.requestId,disposition:'unbound',expected});
  }catch{ /* Statistics never alter provider, budget, Hook output or execution. */ }
 };

 const classificationAnnotations={...localMutation,openWorldHint:mode==='decisions'};
 const evidence=(client:Client,event:Record<string,unknown>)=>{
  const config=loadConfiguration(env);
  const loaded=loadHostContext(config.context_path);
  const precedence=resolveProvenance({client,event,context:loaded.context});
  return {config,loaded,precedence};
 };
 server.registerTool('get_routing_capabilities',{description:'Advisory profile catalog, provider and local budget limits. No paid call.',annotations:localQuery,inputSchema:{}},async()=>{
 const automatic=loadAutomaticHookPolicy(env.APTLY_HOOK_POLICY_PATH);
 return content({
  ...router.capabilities(),budget_configuration:{...budget,zero_ceiling_means_unlimited:true,settings_require_mcp_restart:true,cost_guard:'local_estimate_not_billing_cap'},provider:mode,hook_mode:loadConfiguration(env).mode,
  precedence:'per_call_effective_host_evidence_required',automatic_settings_discovery:false,
  recommendation:{application:'advisory_only',host_evidence_required:false,constraints:'caller_declared_pins'},
  model_information:{status:modelInfo.status,refresh:'explicit_only',account_access_verified:false},disabled_clients:disabledClients,
  credential_status:credentialStatus,
  runtime_diagnostics:{version:VERSION,policy_source_kind:policySourceKind,credential_status_observed:'startup_snapshot',context_retries:retries.diagnostics()},
  execution_statistics:{collection:'explicit_operator_opt_in',view:'aptly stats',semantics:'host_reported_model_evidence_not_user_acceptance',effective_effort:'not_measured',usage_rollups:'not_collected'},
  automatic_hook:{status:automatic.reason,mode:automatic.policy?.mode??'disabled',transmission:automatic.policy?effectiveTransmission(automatic.policy):null,transmission_provenance:automatic.policy?(automatic.policy.schema_version===1?'legacy_v1_default':'operator_policy_v2'):'unavailable',host_settings_verified:false,context_tool:'prepare_spawn_context',context_scope:'this_process_exact_event_5_minutes',context_retry_tool:'retry_spawn_recommendation',context_retry_limit:1,fresh_delegation_tool:'prepare_fresh_delegation',fresh_delegation_intent:'caller_declared_not_verified',observation_tool:'get_spawn_routing_observation',observation_scope:'this_process_recent_calls',execution_observation:'not_supported',
   guarantee:{scope:'enabled_trusted_connected_supported_hook_only',missing_hook_detectable:false,unavailable_host_hook:'host_controls_fallback',eligible_defaults_failure:'deny_when_transmission_enabled',inherited_application:'defaults_deny_advisory_feedback',caller_recovery:'model_driven_not_guaranteed'}},
 });});
 server.registerTool('get_spawn_routing_observation',{
  description:'Look up an exact spawn event OR a Hook-issued retry_id in this MCP process (128 calls, 10 minutes). Supply only {client,event} or only {retry_id}. The lookup removes expired observations from the local cache. Original preflight and context_retry outcome are separate; no provider call. Missing records never prove bypass; execution remains not_observed.',
  annotations:{...localMutation,destructiveHint:true},inputSchema:observationSchema
 },async input=>content(input.retry_id!==undefined?observations.lookupRetry(input.retry_id):observations.lookup(input.client,input.event)));
 server.registerTool('prepare_spawn_context',{
  description:'Register a bounded untrusted description for an exact upcoming spawn event in this MCP process for five minutes. Requires enabled automatic policy. No file fetching, execution or permission change. The caller must know the real session/call IDs and exact original invocation; invented IDs do not connect to native Hooks. Revoke the pending description by calling cancel_spawn_context with the same event.'+
   (mode==='decisions'?' Registration is local. An eligible subsequent Hook may send the description to the OpenAI Decisions API.':' Registration is local and the fixture provider uses local rules.'),
  annotations:{...localMutation,idempotentHint:true},
  inputSchema:{...hookSchema,description:z.string().max(4000)}
 },async({client,event,description},extra)=>{
  if(codexBound&&client!=='codex')return content({status:'rejected',reason:'policy_source_client_mismatch'});
  const policy=loadAutomaticHookPolicy(env.APTLY_HOOK_POLICY_PATH);
  if(!policy.policy?.enabled)return content({status:'rejected',reason:policy.reason});
  if(['none','unselected'].includes(effectiveTransmission(policy.policy)))return content({status:'rejected',reason:'automatic_transmission_disabled'});
  if(extra.signal.aborted)return content({status:'rejected',reason:'context_cancelled'});
  return content(contexts.register(client,event,description,router.policy.max_summary_bytes));
 });
 server.registerTool('cancel_spawn_context',{
  description:'Revoke one exact registered spawn context and discard its stored description. The cancelled event cannot be registered again in this process. Native execution and any provider request continue independently.',
  annotations:{...localMutation,destructiveHint:true,idempotentHint:true},inputSchema:hookSchema
 },async({client,event})=>content(contexts.cancel(client,event)));
 server.registerTool('recommend_agent',{
  description:'Recommend an allowlisted profile for a supplied task. Advisory only. This tool never inspects host settings, spawns, or authorizes an agent. Optional constraints describe caller-declared choices to preserve; omitted flags leave host settings unknown. This call may update the local request cache and opt-in statistics.'+
   (mode==='decisions'?decisionsAdviceDisclosure:' Uses local fixture rules.'),
  annotations:classificationAnnotations,
  inputSchema:{request_id:z.string().min(1).max(96),client:z.enum(['codex','claude']),task:taskSchema,eligible_profile_ids:z.array(z.string()).min(1).max(20).optional(),constraints:constraintsSchema.optional()}
 },async (input,extra)=>{
  const result=await router.advise(input,extra.signal);
  if(!extra.signal.aborted)await trackStatistics(input.client,{requestId:input.request_id,recommendation:result as unknown as Record<string,unknown>});
  return content({...result,provider:mode});
 });
 server.registerTool('retry_spawn_recommendation',{
  description:'Supply one bounded task description after an Aptly Hook returns needs_context and a retry_id. Use the same MCP process within five minutes; no native call IDs are needed. This call records the retry observation and may update local statistics. Duplicate input reuses its request identity. Changed input conflicts. Never spawns or changes history. If still needs_context/unavailable, stop; do not create another ID. A blocked spawn_application remains advisory. When next_call is supplied, required_fields and next_action describe only missing profile arguments. Apply them only under existing user/host permissions; if forbidden or unclear, stop and report. Existing-agent reuse is an alternative, not proof of applying this recommendation.'+
   (mode==='decisions'?' An eligible retry may send the description to the OpenAI Decisions API for one classification and incur a charge.'+decisionsCancellation:' Uses local fixture rules.'),
  annotations:classificationAnnotations,inputSchema:{retry_id:z.string().regex(/^[a-f0-9]{64}$/),description:z.string().max(4000)}
 },async({retry_id,description},extra)=>{
  let result:Record<string,unknown>;
  try{result=await retries.retry(retry_id,description,extra.signal);}
  catch{result={status:'unavailable',reason:'context_retry_unavailable',application:'advisory_only',retry_id,context_retry_allowed:false};}
  observations.recordRetry(retry_id,result);
  const client=typeof result.profile==='object'&&result.profile&&'client' in result.profile?result.profile.client:undefined;if(client==='codex'||client==='claude')await trackStatistics(client,{requestId:retry_id,recommendation:result});
  return content(result);
 });
 server.registerTool('prepare_fresh_delegation',{
  description:'Prepare a SEPARATE intentional Codex fresh-child call from a completed inherited recommendation. May write a local preparation record and update routing observations and opt-in statistics. No classification or spawn. Use the original Hook retry_id on this process within five minutes. Only when the caller can declare independent work, no user-required inherited history, and complete standalone instructions. Submit all returned next_call.arguments, including model and reasoning_effort, after caller review. Caller review checks arguments, not new user approval. If explicit user choices or higher-priority host instructions forbid either field, require parent-model inheritance, or their applicability is unclear, stop and report; do not submit a profile-omitted call or create another recovery ticket to bypass it. Never use for required/unknown history or to bypass permissions. Explicit choices and the original blocked invocation remain intact. Matching input on the same valid retry ticket can reuse the preparation while policy and profile checks still pass. Changed input conflicts.',
  annotations:localMutation,inputSchema:{retry_id:z.string().regex(/^[a-f0-9]{64}$/),task_name:z.string().min(1).max(128),standalone_task:z.string().min(1).max(12000),
   declaration:z.object({independent_task:z.boolean(),same_task:z.boolean(),original_call_outcome:z.enum(['blocked','executed','unknown']),history_requirement:z.enum(['not_required','required','unknown']),standalone_context_complete:z.boolean()}).strict()}
 },async({retry_id,task_name,standalone_task,declaration},extra)=>{
  const result=retries.prepareFresh(retry_id,task_name,standalone_task,declaration,extra.signal);
  observations.recordFresh(retry_id,result);await trackStatistics('codex',{requestId:retry_id,recommendation:result});return content(result);
 });
 server.registerTool('get_routing_precedence',{
  description:'Explain preserved choices and unknown effective setting sources. Never classifies, reads a transcript, or changes permissions.',annotations:localQuery,inputSchema:hookSchema
 },async({client,event})=>{
  const {precedence,loaded,config}=evidence(client,event);
  return content({...precedence,evidence_status:loaded.reason,configuration_status:config.error??'ok',application:'advisory_only'});
 });
 server.registerTool('route_spawn_hook',{
  description:'Native PreToolUse preflight for supported spawns. Installed policy evaluates unspecified defaults, including inherited calls; application preserves explicit choices, roles, resume and history. Incompatible history yields advice without rewriting. The host executes; optional task never supplies policy. This call records routing observations and can evict older observations at capacity.'+
   (mode==='decisions'?' Eligible calls may send task context to the OpenAI Decisions API and incur a charge.'+decisionsCancellation:' Uses local routing and fixture rules.'),
  annotations:{...classificationAnnotations,destructiveHint:true},
  inputSchema:{...hookSchema,task:taskSchema.optional()}
 },async ({client,event,task},extra)=>{
  observations.begin(client,event);
  if(codexBound&&client!=='codex'){
   observations.record({...initialHookObservation(client,event),status:'preserved',reason:'policy_source_client_mismatch'});
   return {content:[{type:'text',text:'{}'}]};
  }
  if(env.APTLY_HOOK_POLICY_PATH!==undefined){
   const result=await automaticHook({client,event,router,policyPath:env.APTLY_HOOK_POLICY_PATH,signal:extra.signal,context:()=>contexts.lookup(client,event),onObservation:value=>observations.record(value),onNeedsContext:(seed,current)=>retries.register(seed,current),onBlockedAdvice:(seed,current)=>retries.registerAdvice(seed,current)});
   observations.record(result.observation);
   await trackStatistics(client,{event,observation:result.observation as unknown as Record<string,unknown>});
   return {content:[{type:'text',text:JSON.stringify(result.output)}]};
  }
  const input=hookInput({client,event,policy:router.policy});
  if(!input){observations.record({...initialHookObservation(client,event),status:'preserved',reason:'invalid_event'});return {content:[{type:'text',text:'{}'}]};}
  const before=evidence(client,event);
  input.constraints=before.precedence.constraints;
  if(task)input.task=task;
  const recommendation=await router.recommend(input,extra.signal);
  if(extra.signal.aborted){
   // Keep any already committed recommendation distinct from native application.
   const produced=recommendation.status==='recommended';
   observations.record({...initialHookObservation(client,event),status:'preserved',reason:'call_cancelled',request_id:input.request_id,
    classification:recommendation.cached?'cache_hit':typeof recommendation.latency_ms==='number'?'provider_requested':'local_outcome',
    recommendation:produced?'produced':'not_produced',application:produced?'blocked':'not_attempted',
    ...(recommendation.profile_id?{profile_id:recommendation.profile_id}:{})});
   return {content:[{type:'text',text:'{}'}]};
  }
  // Revalidate binding, expiry, source fingerprints and operator configuration
  // after an asynchronous provider call. A changed source cannot enable apply.
  const after=evidence(client,event);
  const apply=before.config.mode==='apply'&&!before.config.error&&!after.config.error&&after.config.mode==='apply'&&
   before.config.context_path===after.config.context_path&&before.precedence.status==='eligible'&&after.precedence.status==='eligible'&&
   before.loaded.fingerprint===after.loaded.fingerprint&&JSON.stringify(before.loaded.context)===JSON.stringify(after.loaded.context);
  const output=hookOutput({client,event,recommendation,mode:apply?'apply':'shadow',compatibilityVerified:apply,policy:router.policy});
  observations.record({...initialHookObservation(client,event),status:output.hookSpecificOutput?'arguments_updated':'preserved',
   reason:output.hookSpecificOutput?'legacy_arguments_updated':recommendation.status==='recommended'?'legacy_application_blocked':recommendation.reason,
   classification:recommendation.cached?'cache_hit':typeof recommendation.latency_ms==='number'?'provider_requested':'local_outcome',
   recommendation:recommendation.status==='recommended'?'produced':'not_produced',
   application:output.hookSpecificOutput?'arguments_updated':recommendation.status==='recommended'?'blocked':'not_attempted',
   ...(recommendation.profile_id?{profile_id:recommendation.profile_id}:{}),request_id:input.request_id});
  return {content:[{type:'text',text:JSON.stringify(output)}]};
 });
 return server;
}
export async function serve(options?:ServerOptions){const server=createServer(options);await server.connect(new StdioServerTransport());return server;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await serve();}catch{process.stderr.write('aptly: server_configuration_error\n');process.exitCode=1;}
}
