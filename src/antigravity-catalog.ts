import { createHash } from 'node:crypto';
import { isRecord } from './types.ts';
import type { Profile } from './types.ts';

type AntigravityProfile = Profile & { client: 'antigravity' };
export type AntigravityScope = 'antigravity' | 'antigravity-automatic';

// These are CLI model IDs, including their thinking levels. Antigravity
// subagent tiers use a separate catalog and ledger.
const candidates = [
  { id: 'antigravity-simple', model: 'gemini-4-hydrogen-medium',
    description: 'For focused extraction, light edits, formatting, or bounded mechanical changes.' },
  { id: 'antigravity-routine', model: 'gemini-4-carbon-medium',
    description: 'For context-aware writing, bounded implementation, or ordinary code review.' },
  { id: 'antigravity-deep', model: 'gemini-4-neon-medium',
    description: 'For complex debugging, dependency analysis, or architecture and deep review.' },
  { id: 'antigravity-deep-high', model: 'gemini-4-neon-high',
    description: 'Use instead of Neon Medium only when the task explicitly requires detailed reasoning across interacting constraints or subtle failure modes.' },
] as const;

const tierCandidates = [
  { id: 'antigravity-tier-simple', model: 'flash_lite',
    description: 'Native Antigravity tier for focused extraction and small mechanical tasks.' },
  { id: 'antigravity-tier-routine', model: 'flash',
    description: 'Native Antigravity tier for bounded implementation, translation or ordinary review.' },
  { id: 'antigravity-tier-deep', model: 'pro',
    description: 'Native Antigravity tier for architecture, dependency analysis or complex debugging and review.' },
] as const;

export type AntigravityTier = typeof tierCandidates[number]['model'];

export function isAntigravityTier(value: unknown): value is AntigravityTier {
  return tierCandidates.some(({model}) => model === value);
}

export function isAntigravityProfile(value: unknown, scope: AntigravityScope = 'antigravity'): value is AntigravityProfile {
  if (!isRecord(value) || Object.getOwnPropertySymbols(value).length) return false;
  const fields = Object.getOwnPropertyDescriptors(value);
  return Object.keys(fields).length === 3 &&
    ['id', 'client', 'model'].every(key => fields[key]?.enumerable && Object.hasOwn(fields[key], 'value')) &&
    fields.client.value === 'antigravity' &&
    (scope === 'antigravity-automatic' ? tierCandidates : candidates)
      .some(({id, model}) => fields.id.value === id && fields.model.value === model);
}

export function resolveAntigravityCatalog(raw: string | undefined) {
  let models: unknown = [];
  if (raw !== undefined) {
    try {
      if (raw.length > 256) throw new Error();
      models = JSON.parse(raw);
    } catch { throw new Error('antigravity_models_invalid'); }
  }
  if (!Array.isArray(models) || models.length > candidates.length || new Set(models).size !== models.length ||
      models.some(model => !candidates.some(candidate => candidate.model === model))) {
    throw new Error('antigravity_models_invalid');
  }
  const selected = candidates.filter(({model}) => models.includes(model));
  const profiles: AntigravityProfile[] = selected.map(({id, model}) => ({id, client: 'antigravity', model}));
  const descriptions = Object.fromEntries(selected.map(({id, model, description}) => [id, model + '. ' + description]));
  const version = 'antigravity-' + createHash('sha256').update(JSON.stringify({profiles, descriptions})).digest('hex').slice(0, 32);
  const status = raw === undefined ? 'unconfigured' : profiles.length ? 'configured' : 'empty';
  return { profiles, descriptions, version, status };
}

export function resolveAntigravityTierCatalog() {
  const profiles: AntigravityProfile[] = tierCandidates.map(({id, model}) => ({id, client: 'antigravity', model}));
  const descriptions = Object.fromEntries(tierCandidates.map(({id, description}) => [id, description]));
  const version = 'antigravity-tiers-' + createHash('sha256').update(JSON.stringify({profiles, descriptions})).digest('hex').slice(0, 32);
  return { profiles, descriptions, version, status: 'configured' as const };
}
