// Live flow of the work behind a request: TARS → agent systems → their agents.
// Fed by server events: TARS's own tool calls ('tool') and what the delegated systems do ('flow', read by the
// server from Claude Code transcripts). The core canvas draws it; nothing here calls the model.
import { useEffect, useRef, useState } from 'react'

import { tarsEvents } from '@/lib/useTars'

export type Agent = { id: string; name: string; icon: string }
export type System = { id: string; name: string; description: string; icon: string; agents: Agent[]; projects?: boolean; configured?: boolean; requires_project?: boolean; hub?: boolean }
/** One thing a delegated system did, kept for the projects view (newest last). */
export type FlowEvent = { at: number; system: string; session: string; project: string | null; agent: string | null; kind: string; detail: string }
export type NodeData = { hits: number; last: number; detail: string }
export type NodeState = 'idle' | 'active' | 'done'
export type FlowData = { systems: System[]; nodes: Record<string, NodeData>; running: Record<string, boolean> }

export const ACTIVE_MS = 3500
const THOUGHT_MS = 8000
export const sysKey = (s: string) => `s:${s}`
export const agentKey = (s: string, a: string) => `a:${s}:${a}`

export const VERB: Record<string, string> = {
  task: 'recibe encargo',
  read: 'lee',
  search: 'busca',
  write: 'edita',
  command: '',
  web: 'consulta',
  agent: 'lanza',
  skill: 'toma el relevo',
  back: 'retoma tras',
  mcp: 'usa',
  status: '',
  thought: '',
  other: 'trabaja en',
  done: 'listo',
  delegate: 'delega en',
  answer: 'responde',
  ask: 'procesando petición',
}

/** Node state at `now`: active within ACTIVE_MS of its last event, or while its system runs. */
export function nodeState(key: string, f: FlowData, now: number): NodeState {
  const n = f.nodes[key]
  if (n && now - n.last < ACTIVE_MS) return 'active'
  if (key.startsWith('a:') && f.running[key]) return 'active'
  if (key.startsWith('s:')) {
    const id = key.slice(2)
    if (Object.entries(f.running).some(([k, v]) => v && k.startsWith(`${id}:`))) return 'active'
  }
  return n?.hits ? 'done' : 'idle'
}

export const isLive = (f: FlowData) => Object.entries(f.running).some(([k, v]) => v && k !== 'tars')

type Last = { at: number; kind: string; text: string; who: string }
type LiveEntry = { system: string; project: string; agent: string | null; message: string; at: number }

/** `active`: project picked per system. Work on other projects of that system is left out of the flow. */
export function useFlow(systems: System[], active: Record<string, string> = {}) {
  const [nodes, setNodes] = useState<Record<string, NodeData>>({})
  const [events, setEvents] = useState<FlowEvent[]>([])
  const activeRef = useRef(active)
  activeRef.current = active

  // Switching project clears that system's lights, which belonged to the previous project.
  const activeKey = JSON.stringify(active)
  const firstKey = useRef(activeKey)
  useEffect(() => {
    if (activeKey === firstKey.current) return
    firstKey.current = activeKey
    const switched = Object.keys(activeRef.current)
    setNodes((n) => Object.fromEntries(Object.entries(n).filter(([k]) => !switched.some((s) => k === sysKey(s) || k.startsWith(`a:${s}:`)))))
    setRunning((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !switched.some((s) => k.startsWith(`${s}:`) || k.startsWith(`a:${s}:`)))))
  }, [activeKey])
  const [running, setRunning] = useState<Record<string, boolean>>({})
  const [last, setLast] = useState<Last | null>(null)
  const [liveMap, setLiveMap] = useState<Record<string, LiveEntry>>({})
  const liveAgentsRef = useRef<Record<string, string>>({})

  useEffect(() => {
    const byId = (id: string) => systems.find((s) => s.id === id)
    const touch = (keys: string[], detail = '', at = Date.now()) =>
      setNodes((n) => {
        const c = { ...n }
        for (const k of keys) c[k] = { hits: (c[k]?.hits ?? 0) + 1, last: at, detail: detail || c[k]?.detail || '' }
        return c
      })
    const note = (kind: string, text: string, who: string, at = Date.now()) =>
      setLast((prev) => {
        // Keep a recent agent reasoning line visible instead of letting fast mechanical tool calls erase it.
        const lowLevel = kind === 'read' || kind === 'search' || kind === 'write' || kind === 'command' || kind === 'other'
        if (lowLevel && prev && prev.kind === 'thought' && at - prev.at < THOUGHT_MS) return prev
        return { at, kind, text, who }
      })

    const onFlow = (ev: any, replay = false) => {
      const at = replay ? Date.parse(ev.t) || 0 : Date.now()
      const sys = byId(ev.system)
      if (!sys) return
      setEvents((list) => [...list.slice(-149), { at, system: ev.system, session: ev.session, project: ev.project ?? null, agent: ev.agent ?? null, kind: ev.kind, detail: ev.detail ?? '' }])
      const picked = activeRef.current[ev.system]
      if (picked && ev.project && ev.project !== picked) return
      const key = `${ev.system}:${ev.session}`
      const agent = sys.agents.find((a) => a.id === ev.agent)
      if (ev.kind === 'done') {
        setRunning((r) => ({ ...r, [key]: false, [`${ev.system}:pending`]: false }))
        touch([sysKey(sys.id)], 'done', at)
      } else {
        if (!replay) setRunning((r) => ({ ...r, [key]: true, [`${ev.system}:pending`]: false }))
        touch(agent ? [sysKey(sys.id), agentKey(sys.id, agent.id)] : [sysKey(sys.id)], ev.detail, at)
      }
      if (!replay) note(ev.kind, ev.detail, agent ? `${sys.name} · ${agent.name}` : sys.name, at)
    }

    const on = (e: Event) => {
      const ev = (e as CustomEvent).detail
      switch (ev.type) {
        case 'turn_start':
          setNodes({})
          setRunning((r) => ({ ...r, tars: true }))
          note('ask', '', 'TARS')
          break
        case 'tool': {
          const m = String(ev.detail ?? '').match(/delegate\.py["']?\s+["']?([\w-]+)/)
          const sys = m && byId(m[1])
          if (sys) {
            setRunning((r) => ({ ...r, [`${sys.id}:pending`]: true }))
            touch([sysKey(sys.id)], 'task received')
            note('delegate', sys.name, 'TARS')
          }
          break
        }
        case 'turn_end':
          setRunning((r) => ({ ...r, tars: false }))
          note('answer', '', 'TARS')
          break
        case 'reset':
          setNodes({})
          setRunning({})
          setLast(null)
          setLiveMap({})
          liveAgentsRef.current = {}
          setEvents([])
          break
        case 'live_status': {
          const sys = byId(ev.system)
          if (!sys) break
          const proj = String(ev.project ?? '')
          const lk = `${ev.system}:${proj}`
          const runKey = `${ev.system}:live-${proj.slice(0, 8)}`
          const prevAgentKey = liveAgentsRef.current[lk]
          const picked = activeRef.current[ev.system]
          const matchesProject = !picked || !proj || proj === picked
          if (ev.active) {
            const at = Date.now()
            const agent = sys.agents.find((a) => a.id === ev.agent)
            const nextAgentKey = agent ? agentKey(sys.id, agent.id) : ''
            setLiveMap((m) => ({
              ...m,
              [lk]: { system: ev.system, project: proj, agent: agent?.id ?? null, message: String(ev.message ?? ''), at },
            }))
            if (matchesProject) {
              setRunning((r) => {
                const next = { ...r, [runKey]: true, [`${ev.system}:pending`]: false }
                if (prevAgentKey && prevAgentKey !== nextAgentKey) next[prevAgentKey] = false
                if (nextAgentKey) next[nextAgentKey] = true
                return next
              })
              if (nextAgentKey) liveAgentsRef.current[lk] = nextAgentKey
              else delete liveAgentsRef.current[lk]
              touch(nextAgentKey ? [sysKey(sys.id), nextAgentKey] : [sysKey(sys.id)], String(ev.message ?? ''), at)
            }
          } else {
            setLiveMap((m) => {
              if (!(lk in m)) return m
              const copy = { ...m }
              delete copy[lk]
              return copy
            })
            delete liveAgentsRef.current[lk]
            setRunning((r) => {
              const next = { ...r, [runKey]: false }
              if (prevAgentKey) next[prevAgentKey] = false
              return next
            })
          }
          break
        }
        case 'flow':
          onFlow(ev)
          break
        case 'flow_recent':
          for (const it of ev.items ?? []) onFlow(it, true)
          break
      }
    }
    tarsEvents.addEventListener('event', on)
    return () => tarsEvents.removeEventListener('event', on)
  }, [systems])

  // Re-render once the last action stops being current, so its line clears.
  const [, tick] = useState(0)
  useEffect(() => {
    if (!last) return
    const id = setTimeout(() => tick((x) => x + 1), ACTIVE_MS + 50)
    return () => clearTimeout(id)
  }, [last, running])

  const flow: FlowData = { systems, nodes, running }
  const live = isLive(flow)
  const current = last && (live || Date.now() - last.at < ACTIVE_MS) ? last : null
  // One line under the core: "Code agents · Tests · runs · node --test".
  const action = current ? [current.who, VERB[current.kind] ?? current.kind, current.text].filter(Boolean).join(' · ') : ''

  // Active structured live-status message (e.g. from CASE's %TEMP%/case-live/<slug>.json), filtered by active project.
  const latestLive = Object.values(liveMap)
    .filter((entry) => {
      const picked = active[entry.system]
      return !picked || !entry.project || entry.project === picked
    })
    .sort((a, b) => b.at - a.at)[0]
  const liveMessage = (() => {
    if (!latestLive || !latestLive.message) return ''
    const sys = systems.find((s) => s.id === latestLive.system)
    if (!sys) return latestLive.message
    const agent = latestLive.agent ? sys.agents.find((a) => a.id === latestLive.agent) : undefined
    const who = agent ? `${sys.name} · ${agent.name}` : sys.name
    return `${who} · ${latestLive.message}`
  })()

  return { flow, live, action, liveMessage, events }
}
