/** Unit tests for the dsh-plugin-ptc-doc host half. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  POLICY_EVENT,
  SUBAGENT_MODEL_SELECTION_NS,
  apply,
  collectAllowedModelRoutes,
  readDisabledProviders,
  resolveDshHome,
  sessionHasModelSelectionPolicy,
  userModelSelectionEnabled,
} from '../lib/index.js'

async function withDshHome(fn) {
  const previous = process.env.DSH_HOME
  const dir = mkdtempSync(join(tmpdir(), 'ptc-doc-test-'))
  process.env.DSH_HOME = dir
  try {
    return await fn(dir)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  }
}

function makeSession({ preset = 'ptc-doc', origin, events = [] } = {}) {
  const appended = []
  return {
    header: {
      agentPreset: preset,
      ...(origin === undefined ? {} : { origin }),
    },
    appended,
    snapshotEvents: () => events,
    append(type, data) {
      const event = { type, data, seq: events.length }
      events.push(event)
      appended.push(event)
      return event
    },
  }
}

function makeLlm(providers = [
  { id: 'provider-a', models: [{ id: 'm1' }, { id: 'm2' }] },
  { id: 'provider-b', models: [{ id: 'm3' }] },
]) {
  const calls = []
  return {
    calls,
    listProviders: () => providers.map(({ id }) => ({ id, name: id })),
    listModels: async (id) => {
      calls.push(id)
      const provider = providers.find(entry => entry.id === id)
      if (provider.error !== undefined) throw provider.error
      return provider.models
    },
  }
}

function makeCtx({ llm, settings, sessions, presets, warnings } = {}) {
  const listeners = new Map()
  const collected = warnings ?? []
  const logger = { warn: message => { collected.push(String(message)) } }
  const ctx = {
    logger,
    get(name) {
      if (name === 'llm') return llm
      if (name === 'settings') return settings
      if (name === 'sessions') return sessions
      if (name === 'agentPresets') return presets
      return undefined
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
  }
  return {
    ctx,
    warnings: collected,
    listeners,
    async emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) await listener(...args)
    },
  }
}

const disabledSettings = {
  describe: () => [{ ns: SUBAGENT_MODEL_SELECTION_NS, value: { enabled: false, allowedModels: [] } }],
}
const enabledSettings = {
  describe: () => [
    { ns: 'other', value: {} },
    { ns: SUBAGENT_MODEL_SELECTION_NS, value: { enabled: true, allowedModels: [{ provider: 'provider-a', model: 'm1' }] } },
  ],
}

test('collectAllowedModelRoutes gathers advertised routes, skipping disabled and failing providers', async () => {
  const failures = []
  const llm = makeLlm([
    { id: 'provider-a', models: [{ id: 'm1' }, { id: 'm2' }, { id: 'm1' }] },
    { id: 'provider-b', error: new Error('no credential') },
    { id: 'provider-c', models: [{ id: 'm3' }] },
    { id: 'provider-disabled', models: [{ id: 'm4' }] },
  ])
  const routes = await collectAllowedModelRoutes(llm, {
    disabledProviders: new Set(['provider-disabled']),
    onProviderError: (provider, error) => failures.push([provider, error.message]),
  })
  assert.deepEqual(routes, [
    { provider: 'provider-a', model: 'm1' },
    { provider: 'provider-a', model: 'm2' },
    { provider: 'provider-c', model: 'm3' },
  ])
  assert.deepEqual(failures, [['provider-b', 'no credential']])
  assert.deepEqual(llm.calls, ['provider-a', 'provider-b', 'provider-c'])
})

test('readDisabledProviders tolerates missing, empty, malformed, and valid state files', async () => {
  await withDshHome((dir) => {
    assert.deepEqual([...readDisabledProviders()], [])
    writeFileSync(join(dir, 'provider-disable.json'), JSON.stringify({
      disabled: ['nvidia', '', 7, 'nvidia', 'deepseek-official'],
    }))
    assert.deepEqual([...readDisabledProviders()], ['nvidia', 'deepseek-official'])
    writeFileSync(join(dir, 'provider-disable.json'), '{not json')
    assert.deepEqual([...readDisabledProviders()], [])
  })
})

test('resolveDshHome honors DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '  ' }).endsWith('.dsh'), true)
  assert.equal(resolveDshHome({ DSH_HOME: '~/custom' }).endsWith(join('custom')), true)
  assert.equal(resolveDshHome({ DSH_HOME: './relative' }).endsWith(join('relative')), true)
})

test('sessionHasModelSelectionPolicy detects only a recorded policy event', () => {
  assert.equal(sessionHasModelSelectionPolicy(makeSession()), false)
  assert.equal(sessionHasModelSelectionPolicy(makeSession({
    events: [{ type: POLICY_EVENT, data: { allowedModels: [{ provider: 'a', model: 'b' }] } }],
  })), true)
})

test('userModelSelectionEnabled reads the effective settings form tolerantly', () => {
  assert.equal(userModelSelectionEnabled(makeCtx({ settings: enabledSettings }).ctx), true)
  assert.equal(userModelSelectionEnabled(makeCtx({ settings: disabledSettings }).ctx), false)
  assert.equal(userModelSelectionEnabled(makeCtx().ctx), false)
  assert.equal(userModelSelectionEnabled(makeCtx({
    settings: { describe: () => { throw new Error('broken settings') } },
  }).ctx), false)
})

test('agent/created records every advertised route for a ptc-doc Session without a policy', async () => {
  await withDshHome(async () => {
    const llm = makeLlm()
    const sessions = new Map()
    const harness = makeCtx({ llm, settings: disabledSettings, sessions })
    apply(harness.ctx, { presets: ['ptc-doc'] })
    const session = makeSession()
    await harness.emit('agent/created', { agent: { session } })
    assert.deepEqual(session.appended.map(event => event.type), [POLICY_EVENT])
    assert.deepEqual(session.appended[0].data, {
      allowedModels: [
        { provider: 'provider-a', model: 'm1' },
        { provider: 'provider-a', model: 'm2' },
        { provider: 'provider-b', model: 'm3' },
      ],
    })
    assert.equal(harness.warnings.length, 0)
  })
})

test('an existing policy, an enabled setting, other presets, and child Sessions are left alone', async () => {
  await withDshHome(async () => {
    const llm = makeLlm()
    const disabledHarness = makeCtx({ llm, settings: disabledSettings })
    apply(disabledHarness.ctx, { presets: ['ptc-doc'] })

    const existing = makeSession({
      events: [{ type: POLICY_EVENT, data: { allowedModels: [{ provider: 'provider-a', model: 'm1' }] } }],
    })
    await disabledHarness.emit('agent/created', { agent: { session: existing } })
    assert.equal(existing.appended.length, 0)

    const other = makeSession({ preset: 'standard' })
    await disabledHarness.emit('agent/created', { agent: { session: other } })
    assert.equal(other.appended.length, 0)

    const child = makeSession({ origin: 'subagent' })
    await disabledHarness.emit('agent/created', { agent: { session: child } })
    assert.equal(child.appended.length, 0)

    const enabledHarness = makeCtx({ llm, settings: enabledSettings })
    apply(enabledHarness.ctx, { presets: ['ptc-doc'] })
    const restricted = makeSession()
    await enabledHarness.emit('agent/created', { agent: { session: restricted } })
    assert.equal(restricted.appended.length, 0)
  })
})

test('no advertised routes leaves the Session restricted and warns once', async () => {
  await withDshHome(async () => {
    const llm = makeLlm([])
    const harness = makeCtx({ llm, settings: disabledSettings })
    apply(harness.ctx, { presets: ['ptc-doc'] })
    const first = makeSession()
    const second = makeSession()
    await harness.emit('agent/created', { agent: { session: first } })
    await harness.emit('agent/created', { agent: { session: second } })
    assert.equal(first.appended.length, 0)
    assert.equal(second.appended.length, 0)
    assert.equal(harness.warnings.length, 1)
    assert.match(harness.warnings[0], /no advertised provider models/)
  })
})

test('append failures warn without rejecting agent creation', async () => {
  await withDshHome(async () => {
    const llm = makeLlm()
    const harness = makeCtx({ llm, settings: disabledSettings })
    apply(harness.ctx, { presets: ['ptc-doc'] })
    const session = makeSession()
    session.append = () => { throw new Error('session closed') }
    await harness.emit('agent/created', { agent: { session } })
    assert.equal(harness.warnings.length, 1)
    assert.match(harness.warnings[0], /could not record subagent model-selection policy: session closed/)
  })
})

test('a blank-Session preset switch to ptc-doc records the policy on the next microtask', async () => {
  await withDshHome(async () => {
    const llm = makeLlm()
    const session = makeSession({ preset: 'standard' })
    const sessions = new Map([['session-1', session]])
    const presetCtx = {
      presetForSession: () => 'standard',
    }
    const harness = makeCtx({ llm, settings: disabledSettings, sessions, presets: presetCtx })
    apply(harness.ctx, { presets: ['ptc-doc'] })

    await harness.emit('agent-preset/selected', 'session-1', 'ptc-doc')
    assert.equal(session.appended.length, 0)
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(session.appended.map(event => event.type), [POLICY_EVENT])
  })
})

test('an empty preset list disables the host half', async () => {
  const harness = makeCtx({ llm: makeLlm(), settings: disabledSettings })
  apply(harness.ctx, { presets: [] })
  assert.equal(harness.listeners.size, 0)
})
