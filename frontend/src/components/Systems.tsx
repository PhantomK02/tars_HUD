// The hub: agent systems (from systems/*/system.toml) with their live state, and the tasks TARS delegated (from the
// orchestrator's task registry). Everything here reads files through the backend; nothing calls the model.
import { Plus } from 'iconoir-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { iconPath } from '@/lib/icons'
import { agentKey, nodeState, sysKey, type FlowData, type System } from '@/lib/useFlow'

export type Task = {
  id: string
  system: string
  project?: string | null
  session_id?: string
  task: string
  status: 'running' | 'done' | 'failed'
  started: string
  finished: string | null
  result: string
  outcome?: 'done' | 'blocked' | 'needs_confirmation' | 'unconfirmed' | 'interrupted' | 'failed' | null
  reason?: string
  verify?: { ok: boolean; result?: 'passed' | 'failed' | 'skipped' | 'error'; code: number | null; output: string } | null
  /** Ran in the system's hub (delegate.py --hub): across every project, never filtered by the active one. */
  hub?: boolean
  /** The project's task this order works on (delegate.py --task-id), e.g. BIL-013. */
  task_ref?: string | null
  /** Computed by the server from the process, the session transcript and the outcome (server/orders.py). */
  state: OrderState
}

export type OrderTone = 'teal' | 'amber' | 'red' | 'ok' | 'dim'
export type OrderState = { key: string; label: string; tone: OrderTone; reason: string; since: number | null }
/** Tones that call for attention: they raise a notice (toast, and voice unless muted) when a task enters them. */
export const ALERT_TONES: OrderTone[] = ['amber', 'red']
export const TONE_TEXT: Record<OrderTone, string> = { teal: 'text-hud-teal', amber: 'text-hud-amber', red: 'text-hud-danger', ok: 'text-hud-ok', dim: 'text-hud-dim' }

/** Tasks of other projects than the picked one are hidden (tasks without a project always show). */
export const inActiveProject = (t: { system: string; project?: string | null }, active: Record<string, string>) =>
  !active[t.system] || !t.project || t.project === active[t.system]

const REPO_DOCS = 'https://github.com/PhantomK02/tars_HUD#add-your-own-system'

export function useSystems(onError: (m: string) => void) {
  const [systems, setSystems] = useState<System[]>([])
  useEffect(() => {
    fetch('/api/systems')
      .then((r) => r.json())
      .then(setSystems)
      .catch(() => onError('No se pudieron cargar los sistemas de agentes.'))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return systems
}

/** Task registry with each task's state, re-read every few seconds (files and processes on the server, never a model
 *  call). Calls `onChange` when a task seen before changes state (not on the first load). */
export function useTasks(onChange: (t: Task, before: OrderState) => void) {
  const [tasks, setTasks] = useState<Task[]>([])
  const seen = useRef<Record<string, OrderState>>({})
  const cb = useRef(onChange)
  cb.current = onChange
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const list: Task[] = await (await fetch('/api/tasks')).json()
        if (!alive) return
        for (const t of list) {
          const before = seen.current[t.id]
          if (before && before.key !== t.state.key) cb.current(t, before)
          seen.current[t.id] = t.state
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

function SystemCard({ s, flow, project, onOpen }: { s: System; flow: FlowData; project?: string; onOpen?: () => void }) {
  const now = Date.now()
  const st = nodeState(sysKey(s.id), flow, now)
  const tone = st === 'active' ? 'text-hud-amber' : st === 'done' ? 'text-hud-ok' : 'text-hud-faint'
  const open = onOpen
    ? {
        role: 'button',
        tabIndex: 0,
        onClick: onOpen,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onOpen()
          }
        },
      }
    : {}
  return (
    <div
      title={onOpen ? `${s.description}

Abrir la vista de proyectos` : s.description}
      {...open}
      className={`hud-glass rounded-2xl p-3.5 transition-[border-color,box-shadow,transform] duration-300 ${
        st === 'active' ? '!border-hud-amber/45 shadow-[inset_0_1px_0_rgba(255,220,160,0.22),0_0_28px_rgba(245,177,76,0.14)]' : ''
      } ${onOpen ? 'cursor-pointer hover:border-hud-teal/45 focus-visible:outline-2 focus-visible:outline-hud-teal' : ''}`}
    >
      <div className="flex items-center gap-2.5">
        <span className={`grid size-8 shrink-0 place-items-center rounded-xl border border-hud-line bg-white/[0.04] ${st === 'active' ? 'text-hud-amber' : 'text-hud-teal'}`}>
          <Icon name={s.icon} className="size-[17px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="truncate text-small font-semibold text-hud-fg">{s.name}</div>
            <div className={`shrink-0 text-meta ${tone}`}>
              {st === 'active' ? 'Trabajando' : st === 'done' ? 'Listo' : 'En reposo'}
            </div>
          </div>
          {s.projects && <div className="truncate text-meta text-hud-dim">Proyecto · {project ?? 'sin seleccionar'}</div>}
        </div>
      </div>
      {s.agents.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {s.agents.map((a) => {
            const as = nodeState(agentKey(s.id, a.id), flow, now)
            return (
              <span
                key={a.id}
                className={`rounded-lg border px-2 py-0.5 text-label transition-colors duration-300 ${
                  as === 'active'
                    ? 'border-hud-amber/60 bg-hud-amber/20 font-semibold text-amber-200'
                    : as === 'done'
                      ? 'border-hud-teal/35 bg-hud-teal/[0.08] text-hud-fg'
                      : 'border-white/[0.08] bg-white/[0.025] text-hud-dim'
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

/** The task's state and its reason (verification output when it failed). Shared by the hub and the projects view. */
export function StateDetail({ t }: { t: Task }) {
  const s = t.state
  return (
    <>
      {s.reason && s.reason !== s.label && <p className={`mt-1 pl-3.5 text-meta ${TONE_TEXT[s.tone]}`}>{s.reason}</p>}
      {t.verify && !t.verify.ok && t.verify.output && (
        <pre className="mt-1 ml-3.5 max-h-32 overflow-auto rounded bg-black/30 p-1.5 font-mono text-label whitespace-pre-wrap text-hud-dim">{t.verify.output}</pre>
      )}
      {t.result && <p className="mt-1 line-clamp-6 pl-3.5 text-meta whitespace-pre-wrap text-hud-dim">{t.result}</p>}
    </>
  )
}

function TaskRow({ t, name }: { t: Task; name: string }) {
  const s = t.state
  const tone = TONE_TEXT[s.tone]
  return (
    <details className="group rounded-lg px-1 py-1.5 [&[open]]:bg-white/[0.03]">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-small [&::-webkit-details-marker]:hidden">
        <span className={`size-1.5 shrink-0 rounded-full bg-current ${tone} ${t.status === 'running' ? 'pulse-dot' : ''}`} />
        <span className="min-w-0 flex-1 truncate text-hud-dim" title={t.task}>
          {t.task}
        </span>
        <span className={`max-w-[45%] shrink-0 truncate text-meta ${tone}`} title={s.reason || s.label}>
          {s.label}
        </span>
      </summary>
      <div className="mt-1.5 pl-3.5 text-meta text-hud-faint">
        {name}
        {t.project ? ` · ${t.project}` : t.hub ? ' · hub' : ''} · {t.started.replace('T', ' ').slice(0, 16)}
      </div>
      <StateDetail t={t} />
    </details>
  )
}

/** Systems and tasks. Used as the left rail on wide screens and inside the drawer on small ones. */
export function Hub({ systems, flow, tasks, active = {}, onOpen }: { systems: System[]; flow: FlowData; tasks: Task[]; active?: Record<string, string>; onOpen?: (system: string) => void }) {
  const name = (id: string) => systems.find((s) => s.id === id)?.name ?? id
  tasks = tasks.filter((t) => inActiveProject(t, active))
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <h2 className="hud-label px-1 text-hud-faint">Sistemas de agentes</h2>
      {systems.map((s) => (
        <SystemCard key={s.id} s={s} flow={flow} project={active[s.id]} onOpen={s.projects && onOpen ? () => onOpen(s.id) : undefined} />
      ))}
      {systems.length === 0 && <p className="text-small text-hud-faint">No hay sistemas en systems/.</p>}
      <a
        href={REPO_DOCS}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-2 rounded-2xl border border-dashed border-hud-line px-3.5 py-2.5 text-small text-hud-faint transition-colors hover:border-hud-teal/45 hover:text-hud-fg"
      >
        <Plus width="1em" height="1em" strokeWidth={1.8} /> Conectar otro sistema
      </a>
      <div className="hud-glass mt-1 flex min-h-0 flex-1 flex-col rounded-2xl p-3.5">
        <h2 className="hud-label mb-1.5 text-hud-faint">Órdenes recientes</h2>
        <div className="hud-scroll min-h-0 flex-1 overflow-y-auto">
          {tasks.length ? tasks.slice(0, 12).map((t) => <TaskRow key={t.id} t={t} name={name(t.system)} />) : <p className="py-1 text-small text-hud-faint">Sin órdenes delegadas todavía.</p>}
        </div>
      </div>
    </div>
  )
}
