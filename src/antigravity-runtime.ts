import { isAbsolute, join } from 'node:path';
import { resolveAntigravityCatalog, resolveAntigravityTierCatalog } from './antigravity-catalog.ts';
import type { AntigravityScope } from './antigravity-catalog.ts';
import { resolveBudgetSettings } from './budget.ts';
import { Router, defaultPolicy } from './core.ts';
import { assertPrivateStatePath } from './files.ts';
import { decisionsProvider, fixtureProvider } from './provider.ts';

export function antigravityRuntime(env: NodeJS.ProcessEnv, scope: AntigravityScope = 'antigravity') {
  const mode = env.ROUTER_PROVIDER ?? 'fixture';
  if (mode !== 'fixture' && mode !== 'decisions') throw new Error('antigravity_provider_invalid');
  const automatic = scope === 'antigravity-automatic';
  const catalog = automatic ? resolveAntigravityTierCatalog() : resolveAntigravityCatalog(env.APTLY_ANTIGRAVITY_MODELS);
  const budget = resolveBudgetSettings(env);
  let ledgerPath: string | undefined;
  let key: string | undefined;

  if (mode === 'decisions') {
    if (env.APTLY_SECRET_BACKEND !== undefined) throw new Error('antigravity_credential_reference_unsupported');
    const stateDir = env.APTLY_ANTIGRAVITY_STATE_DIR;
    if (!stateDir || !isAbsolute(stateDir)) throw new Error('antigravity_state_directory_required');
    ledgerPath = join(stateDir, automatic ? 'antigravity-automatic-ledger.json' : 'antigravity-advisory-ledger.json');
    try { assertPrivateStatePath(ledgerPath); }
    catch { throw new Error('antigravity_state_directory_invalid'); }
    key = env.OPENAI_API_KEY?.trim();
  }

  const router = new Router({
    advisoryScope: scope,
    policy: {
      ...defaultPolicy, ...budget.limits,
      provider_id: mode, catalog_version: catalog.version,
      profiles: catalog.profiles, profile_descriptions: catalog.descriptions,
    },
    budgetConfigurable: true,
    ledgerPath,
    provider: mode === 'fixture' ? fixtureProvider : decisionsProvider({key, descriptions: catalog.descriptions}),
  });
  return {
    router, mode, budget, candidateStatus: catalog.status,
    credentialStatus: mode === 'fixture' ? 'unused_in_fixture' : key ? 'environment' : 'not_configured',
  };
}
