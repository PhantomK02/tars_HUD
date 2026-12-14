// Projects of the systems that declare a status command (CASE first), and the project picked in each. The server
// runs the command (read-only, no model calls) and caches it; here we only poll: every 60 s, every 10 s while the
// projects view is open. The picked project is saved on the server, which adds it to every message for TARS.
import { useCallback, useEffect, useState } from 'react'

import { tarsEvents } from '@/lib/useTars'

// CASE's status contract (server/schemas/case_status.schema.json). Task states are CASE's, as they are.
export type TaskStatus = 'backlog' | 'in_progress' | 'blocked' | 'review' | 'done' | 'superseded'
export type Priority = 'low' | 'medium' | 'high'
/** state is often `unknown` (no network): then only the link and number are shown. */
export type PR = { number: number | null; url: string; state: 'open' | 'merged' | 'declined' | 'unknown' } | null
/** agent: the assigned agent (who is working right now comes from the live flow). */
export type ProjectTask = { id: string; title: string; status: TaskStatus; priority: Priority; agent: string | null; updated: string | null; branch: string | null; pr: PR }
/** branch and url are null when the repository is not on disk or has no origin remote. */
export type Repo = { name: string; provider: string; branch: string | null; url: string | null }
/** block: CASE prevents it; warn: CASE warns about it. */
export type Rule = { text: string; level: 'info' | 'warn' | 'block' }
export type Project = {
  slug: string
  name: string
  vault: string
  prefix: string
  state: string
  git_provider: string
  rules: Rule[]
  current_task: string | null
  tasks: ProjectTask[]
  repos: Repo[]
  journal: { date: string | null; summary: string }[]
  research: { title: string; date: string | null }[]
}
export type Vault = { id: string; name: string }
/** errors: vaults (or tasks) CASE could not read; the rest still comes through. */
export type StatusData = { schema_version: number | null; generated_at: string; vaults: Vault[]; projects: Project[]; errors: { vault: string; message: string }[] }
/** source: live (the command), sample (not installed: fictional data) or error. stale: last good data, refresh failed. */
export type SystemStatus = { source: 'live' | 'sample' | 'error'; data: StatusData | null; error: string | null; stale: boolean; fetched_at: string }

export const STATUS_LABEL: Record<TaskStatus, string> = { backlog: 'Backlog', in_progress: 'En curso', review: 'Revisión', blocked: 'Bloqueadas', done: 'Hechas', superseded: 'Sustituidas' }
export const CLOSED: TaskStatus[] = ['done', 'superseded']
export const openTasks = (p: Project) => p.tasks.filter((t) => !CLOSED.includes(t.status)).length
export const findProject = (s: SystemStatus | undefined, slug: string | undefined) => (slug ? s?.data?.projects.find((p) => p.slug === slug) : undefined)

/** Orders for a system's hub (work across every project). They only fill the message box; TARS sends them to the
 *  hub (delegate.py --hub) because they span every project. */
export const HUB_ORDERS = [
  { id: 'briefing', label: 'Briefing diario', hint: 'Todos los proyectos: qué avanzó, qué queda pendiente y qué necesita tu atención', text: 'Haz un briefing diario de todos los proyectos de CASE' },
  { id: 'close', label: 'Cerrar el día', hint: 'Todos los proyectos: cierra el día y anota lo pendiente', text: 'Cierra el día de todos los proyectos de CASE' },
]

/** A ready-to-send order for a task, put in the message box (never sent on its own). */
export function orderFor(t: ProjectTask) {
  switch (t.status) {
    case 'backlog':
      return `Implementa ${t.id}`
    case 'in_progress':
      return `¿Cómo va ${t.id}?`
    case 'review':
      return `Revisa ${t.id}`
    case 'blocked':
      return `¿Qué bloquea ${t.id}?`
    case 'superseded':
      return `¿Por qué se sustituyó ${t.id}?`
    default:
      return `Resume lo hecho en ${t.id}`
  }
}

export function useProjects(fast: boolean) {
  const [status, setStatus] = useState<Record<string, SystemStatus>>({})
  const [active, setActive] = useState<Record<string, string>>({})

  const refresh = useCallback(async () => {
    try {
      const j = await (await fetch('/api/projects')).json()
      setStatus(j.systems ?? {})
      setActive(j.active ?? {})
    } catch {
      /* the server may be restarting; next poll retries */
    }
  }, [])

  useEffect(() => {
    refresh()
    const id = window.setInterval(refresh, fast ? 10_000 : 60_000)
    return () => clearInterval(id)
  }, [fast, refresh])

  useEffect(() => {
    const on = (e: Event) => {
      const ev = (e as CustomEvent).detail
      if (ev.type === 'hello' && ev.active_projects) setActive(ev.active_projects)
      else if (ev.type === 'active_project') setActive((a) => ({ ...a, [ev.system]: ev.project }))
    }
    tarsEvents.addEventListener('event', on)
    return () => tarsEvents.removeEventListener('event', on)
  }, [])

  return { status, active, refresh }
}
