// Conversation with TARS over the backend WebSocket. The model is only called when the user sends a message.
import { useCallback, useEffect, useRef, useState } from 'react'

import { voice } from './voice'

export type Part = { kind: 'text'; text: string } | { kind: 'tool'; name: string; detail: string }
export type Perm = { id: string; who?: string; tool: string; detail: string; state: 'pending' | 'allowed' | 'denied' }
export type QuestionOption = { label: string; description?: string }
export type QuestionItem = { question: string; header?: string; options?: QuestionOption[]; multiSelect?: boolean }
export type Questionnaire = {
  id: string
  questions: QuestionItem[]
  state: 'pending' | 'answered' | 'dismissed'
  answers?: Record<string, string>
}
export type Msg =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'tars'; parts: Part[]; streaming: boolean; foot?: string }
  | { id: number; role: 'notice'; text: string; err?: boolean }
  | { id: number; role: 'perm'; perm: Perm }
  | { id: number; role: 'questionnaire'; q: Questionnaire }

export type Status = { link: boolean; model: string; turns: number; totalCost: number; busy: boolean }

function basename(s: string) {
  const clean = s.replace(/["'`]/g, '').trim()
  const parts = clean.split(/[/\\]/)
  return parts[parts.length - 1] || clean
}

/** Human-readable single-line Spanish status for what TARS is doing right now (overwrites in place). */
function describeTool(name: string, detail = ''): string {
  const raw = detail.replace(/^[a-z_]+:\s*/i, '').trim()
  const low = raw.toLowerCase()
  switch (name) {
    case 'Read':
      return raw ? `Leyendo ${basename(raw)}…` : 'Leyendo un fichero…'
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
      return raw ? `Actualizando ${basename(raw)}…` : 'Editando un fichero…'
    case 'Grep':
    case 'Glob':
      return raw ? `Buscando «${raw.slice(0, 48)}»…` : 'Buscando en el proyecto…'
    case 'WebSearch':
    case 'WebFetch':
      return 'Consultando en la web…'
    case 'Bash':
    case 'PowerShell': {
      if (low.includes('delegate.py') && low.includes('--projects')) return 'Consultando proyectos…'
      if (low.includes('delegate.py') && low.includes('--status')) return 'Comprobando el estado de una orden…'
      if (low.includes('delegate.py') && low.includes('--hub')) return 'Lanzando orden global…'
      if (low.includes('delegate.py')) {
        const m = raw.match(/delegate\.py\s+([a-z0-9_-]+)/i)
        return m ? `Delegando orden en ${m[1].toUpperCase()}…` : 'Delegando orden en el sistema…'
      }
      if (low.includes('case.py')) return 'Consultando el estado de CASE…'
      if (/[a-z]:[/\\]|\/(?:users|home|mnt)\/|^\$|\b(?:token|secret|password|bearer|api_key)\b/i.test(raw)) {
        return 'Ejecutando comando…'
      }
      const short = raw.split(/\s+/).slice(0, 4).join(' ').slice(0, 48)
      return short ? `Ejecutando ${short}…` : 'Ejecutando comando…'
    }
    default:
      return raw ? `${name}: ${raw.slice(0, 56)}…` : `Usando ${name}…`
  }
}

let nextId = 1

/** Every raw server event, for views that follow the work (the flow). */
export const tarsEvents = new EventTarget()

export function useTars(onError: (message: string) => void) {
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [status, setStatus] = useState<Status>({ link: false, model: '—', turns: 0, totalCost: 0, busy: false })
  const [activity, setActivity] = useState('')
  const ws = useRef<WebSocket | null>(null)
  const errRef = useRef(onError)
  errRef.current = onError

  const patchLastTars = (fn: (m: Extract<Msg, { role: 'tars' }>) => Extract<Msg, { role: 'tars' }>) =>
    setMsgs((list) => {
      const i = list.findLastIndex((m) => m.role === 'tars' && m.streaming)
      if (i < 0) return list
      const copy = list.slice()
      copy[i] = fn(list[i] as Extract<Msg, { role: 'tars' }>)
      return copy
    })

  const ensureTars = () =>
    setMsgs((list) => (list.some((m) => m.role === 'tars' && m.streaming) ? list : [...list, { id: nextId++, role: 'tars', parts: [], streaming: true }]))

  useEffect(() => {
    let retry = 0
    let closed = false
    let timer: number | undefined

    const applyStatus = (s: any) =>
      setStatus((prev) => ({
        ...prev,
        model: s.model ?? prev.model,
        turns: s.turns ?? prev.turns,
        totalCost: s.total_cost ?? prev.totalCost,
        busy: s.busy ?? prev.busy,
      }))

    const handle = (ev: any) => {
      switch (ev.type) {
        case 'hello': {
          const restored: Msg[] = (ev.history ?? []).map((m: any): Msg =>
            m.role === 'user'
              ? { id: nextId++, role: 'user', text: m.text }
              : m.role === 'hud'
                ? { id: nextId++, role: 'notice', text: m.text }
                : { id: nextId++, role: 'tars', parts: [{ kind: 'text', text: m.text }], streaming: false },
          )
          setMsgs(restored)
          applyStatus(ev)
          break
        }
        case 'turn_start':
          voice.cancel()
          // kind "report": a background order ended and TARS reports it unprompted; not something the user typed.
          setMsgs((list) => [
            ...list,
            ev.kind === 'report' ? { id: nextId++, role: 'notice', text: ev.text } : { id: nextId++, role: 'user', text: ev.text },
            { id: nextId++, role: 'tars', parts: [], streaming: true },
          ])
          setActivity(ev.kind === 'report' ? 'Preparando resumen de la orden…' : 'Analizando tu petición…')
          setStatus((s) => ({ ...s, busy: true }))
          break
        case 'delta':
          ensureTars()
          setActivity('Redactando respuesta…')
          patchLastTars((m) => {
            const parts = m.parts.slice()
            const last = parts[parts.length - 1]
            if (last?.kind === 'text') parts[parts.length - 1] = { kind: 'text', text: last.text + ev.text }
            else parts.push({ kind: 'text', text: ev.text })
            return { ...m, parts }
          })
          if (document.visibilityState === 'visible') voice.feed(ev.text)
          break
        case 'tool':
          ensureTars()
          setActivity(describeTool(ev.name, ev.detail ?? ''))
          patchLastTars((m) => ({ ...m, parts: [...m.parts, { kind: 'tool', name: ev.name, detail: ev.detail ?? '' }] }))
          break
        case 'permission':
          setActivity(`${ev.who ? `${ev.who} pide` : 'Esperando'} permiso (${ev.tool})…`)
          setMsgs((list) => [...list, { id: nextId++, role: 'perm', perm: { id: ev.id, who: ev.who, tool: ev.tool, detail: ev.detail, state: 'pending' } }])
          voice.feed(`${ev.who ? `${ev.who} pide` : 'Necesito tu'} permiso para continuar.\n\n`)
          voice.flush()
          break
        case 'permission_done':
          setActivity(ev.allowed ? 'Permiso concedido, continuando…' : 'Permiso denegado…')
          setMsgs((list) =>
            list.map((m) => (m.role === 'perm' && m.perm.id === ev.id ? { ...m, perm: { ...m.perm, state: ev.allowed ? 'allowed' : 'denied' } } : m)),
          )
          break
        case 'questionnaire':
          setActivity('Esperando tus respuestas al cuestionario…')
          setMsgs((list) => [
            ...list,
            { id: nextId++, role: 'questionnaire', q: { id: ev.id, questions: ev.questions ?? [], state: 'pending' } },
          ])
          voice.feed('Tengo unas preguntas para que elijas antes de seguir.\n\n')
          voice.flush()
          break
        case 'questionnaire_done':
          setActivity(ev.answers ? 'Procesando tus respuestas…' : 'Cuestionario cancelado…')
          setMsgs((list) =>
            list.map((m) =>
              m.role === 'questionnaire' && m.q.id === ev.id
                ? { ...m, q: { ...m.q, state: ev.answers ? 'answered' : 'dismissed', answers: ev.answers ?? undefined } }
                : m,
            ),
          )
          break
        case 'turn_end': {
          const foot = [
            ev.cost != null ? `$${Number(ev.cost).toFixed(4)}` : '',
            ev.duration_ms ? `${(ev.duration_ms / 1000).toFixed(1)} s` : '',
            ev.is_error && ev.subtype ? ev.subtype : '',
          ]
            .filter(Boolean)
            .join(' · ')
          patchLastTars((m) => ({ ...m, streaming: false, foot }))
          setActivity('')
          voice.flush()
          applyStatus({ ...ev, busy: false })
          break
        }
        case 'error':
          errRef.current(ev.message)
          break
        case 'reset':
          setActivity('')
          setMsgs([{ id: nextId++, role: 'notice', text: 'New conversation. TARS starts without the previous context.' }])
          applyStatus(ev)
          break
      }
    }

    const connect = () => {
      const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
      ws.current = sock
      sock.onopen = () => {
        retry = 0
        setStatus((s) => ({ ...s, link: true }))
      }
      sock.onclose = () => {
        setActivity('')
        setStatus((s) => ({ ...s, link: false, busy: false }))
        if (!closed) timer = window.setTimeout(connect, Math.min(10000, 800 * 2 ** retry++))
      }
      sock.onmessage = (e) => {
        const ev = JSON.parse(e.data)
        handle(ev)
        tarsEvents.dispatchEvent(new CustomEvent('event', { detail: ev }))
      }
    }
    connect()
    return () => {
      closed = true
      clearTimeout(timer)
      ws.current?.close()
    }
  }, [])

  const send = useCallback((o: object) => {
    const sock = ws.current
    if (sock && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(o))
  }, [])

  return {
    msgs,
    status,
    activity,
    say: (text: string) => send({ type: 'say', text }),
    interrupt: () => send({ type: 'interrupt' }),
    reset: () => send({ type: 'reset' }),
    answer: (id: string, allow: boolean) => send({ type: 'permission', id, allow }),
    answerQuestionnaire: (id: string, answers: Record<string, string> | null) => send({ type: 'questionnaire', id, answers }),
    setProject: (system: string, project: string) => send({ type: 'set_project', system, project }),
  }
}
