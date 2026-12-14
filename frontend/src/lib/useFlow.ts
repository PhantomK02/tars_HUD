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
export const sysKey = (s: string) => `s:${s}`
export const agentKey = (s: string, a: string) => `a:${s}:${a}`

export const VERB: Record<string, string> = {
  task: 'gets the task',
  read: 'reads',
  search: 'searches',
  write: 'writes',
  command: 'runs',
  web: 'browses',
  agent: 'starts an agent',
  skill: 'takes over',
  back: 'takes over again after',
  mcp: 'uses',
  other: 'works',
  done: 'done',
  delegate: 'delegates to',
  answer: 'answers',
  ask: 'got your request',
}

/** Node state at `now`: active within ACTIVE_MS of its last event, or while its system runs. */
export function nodeState(key: string, f: FlowData, now: number): NodeState {
  const n = f.nodes[key]
  if (n && now - n.last < ACTIVE_MS) return 'active'
  if (key.startsWith('s:')) {
    const id = key.slice(2)
    if (Object.entries(f.running).some(([k, v]) => v && k.startsWith(`${id}:`))) return 'active'
  }
  return n?.hits ? 'done' : 'idle'
}

export const isLive = (f: FlowData) => Object.entries(f.running).some(([k, v]) => v && k !== 'tars')

type Last = { at: number; kind: string; text: string; who: string }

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
    setNodes((n) => Object.fromEntries(Object.entries(n).filter(([k]) => !Object.keys(activeRef.current).some((s) => k === sysKey(s) || k.startsWith(`a:${s}:`)))))
  }, [activeKey])
  const [running, setRunning] = useState<Record<string, boolean>>({})
  const [last, setLast] = useState<Last | null>(null)

  useEffect(() => {
    const byId = (id: string) => systems.find((s) => s.id === id)
    const touch = (keys: string[], detail = '', at = Date.now()) =>
      setNodes((n) => {
        const c = { ...n }
        for (const k of keys) c[k] = { hits: (c[k]?.hits ?? 0) + 1, last: at, detail: detail || c[k]?.detail || '' }
        return c
      })
    const note = (kind: string, text: string, who: string, at = Date.now()) => setLast({ at, kind, text, who })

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
          setEvents([])
          break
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
  return { flow, live, action, events }
}
