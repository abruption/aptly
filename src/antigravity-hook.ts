import { createHash } from 'node:crypto';
import { realpathSync, statSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { antigravityRuntime } from './antigravity-runtime.ts';
import { isAntigravityProfile, isAntigravityTier } from './antigravity-catalog.ts';
import type { AntigravityTier } from './antigravity-catalog.ts';
import { isRecord } from './types.ts';

type HookDecision = { decision: 'allow'; overwrite?: { Model: AntigravityTier } };
const preserve: HookDecision = Object.freeze({ decision: 'allow' });
const eventLimit = 64 * 1024;

function workspaceIdentity(event: Record<string, unknown>, enabledPath: string) {
  if (!isAbsolute(enabledPath) || !Array.isArray(event.workspacePaths) || event.workspacePaths.length !== 1) return;
  const workspace = realpathSync(enabledPath);
  // agy can execute command hooks outside the working directory of the
  // invocation. Check its event's cwd and workspace against the operator opt-in.
  const observed = [event.cwd, event.workspacePaths[0]];
  if (!observed.every(path => typeof path === 'string' && isAbsolute(path) && realpathSync(path) === workspace)) return;
  const stat = statSync(workspace, {bigint: true});
  if (stat.isDirectory()) return {workspace, dev: stat.dev, ino: stat.ino};
}

/** Strictly scoped to the observed flat, single-child invocation. */
export async function routeAntigravityHook(value: unknown, {
  env = process.env, signal,
}: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}): Promise<HookDecision> {
  const enabledPath = env.APTLY_ANTIGRAVITY_AUTO_WORKSPACE;
  if (!enabledPath || (env.ROUTER_PROVIDER !== 'decisions' && env.ROUTER_PROVIDER !== 'fixture') || signal?.aborted) return preserve;
  if (!isRecord(value) || value.hookEventName !== 'PreToolUse' ||
      !isRecord(value.toolCall) || value.toolCall.name !== 'invoke_subagent' || !isRecord(value.toolCall.args)) return preserve;

  const args = value.toolCall.args;
  if (args.TypeName !== 'self' || typeof args.Role !== 'string' || typeof args.Prompt !== 'string' ||
      Object.keys(args).some(key => !['TypeName', 'Role', 'Prompt'].includes(key))) return preserve;
  const {conversationId, stepIdx} = value;
  if (typeof conversationId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(conversationId) ||
      typeof stepIdx !== 'number' || !Number.isSafeInteger(stepIdx) || stepIdx < 0) return preserve;

  try {
    const identity = workspaceIdentity(value, enabledPath);
    if (!identity) return preserve;
    const {router} = antigravityRuntime(env, 'antigravity-automatic');
    // One opaque ID per host step. A changed task on the same step conflicts
    // in the shared routing contract instead of spending on a fresh request.
    const request_id = createHash('sha256').update(JSON.stringify([
      'antigravity-automatic-v1', identity.workspace, conversationId, stepIdx,
    ])).digest('hex');
    const result = await router.advise({
      request_id, client: 'antigravity',
      task: {summary: args.Prompt, operation: 'analysis', context_sufficient: Boolean(args.Prompt.trim())},
    }, signal);
    if (signal?.aborted || result.status !== 'recommended' ||
        !isAntigravityProfile(result.profile, 'antigravity-automatic') || !isAntigravityTier(result.profile.model)) return preserve;
    const current = workspaceIdentity(value, enabledPath);
    if (!current || current.workspace !== identity.workspace || current.dev !== identity.dev || current.ino !== identity.ino) return preserve;
    return {decision: 'allow', overwrite: {Model: result.profile.model}};
  } catch {
    return preserve;
  }
}

export async function runAntigravityHook(signal: AbortSignal): Promise<HookDecision> {
  if (!process.env.APTLY_ANTIGRAVITY_AUTO_WORKSPACE) return preserve;
  try {
    const buffer = Buffer.alloc(eventLimit + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(0, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > eventLimit) return preserve;
    const body = new TextDecoder('utf-8', {fatal: true}).decode(buffer.subarray(0, size));
    return await routeAntigravityHook(JSON.parse(body), {signal});
  } catch {
    return preserve;
  }
}
