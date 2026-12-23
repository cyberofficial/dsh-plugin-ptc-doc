/**
 * Host half of dsh-plugin-ptc-doc: subagent provider/model selection for the
 * `ptc-doc` agent preset.
 *
 * DeepSeek Harness gates model-facing child route selection behind a per-Session
 * `subagent/model-selection-policy` event. The Host's
 * `subagent-model-selection-settings` owner records that event only when the
 * user has enabled "Model selection" under Plugins > Subagent, and that
 * preference ships disabled. A Session without the event may list and select
 * only its own parent route, so an agent in PTC mode + dsh-doc could not route
 * teammates to any other configured provider.
 *
 * This plugin records a policy for sessions composed from a watched preset
 * (default `ptc-doc`) containing every provider/model route the running LLM
 * runtime currently advertises. It leaves an existing policy alone, so an
 * enabled Subagent model selection setting still restricts routes, and it
 * leaves child sessions alone, since the built-in owner copies the parent's
 * policy into them. Providers switched off through dsh-plugin-provider-disable
 * (its `provider-disable.json` under DSH_HOME) are skipped when that file is
 * present.
 *
 * @module dsh-plugin-ptc-doc
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Plugin name used for the cordis row and log lines. */
export const name = 'dsh-plugin-ptc-doc'

/**
 * `llm` supplies the provider/model catalog. The built-in settings owner has no
 * hard dependency here because its effective preference is read through the
 * optional `settings` service instead.
 */
export const inject = ['llm']

/** Host settings namespace whose enabled state owns the built-in allowlist. */
export const SUBAGENT_MODEL_SELECTION_NS = 'subagent-model-selection-settings'

/** Durable Session event understood by tool-subagent's discovery and executor. */
export const POLICY_EVENT = 'subagent/model-selection-policy'

/** Agent presets whose sessions receive the automatic route policy. */
export const DEFAULT_PRESETS = ['ptc-doc']

/** State file written by dsh-plugin-provider-disable. */
const PROVIDER_DISABLE_FILE = 'provider-disable.json'

/**
 * Expand a leading `~`, `~/`, or `~\\` to the user's home directory.
 * @param {string} value - raw path.
 * @returns {string} expanded path.
 */
function expandHome(value) {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

/**
 * Resolve the harness home exactly like dsh-plugin-provider-disable does:
 * `$DSH_HOME` when set and non-blank, else `~/.dsh`.
 * @param {NodeJS.ProcessEnv} [env] - environment to consult.
 * @returns {string} absolute home directory.
 */
export function resolveDshHome(env = process.env) {
  const override = env.DSH_HOME
  const selected = typeof override === 'string' && override.trim() !== ''
    ? override
    : join(homedir(), '.dsh')
  return resolve(expandHome(selected))
}

/**
 * Read provider ids switched off through dsh-plugin-provider-disable. A missing,
 * unreadable, or malformed state file yields an empty set, matching that
 * plugin's tolerant reads.
 * @param {NodeJS.ProcessEnv} [env] - environment to consult.
 * @returns {Set<string>} provider ids to leave out of the policy.
 */
export function readDisabledProviders(env = process.env) {
  try {
    const path = join(resolveDshHome(env), PROVIDER_DISABLE_FILE)
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    const list = Array.isArray(parsed?.disabled) ? parsed.disabled : []
    return new Set(list.filter(id => typeof id === 'string' && id.length > 0))
  } catch {
    return new Set()
  }
}

/**
 * Whether the Session log already recorded a model-selection policy. The
 * projection applies only the first policy event, so an existing one is final.
 * @param {object | undefined} session - Session to inspect.
 * @returns {boolean} whether a policy event is present.
 */
export function sessionHasModelSelectionPolicy(session) {
  if (typeof session?.snapshotEvents !== 'function') return false
  return session.snapshotEvents().some(event => event?.type === POLICY_EVENT)
}

/**
 * Whether the user enabled the Host's Subagent model selection preference with
 * a non-empty route list. Reading the settings form is best-effort: without
 * that service (non-Web composition) or when it cannot describe namespaces, the
 * preference is treated as off, which is its shipped default.
 * @param {object} ctx - plugin context.
 * @returns {boolean} whether the built-in allowlist owns policy recording.
 */
export function userModelSelectionEnabled(ctx) {
  const settings = ctx.get('settings')
  if (typeof settings?.describe !== 'function') return false
  try {
    const row = settings.describe({ redactSecrets: true })
      .find(item => item?.ns === SUBAGENT_MODEL_SELECTION_NS)
    return row?.value?.enabled === true
  } catch {
    return false
  }
}

/**
 * Collect every advertised provider/model route, skipping disabled providers
 * and providers whose model listing fails. Routes are deduplicated and kept in
 * provider advertisement order.
 * @param {object} llm - `ctx.llm` runtime.
 * @param {object} [options] - collection options.
 * @param {Set<string>} [options.disabledProviders] - provider ids to skip.
 * @param {(provider: string, error: unknown) => void} [options.onProviderError] - per-provider failure reporter.
 * @returns {Promise<Array<{ provider: string, model: string }>>} exact routes.
 */
export async function collectAllowedModelRoutes(llm, options = {}) {
  const disabled = options.disabledProviders ?? new Set()
  const routes = []
  const seen = new Set()
  const providers = typeof llm?.listProviders === 'function' ? llm.listProviders() : []
  for (const provider of Array.isArray(providers) ? providers : []) {
    const providerId = provider?.id
    if (typeof providerId !== 'string' || providerId.length === 0 || disabled.has(providerId)) continue
    let models
    try {
      if (typeof llm.listModels !== 'function') continue
      models = await llm.listModels(providerId)
    } catch (error) {
      options.onProviderError?.(providerId, error)
      continue
    }
    for (const model of Array.isArray(models) ? models : []) {
      const modelId = model?.id
      if (typeof modelId !== 'string' || modelId.length === 0) continue
      const key = `${providerId}\0${modelId}`
      if (seen.has(key)) continue
      seen.add(key)
      routes.push({ provider: providerId, model: modelId })
    }
  }
  return routes
}

/**
 * Read the preset an Agent currently runs: the Session projection when the
 * preset roster serves it, else the creation header.
 * @param {object} ctx - plugin context.
 * @param {object} agent - live Agent.
 * @returns {string | undefined} preset id.
 */
function currentPreset(ctx, agent) {
  const presets = ctx.get('agentPresets')
  if (typeof presets?.presetForSession === 'function') {
    try {
      const seen = presets.presetForSession(agent.session)
      if (typeof seen === 'string' && seen.length > 0) return seen
    } catch {
      // Fall through to the immutable header.
    }
  }
  const headerPreset = agent.session?.header?.agentPreset
  return typeof headerPreset === 'string' && headerPreset.length > 0 ? headerPreset : undefined
}

/**
 * Ensure one watched Session records a full route policy. Existing policies win;
 * an enabled Subagent model selection setting wins; child sessions are left to
 * the built-in parent-policy copy.
 * @param {object} ctx - plugin context.
 * @param {object} session - Session to authorize.
 * @param {string | undefined} presetId - preset the Session runs.
 * @param {Set<string>} watched - watched preset ids.
 * @param {{ warn: Function } | undefined} logger - host logger.
 * @param {{ warnedNoRoutes: boolean }} state - per-plugin warning latch.
 */
async function ensureSessionPolicy(ctx, session, presetId, watched, logger, state) {
  if (session === undefined || session === null) return
  if (presetId === undefined || !watched.has(presetId)) return
  if (session.header?.origin === 'subagent') return
  if (sessionHasModelSelectionPolicy(session)) return
  if (userModelSelectionEnabled(ctx)) return
  const llm = ctx.get('llm')
  if (llm === undefined) return
  const routes = await collectAllowedModelRoutes(llm, {
    disabledProviders: readDisabledProviders(),
  })
  if (routes.length === 0) {
    if (!state.warnedNoRoutes) {
      state.warnedNoRoutes = true
      logger?.warn?.(
        'ptc-doc: no advertised provider models are available yet; subagent route'
        + ' selection stays limited to the current route',
      )
    }
    return
  }
  // The catalog read awaited: another listener may have recorded a policy meanwhile.
  if (sessionHasModelSelectionPolicy(session)) return
  if (userModelSelectionEnabled(ctx)) return
  session.append(POLICY_EVENT, { allowedModels: routes })
}

/**
 * Mount the host half.
 * @param {object} ctx - plugin context.
 * @param {{ presets?: readonly string[] }} [config] - watched presets (default `ptc-doc`).
 */
export function apply(ctx, config = {}) {
  const configured = Array.isArray(config?.presets) ? config.presets : DEFAULT_PRESETS
  const watched = new Set(configured.filter(id => typeof id === 'string' && id.length > 0))
  if (watched.size === 0) return
  const logger = ctx.logger
  const state = { warnedNoRoutes: false }
  const report = (message, error) => {
    logger?.warn?.(`ptc-doc: ${message}: ${error instanceof Error ? error.message : String(error)}`)
  }

  ctx.on('agent/created', async ({ agent } = {}) => {
    try {
      if (agent?.session === undefined) return
      await ensureSessionPolicy(ctx, agent.session, currentPreset(ctx, agent), watched, logger, state)
    } catch (error) {
      report('could not record subagent model-selection policy', error)
    }
  })

  // A blank Session may switch preset after creation. The preset registry
  // emits this while the selecting append is still publishing, so defer the
  // policy append until that publication boundary has closed.
  ctx.on('agent-preset/selected', (sessionId, presetId) => {
    if (!watched.has(presetId)) return
    queueMicrotask(() => {
      try {
        const session = ctx.get('sessions')?.get?.(sessionId)
        if (session === undefined) return
        void ensureSessionPolicy(ctx, session, presetId, watched, logger, state)
          .catch(error => report('could not record subagent model-selection policy', error))
      } catch (error) {
        report('could not record subagent model-selection policy', error)
      }
    })
  })
}
