// Systems with projects (CASE first): the project pill in the header, the project picker and the full-screen
// projects view. Everything here is read-only: picking a project tells the server (which tells TARS), and every
// action goes through TARS as a message the user sends.
import { NavArrowDown, Search, WarningTriangle, Xmark } from 'iconoir-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { ProjectHealthRing3D } from '@/components/Scene3D'
import { StateDetail, type Task } from '@/components/Systems'
import { agentKey, nodeState, VERB, type FlowData, type FlowEvent, type System } from '@/lib/useFlow'
import {
  findProject,
  HUB_ORDERS,
  openTasks,
  orderFor,
  STATUS_LABEL,
  type PR,
  type Project,
  type ProjectTask,
  type Rule,
  type SystemStatus,
  type TaskStatus,
} from '@/lib/useProjects'

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

function ago(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    // A date without time (CASE's `updated`): count calendar days in local time.
    const [y, mo, d] = iso.split('-').map(Number)
    const today = new Date(now)
    const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(y, mo - 1, d).getTime()) / 86_400_000)
    return days <= 0 ? 'hoy' : days === 1 ? 'ayer' : `hace ${days} d`
  }
  const t = Date.parse(iso)
  if (!t) return ''
  const m = Math.round((now - t) / 60_000)
  if (m < 1) return 'ahora'
  if (m < 60) return `hace ${m} min`
  const h = Math.round(m / 60)
  if (h < 48) return `hace ${h} h`
  return `hace ${Math.round(h / 24)} d`
}

/** Esc closes the top layer only: a capture listener on window runs before the HUD's own keys. */
function useEscape(on: boolean, close: () => void) {
  const cb = useRef(close)
  cb.current = close
  useEffect(() => {
    if (!on) return
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      cb.current()
    }
    window.addEventListener('keydown', f, true)
    return () => window.removeEventListener('keydown', f, true)
  }, [on])
}

const Chip = ({ children, tone = 'dim', title }: { children: ReactNode; tone?: 'dim' | 'teal' | 'amber' | 'red' | 'ok'; title?: string }) => {
  const c = {
    dim: 'border-hud-line text-hud-dim',
    teal: 'border-hud-teal/40 text-hud-teal',
    amber: 'border-hud-amber/50 bg-hud-amber/10 text-hud-amber',
    red: 'border-hud-danger/50 bg-hud-danger/10 text-hud-danger',
    ok: 'border-hud-ok/40 text-hud-ok',
  }[tone]
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-label whitespace-nowrap ${c}`}>
      {children}
    </span>
  )
}

// block: CASE prevents it (red); warn: CASE warns about it (amber); info: neutral.
const ruleTone = (r: Rule) => (r.level === 'block' ? 'red' : r.level === 'warn' ? 'amber' : 'dim')

/** SAMPLE, stale or error marks of a status, so fictional or old data never passes for live. */
export function SourceMarks({ st }: { st?: SystemStatus }) {
  if (!st) return null
  return (
    <>
      {st.source === 'sample' && (
        <Chip tone="amber" title={`Estos proyectos son datos de ejemplo ficticios.${st.error ? `\n${st.error}` : ''}`}>
          EJEMPLO
        </Chip>
      )}
      {(st.data?.errors.length ?? 0) > 0 && (
        <Chip title={st.data!.errors.map((e) => `${e.vault}: ${e.message}`).join('\n')}>
          {st.data!.errors.length} {st.data!.errors.length === 1 ? 'aviso de vault' : 'avisos de vault'}
        </Chip>
      )}
      {st.stale && (
        <Chip tone="amber" title={st.error ?? ''}>
          desactualizado
        </Chip>
      )}
      {st.source === 'error' && (
        <Chip tone="red" title={st.error ?? ''}>
          no disponible
        </Chip>
      )}
    </>
  )
}

const PrLink = ({ pr }: { pr: PR }) =>
  pr ? (
    pr.url ? (
      <a href={pr.url} target="_blank" rel="noreferrer" className="text-hud-teal hover:underline" onClick={(e) => e.stopPropagation()}>
        PR{pr.number != null ? ` #${pr.number}` : ''}
        {pr.state !== 'unknown' ? ` · ${pr.state}` : ''}
      </a>
    ) : (
      <span>
        PR{pr.number != null ? ` #${pr.number}` : ''}
        {pr.state !== 'unknown' ? ` · ${pr.state}` : ''}
      </span>
    )
  ) : null

// ---------- header pill ----------

/** `◆ CASE · billing-api ▾`, with the vault, the git provider and the project's rules. Always visible. */
export function ProjectPill({ system, st, slug, onPick }: { system: System; st?: SystemStatus; slug?: string; onPick: () => void }) {
  const p = findProject(st, slug)
  const vault = st?.data?.vaults.find((v) => v.id === p?.vault)?.name
  const warn = p?.rules.filter((r) => r.level !== 'info') ?? []
  return (
    <div className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={onPick}
        title={`${system.name}: proyecto activo (pulsa para cambiar)${p ? `
${[vault, p.git_provider].filter(Boolean).join(' · ')}` : ''}`}
        className="hud-glass-pill flex shrink-0 items-center gap-2 rounded-full !border-hud-teal/40 !bg-hud-teal/[0.10] py-1.5 pr-3 pl-3.5 text-small text-hud-fg transition-colors hover:!border-hud-teal/75 focus-visible:outline-2 focus-visible:outline-hud-teal"
      >
        <span className="size-2 shrink-0 rotate-45 bg-hud-teal shadow-[0_0_8px_var(--color-hud-teal)]" aria-hidden />
        <span className="hidden font-semibold tracking-wide sm:inline">{system.name}</span>
        <span className="hidden text-hud-faint sm:inline">·</span>
        <span className={`max-w-[180px] truncate ${p ? '' : 'text-hud-amber'}`}>{slug ?? 'Elegir proyecto'}</span>
        <NavArrowDown width="1em" height="1em" strokeWidth={2} className="shrink-0 text-hud-dim" />
      </button>
      <span className="hidden min-w-0 items-center gap-1.5 overflow-hidden lg:flex">
        {vault && <span className="hidden 2xl:inline-flex"><Chip>{vault}</Chip></span>}
        {p?.git_provider && <span className="hidden 2xl:inline-flex"><Chip>{p.git_provider}</Chip></span>}
        {warn.length > 0 && (
          <Chip tone={warn.some((r) => r.level === 'block') ? 'red' : 'amber'} title={warn.map((r) => r.text).join('\n')}>
            <WarningTriangle width="1em" height="1em" strokeWidth={2} />
            <span className="max-w-[200px] truncate">{warn[0].text}</span>
            {warn.length > 1 && <span>+{warn.length - 1}</span>}
          </Chip>
        )}
        <SourceMarks st={st} />
      </span>
    </div>
  )
}

// ---------- picker ----------

/** Projects grouped by vault, with a search box and the open tasks of each. */
function ProjectList({ st, slug, onPick, autoFocus = false }: { st?: SystemStatus; slug?: string; onPick: (slug: string) => void; autoFocus?: boolean }) {
  const [q, setQ] = useState('')
  const data = st?.data
  const shown = useMemo(() => {
    const f = fold(q.trim())
    return (data?.projects ?? []).filter((p) => !f || fold(`${p.name} ${p.slug} ${p.vault}`).includes(f))
  }, [q, data])
  if (!data) return <p className="px-1 text-small text-hud-faint">{st?.error ?? 'Cargando proyectos…'}</p>
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <label className="flex items-center gap-2 rounded-xl border border-hud-line bg-black/35 px-3 focus-within:border-hud-teal/55">
        <Search width="1em" height="1em" strokeWidth={1.8} className="shrink-0 text-hud-faint" />
        <span className="sr-only">Buscar proyectos</span>
        <input
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && shown.length === 1) onPick(shown[0].slug)
          }}
          placeholder="Buscar proyectos…"
          className="h-10 min-w-0 flex-1 bg-transparent text-small text-hud-fg outline-none placeholder:text-hud-faint"
        />
      </label>
      <div className="hud-scroll min-h-0 flex-1 overflow-y-auto">
        {data.vaults.map((v) => {
          const items = shown.filter((p) => p.vault === v.id)
          if (!items.length) return null
          return (
            <div key={v.id} className="mb-2">
              <div className="hud-label px-1 pt-1 pb-1 text-hud-faint">{v.name}</div>
              {items.map((p) => {
                const on = p.slug === slug
                const n = openTasks(p)
                return (
                  <button
                    key={p.slug}
                    type="button"
                    onClick={() => onPick(p.slug)}
                    aria-current={on || undefined}
                    className={`flex w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors ${on ? 'border-hud-teal/35 bg-hud-teal/12 text-hud-fg' : 'border-transparent text-hud-dim hover:bg-white/[0.05] hover:text-hud-fg'}`}
                  >
                    <span className={`size-1.5 shrink-0 rotate-45 ${on ? 'bg-hud-teal' : 'border border-hud-faint'}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-small font-medium">{p.name}</span>
                      <span className="block truncate text-meta text-hud-faint">
                        {p.prefix ? `${p.prefix} · ` : ''}
                        {p.slug}
                        {p.state && p.state !== 'active' ? ` · ${p.state}` : ''}
                        {p.rules.some((r) => r.level !== 'info') ? ' · ⚠' : ''}
                      </span>
                    </span>
                    <span title="Tareas abiertas" className={`shrink-0 rounded-full px-2 py-0.5 text-meta ${n ? 'bg-white/[0.08] text-hud-fg' : 'text-hud-faint'}`}>
                      {n}
                    </span>
                  </button>
                )
              })}
            </div>
          )
        })}
        {shown.length === 0 && <p className="px-1 py-2 text-small text-hud-faint">Ningún proyecto coincide.</p>}
      </div>
    </div>
  )
}

export function ProjectPicker({ open, system, st, slug, onPick, onClose }: { open: boolean; system?: System; st?: SystemStatus; slug?: string; onPick: (slug: string) => void; onClose: () => void }) {
  useEscape(open, onClose)
  if (!open || !system) return null
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Proyectos de ${system.name}`}
        onMouseDown={(e) => e.stopPropagation()}
        className="hud-glass-modal flex max-h-[70vh] w-full max-w-[440px] flex-col gap-3 rounded-2xl p-4"
      >
        <div className="flex items-center gap-2">
          <h2 className="hud-label text-hud-fg">{system.name} · cambiar proyecto</h2>
          <SourceMarks st={st} />
        </div>
        <ProjectList st={st} slug={slug} autoFocus onPick={(s) => { onPick(s); onClose() }} />
      </div>
    </div>
  )
}

// ---------- orders (what TARS sent to this project) ----------

/** One order with its state as the server computed it (server/orders.py): process, activity, outcome, verification. */
function OrderRow({ t }: { t: Task }) {
  const s = t.state
  return (
    <details className="group rounded-lg px-2 py-1.5 [&[open]]:bg-white/[0.03]">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-small [&::-webkit-details-marker]:hidden">
        <Chip tone={s.tone} title={s.reason || s.label}>
          {t.status === 'running' && <span className="pulse-dot size-1.5 rounded-full bg-current" />}
          <span className="max-w-[320px] truncate">{s.label}</span>
        </Chip>
        {t.hub && <Chip title="Ran in the hub, across every project">hub</Chip>}
        <span className="min-w-0 flex-1 truncate text-hud-dim" title={t.task}>
          {t.task}
        </span>
        <span className="shrink-0 text-meta text-hud-faint">{ago(t.started)}</span>
      </summary>
      <StateDetail t={t} />
    </details>
  )
}

// ---------- full-screen view ----------

const COLUMNS: TaskStatus[] = ['backlog', 'in_progress', 'review', 'blocked']
const COL_TONE: Record<TaskStatus, string> = { backlog: 'text-hud-dim', in_progress: 'text-hud-teal', review: 'text-hud-cyan', blocked: 'text-hud-amber', done: 'text-hud-ok', superseded: 'text-hud-faint' }
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 }
/** Higher priority first, then the most recently updated. */
const byPriority = (a: ProjectTask, b: ProjectTask) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (b.updated ?? '').localeCompare(a.updated ?? '')

function TaskCard({ t, agentName, onOpen }: { t: ProjectTask; agentName: (id: string) => string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`flex w-full flex-col gap-1.5 rounded-xl border border-white/[0.09] bg-white/[0.045] p-3 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.09)] transition-colors hover:border-hud-teal/45 hover:bg-hud-teal/[0.06] focus-visible:outline-2 focus-visible:outline-hud-teal ${t.status === 'superseded' ? 'opacity-60' : ''}`}
    >
      <span className="flex items-center gap-1.5 font-mono text-meta text-hud-teal/85">
        <span title={`Prioridad ${t.priority}`} className={`size-1.5 rounded-full ${t.priority === 'high' ? 'bg-hud-amber' : t.priority === 'medium' ? 'bg-hud-teal/70' : 'bg-hud-faint/60'}`} />
        {t.id}
      </span>
      <span className="line-clamp-3 text-small font-medium text-hud-fg">{t.title}</span>
      <span className="flex flex-wrap gap-x-2 text-meta text-hud-faint">
        {t.agent && <span className="text-hud-dim">{agentName(t.agent)}</span>}
        {t.pr && <PrLink pr={t.pr} />}
        <span>{ago(t.updated)}</span>
      </span>
    </button>
  )
}

function TaskDetail({ t, agentName, onAsk, onClose }: { t: ProjectTask; agentName: (id: string) => string; onAsk: (text: string) => void; onClose: () => void }) {
  useEscape(true, onClose)
  const order = orderFor(t)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Tarea ${t.id}`} onMouseDown={(e) => e.stopPropagation()} className="hud-glass-modal w-full max-w-[480px] rounded-2xl p-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-meta text-hud-teal/85">{t.id}</div>
            <h3 className="text-body font-semibold text-hud-fg">{t.title}</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="rounded-lg p-1 text-hud-dim hover:text-hud-fg">
            <Xmark width="1.2em" height="1.2em" strokeWidth={1.8} />
          </button>
        </div>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-small">
          <dt className="text-hud-faint">Estado</dt>
          <dd className={COL_TONE[t.status]}>{STATUS_LABEL[t.status]}</dd>
          <dt className="text-hud-faint">Prioridad</dt>
          <dd className={t.priority === 'high' ? 'text-hud-amber' : 'text-hud-dim'}>{t.priority === 'high' ? 'Alta' : t.priority === 'medium' ? 'Media' : 'Baja'}</dd>
          <dt className="text-hud-faint">Asignada a</dt>
          <dd className="text-hud-dim">{t.agent ? agentName(t.agent) : '—'}</dd>
          <dt className="text-hud-faint">Rama</dt>
          <dd className="truncate font-mono text-meta text-hud-dim">{t.branch || '—'}</dd>
          <dt className="text-hud-faint">Pull request</dt>
          <dd className="text-hud-dim">{t.pr ? <PrLink pr={t.pr} /> : '—'}</dd>
          <dt className="text-hud-faint">Actualizada</dt>
          <dd className="text-hud-dim">
            {t.updated ? (
              <>
                {t.updated} <span className="text-hud-faint">({ago(t.updated)})</span>
              </>
            ) : (
              '—'
            )}
          </dd>
        </dl>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onAsk(order)}
            className="rounded-full bg-hud-teal px-4 py-1.5 text-small font-semibold text-slate-950 transition-opacity hover:opacity-90"
            title="Coloca la orden en la caja de texto; no se envía hasta que pulses enviar"
          >
            Preguntar a TARS: «{order}»
          </button>
        </div>
      </div>
    </div>
  )
}

function Section({ title, extra, children, className = '' }: { title: string; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`hud-glass rounded-2xl p-4 ${className}`}>
      <div className="mb-2.5 flex items-center gap-2">
        <h3 className="hud-label text-hud-faint">{title}</h3>
        {extra}
      </div>
      {children}
    </section>
  )
}

/** Activity of the system's agents in this project: which skill is working in each session (a skill counts as active
 *  until another starts or the turn ends) and the last things they did. */
function useAgentActivity(events: FlowEvent[], system: string, project?: string) {
  return useMemo(() => {
    const mine = events.filter((e) => e.system === system && project && e.project === project)
    const bySession = new Map<string, string>()
    const last = new Map<string, FlowEvent>()
    for (const e of mine) {
      // done: the turn ended. back with no agent: a subagent returned and no skill was active before it.
      if (e.kind === 'done' || (e.kind === 'back' && !e.agent)) bySession.delete(e.session)
      else if (e.agent) {
        bySession.set(e.session, e.agent)
        last.set(e.agent, e)
      }
    }
    return { working: new Set(bySession.values()), last, recent: mine.slice(-14).reverse() }
  }, [events, system, project])
}

export function ProjectView({
  open,
  system,
  st,
  slug,
  tasks,
  flow,
  events,
  busy,
  paused = false,
  onPick,
  onAsk,
  onClose,
}: {
  open: boolean
  system?: System
  st?: SystemStatus
  slug?: string
  tasks: Task[]
  flow: FlowData
  events: FlowEvent[]
  busy: boolean
  /** Another layer (the command palette) is on top: Esc belongs to it. */
  paused?: boolean
  onPick: (slug: string) => void
  onAsk: (text: string) => void
  onClose: () => void
}) {
  const [sel, setSel] = useState<ProjectTask | null>(null)
  const [, tick] = useState(0)
  useEscape(open && !sel && !paused, onClose)
  useEffect(() => {
    if (!open) return
    const id = window.setInterval(() => tick((x) => x + 1), 2000) // keeps "active" and "x min ago" current
    return () => clearInterval(id)
  }, [open])
  const p: Project | undefined = findProject(st, slug)
  const activity = useAgentActivity(events, system?.id ?? '', slug)
  if (!open || !system) return null

  const agentName = (id: string) => system.agents.find((a) => a.id === id)?.name ?? id
  const vault = st?.data?.vaults.find((v) => v.id === p?.vault)?.name
  const current = p?.tasks.find((t) => t.id === p.current_task)
  // Orders sent to this project, plus the hub's (across every project: never filtered by the active project).
  const orders = tasks.filter((t) => t.system === system.id && ((!!slug && t.project === slug) || t.hub))
  // The state of an order is not the state of a task: a task's state comes only from CASE's status. Next to the
  // current task we show how its latest order went (matched by --task-id, or by its id in the order's text).
  const lastOrder = (id: string) =>
    orders.find((t) => t.task_ref === id) ?? orders.find((t) => !t.task_ref && t.task.toUpperCase().split(/[^A-Z0-9_-]+/).includes(id.toUpperCase()))
  const currentOrder = current ? lastOrder(current.id) : undefined
  const closed = (p?.tasks.filter((t) => t.status === 'done' || t.status === 'superseded') ?? []).sort(byPriority)
  const now = Date.now()

  return (
    <div role="dialog" aria-modal="true" aria-label={`Proyectos de ${system.name}`} className="fixed inset-0 z-30 flex flex-col bg-hud-bg/75 backdrop-blur-2xl">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hud-line bg-black/20 px-4 py-3 sm:px-6">
        <span className="size-2.5 rotate-45 border-[1.5px] border-hud-teal shadow-[0_0_8px_var(--color-hud-teal)]" aria-hidden />
        <h2 className="font-display text-lead font-semibold tracking-[0.2em] text-hud-fg">{system.name}</h2>
        {p && (
          <span className="flex min-w-0 items-center gap-2 text-small text-hud-dim">
            <ProjectHealthRing3D
              tasks={p.tasks}
              judgeTone={orders[0]?.state.tone ?? 'teal'}
              title={`Salud del proyecto: ${p.tasks.filter((t) => t.status === 'in_progress').length} en curso · ${p.tasks.filter((t) => t.status === 'review').length} revisión · ${p.tasks.filter((t) => t.status === 'blocked').length} bloqueadas · ${p.tasks.filter((t) => t.status === 'done').length} hechas`}
            />
            <span className="truncate font-medium text-hud-fg">{p.name}</span>
            {p.prefix && <Chip>{p.prefix}</Chip>}
            {vault && <Chip>{vault}</Chip>}
            {p.git_provider && <Chip>{p.git_provider}</Chip>}
          </span>
        )}
        <SourceMarks st={st} />
        {system.hub && (
          <span className="ml-auto flex items-center gap-2" aria-label="Hub: todos los proyectos">
            <span className="hud-label hidden text-hud-faint md:inline">Hub global</span>
            {HUB_ORDERS.map((o) => (
              <button
                key={o.id}
                type="button"
                title={`${o.hint}. Coloca «${o.text}» en la caja de texto; tú decides cuándo enviarlo.`}
                onClick={() => onAsk(o.text)}
                className="hud-glass-pill rounded-full !border-hud-teal/40 px-3.5 py-1.5 text-meta text-hud-teal transition-colors hover:!border-hud-teal/75 hover:bg-hud-teal/15"
              >
                {o.label}
              </button>
            ))}
          </span>
        )}
        <button type="button" onClick={onClose} className={`${system.hub ? '' : 'ml-auto '}hud-glass-pill flex items-center gap-2 rounded-full px-3.5 py-1.5 text-meta text-hud-dim transition-colors hover:text-hud-fg`}>
          Cerrar <kbd className="rounded border border-hud-line px-1 text-label">Esc</kbd>
        </button>
      </header>

      <div className="hud-scroll grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 sm:px-6 lg:grid-cols-[248px_minmax(0,1fr)_292px] lg:overflow-hidden">
        {/* Left: projects by vault. Picking one makes it the active project (not while TARS is answering). */}
        <aside className="hud-glass flex min-h-0 flex-col gap-2.5 rounded-2xl p-3.5 lg:overflow-hidden" aria-label="Proyectos">
          <h3 className="hud-label px-1 text-hud-faint">Proyectos</h3>
          {busy && <p className="px-1 text-meta text-hud-amber">TARS está respondiendo: cambia de proyecto cuando termine.</p>}
          <div className="flex min-h-0 max-h-[40vh] flex-1 flex-col lg:max-h-none">
            <ProjectList st={st} slug={slug} onPick={onPick} />
          </div>
        </aside>

        {/* Centre: rules, current task, orders, tasks by status, repositories. */}
        <main className="hud-scroll flex min-h-0 flex-col gap-4 lg:overflow-y-auto lg:pr-1">
          {!p ? (
            <p className="text-small text-hud-faint">{st?.data ? 'Elige un proyecto a la izquierda.' : (st?.error ?? 'Cargando…')}</p>
          ) : (
            <>
              {p.rules.length > 0 && (
                <div className="flex flex-wrap gap-2" aria-label="Reglas del proyecto">
                  {p.rules.map((r, i) => (
                    <Chip key={i} tone={ruleTone(r)}>
                      {r.level !== 'info' && <WarningTriangle width="1em" height="1em" strokeWidth={2} />}
                      {r.text}
                    </Chip>
                  ))}
                </div>
              )}

              <Section title="Tarea actual">
                {current ? (
                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                    <button type="button" onClick={() => setSel(current)} className="min-w-0 flex-1 text-left">
                      <div className="font-mono text-meta text-hud-teal/85">{current.id}</div>
                      <div className="text-body font-semibold text-hud-fg">{current.title}</div>
                      <div className="mt-1 flex flex-wrap gap-x-3 text-meta text-hud-dim">
                        <span className={COL_TONE[current.status]}>{STATUS_LABEL[current.status]}</span>
                        {current.agent && <span>{agentName(current.agent)}</span>}
                        {current.branch && <span className="font-mono">{current.branch}</span>}
                        {current.pr && <PrLink pr={current.pr} />}
                      </div>
                      {currentOrder && (
                        <div className="mt-2 flex items-center gap-2 text-meta text-hud-faint">
                          Última orden
                          <Chip tone={currentOrder.state.tone} title={currentOrder.state.reason || currentOrder.state.label}>
                            {currentOrder.status === 'running' && <span className="pulse-dot size-1.5 rounded-full bg-current" />}
                            <span className="max-w-[320px] truncate">{currentOrder.state.label}</span>
                          </Chip>
                          <span>{ago(currentOrder.started)}</span>
                        </div>
                      )}
                    </button>
                    <button type="button" onClick={() => onAsk(orderFor(current))} className="hud-glass-pill shrink-0 rounded-full !border-hud-teal/40 px-3.5 py-1.5 text-meta text-hud-teal transition-colors hover:bg-hud-teal/15">
                      Preguntar a TARS: «{orderFor(current)}»
                    </button>
                  </div>
                ) : (
                  <p className="text-small text-hud-faint">Ninguna tarea en curso.</p>
                )}
              </Section>

              <Section title="Órdenes" extra={<span className="text-meta text-hud-faint">enviadas por TARS a este proyecto y al hub</span>}>
                {orders.length ? orders.slice(0, 8).map((t) => <OrderRow key={t.id} t={t} />) : <p className="text-small text-hud-faint">Aún no hay órdenes para este proyecto.</p>}
              </Section>

              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {COLUMNS.map((c) => {
                  const items = p.tasks.filter((t) => t.status === c).sort(byPriority)
                  return (
                    <div key={c} className="hud-glass flex min-w-0 flex-col gap-2.5 rounded-2xl p-3">
                      <div className={`hud-label flex items-center justify-between px-1 ${COL_TONE[c]}`}>
                        <span>{STATUS_LABEL[c]}</span>
                        <span className="text-hud-faint">{items.length}</span>
                      </div>
                      {items.map((t) => (
                        <TaskCard key={t.id} t={t} agentName={agentName} onOpen={() => setSel(t)} />
                      ))}
                      {!items.length && <div className="rounded-xl border border-dashed border-hud-line px-2.5 py-3 text-meta text-hud-faint">Vacío</div>}
                    </div>
                  )
                })}
              </div>
              {closed.length > 0 && (
                <details className="text-small">
                  <summary className="cursor-pointer text-meta text-hud-faint hover:text-hud-dim">
                    Cerradas: {closed.filter((t) => t.status === 'done').length} hechas · {closed.filter((t) => t.status === 'superseded').length} sustituidas
                  </summary>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {closed.map((t) => (
                      <TaskCard key={t.id} t={t} agentName={agentName} onOpen={() => setSel(t)} />
                    ))}
                  </div>
                </details>
              )}

              <Section title="Repositorios">
                {p.repos.length ? (
                  <ul className="flex flex-col gap-1.5">
                    {p.repos.map((r) => (
                      <li key={r.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small">
                        {r.url ? (
                          <a href={r.url} target="_blank" rel="noreferrer" className="font-semibold text-hud-fg hover:text-hud-teal hover:underline">
                            {r.name}
                          </a>
                        ) : (
                          <span className="font-semibold text-hud-fg">{r.name}</span>
                        )}
                        {r.provider && <Chip>{r.provider}</Chip>}
                        {r.branch ? <span className="font-mono text-meta text-hud-dim">{r.branch}</span> : <span className="text-meta text-hud-faint">solo local</span>}
                        {r.branch && !r.url && <span className="text-meta text-hud-faint">sin remoto origin</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-small text-hud-faint">Sin repositorios configurados.</p>
                )}
              </Section>
            </>
          )}
        </main>

        {/* Right: the system's agents (skills) live in this project, then journal and research. */}
        <aside className="hud-scroll flex min-h-0 flex-col gap-4 lg:overflow-y-auto lg:pr-1" aria-label="Agentes y notas">
          <Section title="Agentes">
            <ul className="flex flex-col gap-1.5">
              {system.agents.map((a) => {
                const working = activity.working.has(a.id) || nodeState(agentKey(system.id, a.id), flow, now) === 'active'
                const last = activity.last.get(a.id)
                return (
                  <li key={a.id} className="flex items-start gap-2 text-small">
                    <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${working ? 'pulse-dot bg-hud-amber' : last ? 'bg-hud-teal/70' : 'bg-hud-faint/50'}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className={working ? 'font-medium text-hud-amber' : 'text-hud-fg'}>{a.name}</span>
                      {working && <span className="text-meta text-hud-amber"> · trabajando</span>}
                      {last && (
                        <span className="block truncate font-mono text-meta text-hud-faint" title={last.detail}>
                          {VERB[last.kind] ?? last.kind} {last.detail}
                        </span>
                      )}
                    </span>
                  </li>
                )
              })}
            </ul>
            {activity.recent.length > 0 && (
              <ol className="mt-3 flex flex-col gap-1 border-t border-hud-line pt-2">
                {activity.recent.map((e, i) => (
                  <li key={i} className="truncate font-mono text-meta text-hud-faint" title={e.detail}>
                    <span className="text-hud-dim">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>{' '}
                    <span className="text-hud-teal/80">{e.agent ? agentName(e.agent) : system.name}</span> {VERB[e.kind] ?? e.kind} {e.detail}
                  </li>
                ))}
              </ol>
            )}
          </Section>
          <Section title="Diario">
            {p?.journal.length ? (
              <ul className="flex flex-col gap-2">
                {p.journal.map((j, i) => (
                  <li key={i} className="text-small">
                    <div className="text-meta text-hud-faint">{j.date}</div>
                    <div className="text-hud-dim">{j.summary}</div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-small text-hud-faint">Sin entradas en el diario.</p>
            )}
          </Section>
          <Section title="Investigación">
            {p?.research.length ? (
              <ul className="flex flex-col gap-1.5">
                {p.research.map((r, i) => (
                  <li key={i} className="flex gap-2 text-small">
                    <span className="min-w-0 flex-1 text-hud-dim">{r.title}</span>
                    <span className="shrink-0 text-meta text-hud-faint">{r.date}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-small text-hud-faint">Sin notas de investigación.</p>
            )}
          </Section>
        </aside>
      </div>

      {sel && <TaskDetail t={sel} agentName={agentName} onAsk={onAsk} onClose={() => setSel(null)} />}
    </div>
  )
}
