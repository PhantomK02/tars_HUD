// The hub: agent systems (from systems/*/system.toml) with their live state, and the tasks TARS delegated (from the
// orchestrator's task registry). Everything here reads files through the backend; nothing calls the model.
import { Plus } from 'iconoir-react'
import { useEffect, useRef, useState } from 'react'

import { iconPath } from '@/lib/icons'
import { agentKey, nodeState, sysKey, type FlowData, type System } from '@/lib/useFlow'

export type Task = { id: string; system: string; task: string; status: 'running' | 'done' | 'failed'; started: string; finished: string | null; result: string }

const REPO_DOCS = 'https://github.com/PhantomK02/tars_HUD#add-your-own-system'

export function useSystems(onError: (m: string) => void) {
  const [systems, setSystems] = useState<System[]>([])
  useEffect(() => {
    fetch('/api/systems')
      .then((r) => r.json())
      .then(setSystems)
      .catch(() => onError('Could not load the agent systems.'))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return systems
}

/** Task registry, re-read every few seconds (a file read on the server, never a model call). Calls `onFinish` when a
 *  task seen running finishes. */
export function useTasks(onFinish: (t: Task) => void) {
  const [tasks, setTasks] = useState<Task[]>([])
  const seen = useRef<Record<string, string>>({})
  const cb = useRef(onFinish)
  cb.current = onFinish
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const list: Task[] = await (await fetch('/api/tasks')).json()
        if (!alive) return
        for (const t of list) {
          if (seen.current[t.id] === 'running' && t.status !== 'running') cb.current(t)
          seen.current[t.id] = t.status
        }
        setTasks(list)
      } catch {
        /* the server may be restarting; next poll retries */
      }
    }
    load()
    const id = window.setInterval(load, 4000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])
  return tasks
}

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
    <path d={iconPath(name)} />
  </svg>
)

function SystemCard({ s, flow }: { s: System; flow: FlowData }) {
  const now = Date.now()
  const st = nodeState(sysKey(s.id), flow, now)
  const tone = st === 'active' ? 'text-hud-amber' : st === 'done' ? 'text-hud-ok' : 'text-hud-faint'
  return (
    <div
      title={s.description}
      className={`rounded-2xl border bg-white/[0.035] p-3.5 transition-[border-color,box-shadow] duration-300 ${
        st === 'active' ? 'border-hud-amber/45 shadow-[0_0_28px_rgba(245,177,76,0.12)]' : 'border-hud-line'
      }`}
    >
      <div className="flex items-center gap-2.5">
        <span className={`grid size-8 shrink-0 place-items-center rounded-lg border border-hud-line ${st === 'active' ? 'text-hud-amber' : 'text-hud-teal'}`}>
          <Icon name={s.icon} className="size-[17px]" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-small font-semibold text-hud-fg">{s.name}</div>
          <div className={`text-meta ${tone}`}>{st === 'active' ? 'Working…' : st === 'done' ? 'Done' : 'Idle'}</div>
        </div>
      </div>
      {s.agents.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {s.agents.map((a) => {
            const as = nodeState(agentKey(s.id, a.id), flow, now)
            return (
              <span
                key={a.id}
                className={`rounded-md border px-2 py-1 text-label transition-colors duration-300 ${
                  as === 'active' ? 'border-hud-amber bg-hud-amber text-black' : as === 'done' ? 'border-hud-teal/35 text-hud-fg' : 'border-hud-line text-hud-dim'
                }`}
              >
                {a.name}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}

function TaskRow({ t, name }: { t: Task; name: string }) {
  const tone = t.status === 'running' ? 'text-hud-amber' : t.status === 'done' ? 'text-hud-ok' : 'text-hud-danger'
  return (
    <details className="group rounded-lg px-1 py-1.5 [&[open]]:bg-white/[0.03]">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-small [&::-webkit-details-marker]:hidden">
        <span className={`size-1.5 shrink-0 rounded-full bg-current ${tone} ${t.status === 'running' ? 'pulse-dot' : ''}`} />
        <span className="min-w-0 flex-1 truncate text-hud-dim" title={t.task}>
          {t.task}
        </span>
        <span className={`shrink-0 text-meta ${tone}`}>{t.status === 'running' ? 'running' : t.status}</span>
      </summary>
      <div className="mt-1.5 pl-3.5 text-meta text-hud-faint">
        {name} · {t.started.replace('T', ' ').slice(0, 16)}
      </div>
      {t.result && <p className="mt-1 line-clamp-6 pl-3.5 text-meta whitespace-pre-wrap text-hud-dim">{t.result}</p>}
    </details>
  )
}

/** Systems and tasks. Used as the left rail on wide screens and inside the drawer on small ones. */
export function Hub({ systems, flow, tasks }: { systems: System[]; flow: FlowData; tasks: Task[] }) {
  const name = (id: string) => systems.find((s) => s.id === id)?.name ?? id
  return (
    <div className="flex min-h-0 flex-col gap-2.5">
      <h2 className="hud-label px-0.5 text-hud-faint">Agent systems</h2>
      {systems.map((s) => (
        <SystemCard key={s.id} s={s} flow={flow} />
      ))}
      {systems.length === 0 && <p className="text-small text-hud-faint">No systems found in systems/.</p>}
      <a
        href={REPO_DOCS}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-2 rounded-2xl border border-dashed border-hud-line px-3.5 py-3 text-small text-hud-faint transition-colors hover:border-hud-teal/40 hover:text-hud-fg"
      >
        <Plus width="1em" height="1em" strokeWidth={1.8} /> Connect another system
      </a>
      <div className="mt-1.5 flex min-h-0 flex-1 flex-col rounded-2xl border border-hud-line bg-white/[0.03] p-3">
        <h2 className="hud-label mb-1 text-hud-faint">Tasks</h2>
        <div className="hud-scroll min-h-0 flex-1 overflow-y-auto">
          {tasks.length ? tasks.slice(0, 12).map((t) => <TaskRow key={t.id} t={t} name={name(t.system)} />) : <p className="py-1 text-small text-hud-faint">Nothing delegated yet.</p>}
        </div>
      </div>
    </div>
  )
}
