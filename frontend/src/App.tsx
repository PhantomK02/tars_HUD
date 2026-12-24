import React, { memo, useEffect, useMemo, useRef, useState } from 'react'

import { ChatPlusIn, Microphone, NavArrowRight, SendDiagonal, SidebarExpand, SoundHigh, SoundOff, Square, Xmark } from 'iconoir-react'

import { GlassButton } from '@/components/liquid-glass'
import {
  createConfirm,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { GlassSelect } from '@/components/liquid-glass/glass-select'
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast'
import { CommandPalette, PROMPTS, Suggestions, type Command } from '@/components/Extras'
import { ProjectPicker, ProjectPill, ProjectView } from '@/components/Projects'
import { CoreScene3D } from '@/components/Scene3D'
import { AbyssalShaderBackdrop, ChromeCoreOverlay } from '@/components/Shaders'
import { ALERT_TONES, Hub, inActiveProject, useSystems, useTasks } from '@/components/Systems'
import { startCore, type Core, type CoreHit, type CoreState } from '@/lib/core'
import { md } from '@/lib/md'
import { useFlow } from '@/lib/useFlow'
import { HUB_ORDERS, openTasks, useProjects } from '@/lib/useProjects'
import { useTars, type Msg, type Questionnaire } from '@/lib/useTars'
import { voice } from '@/lib/voice'

// Icons: Iconoir (one line set for the whole HUD). The glass sizes them.
const ic = { width: '1.3em', height: '1.3em', strokeWidth: 1.7 }
const MicIcon = <Microphone {...ic} />
const SendIcon = <SendDiagonal {...ic} />
const StopIcon = <Square {...ic} />
const SoundIcon = <SoundHigh {...ic} />
const MuteIcon = <SoundOff {...ic} />
const PanelsIcon = <SidebarExpand {...ic} />
const CloseIcon = <Xmark {...ic} />
const NewIcon = <ChatPlusIn {...ic} />

const LABELS: Record<CoreState, string> = { idle: 'En reposo', listening: 'Escuchando', thinking: 'Pensando', speaking: 'Hablando' }

const Pill = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded-full border border-hud-line px-2.5 py-0.5 text-meta whitespace-nowrap text-hud-dim">{children}</span>
)

function QuestionnaireCard({
  q,
  onSubmit,
}: {
  q: Questionnaire
  onSubmit: (id: string, answers: Record<string, string> | null) => void
}) {
  const [selected, setSelected] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})

  if (q.state !== 'pending') {
    return (
      <div className="hud-glass self-stretch rounded-2xl p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="hud-label text-hud-teal">Cuestionario de decisión</span>
          <Pill>{q.state === 'answered' ? 'Respondido' : 'Cancelado'}</Pill>
        </div>
        {q.state === 'answered' && q.answers && (
          <dl className="flex flex-col gap-1.5 text-small">
            {Object.entries(q.answers).map(([question, ans]) => (
              <div key={question} className="rounded-xl bg-white/[0.03] px-3 py-2">
                <dt className="text-meta text-hud-dim">{question}</dt>
                <dd className="font-medium text-hud-fg">{ans}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    )
  }

  const toggle = (idx: number, label: string, multi?: boolean) => {
    setSelected((prev) => {
      const cur = prev[idx] ?? []
      if (multi) {
        return { ...prev, [idx]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
      }
      return { ...prev, [idx]: [label] }
    })
    if (!multi) setCustom((prev) => ({ ...prev, [idx]: '' }))
  }

  const buildAnswers = (): Record<string, string> => {
    const out: Record<string, string> = {}
    q.questions.forEach((item, idx) => {
      const picks = selected[idx] ?? []
      const text = (custom[idx] ?? '').trim()
      const parts = item.multiSelect ? [...picks, ...(text ? [text] : [])] : text ? [text] : picks
      if (parts.length > 0) out[item.question] = parts.join(', ')
    })
    return out
  }

  const answers = buildAnswers()
  const answeredCount = Object.keys(answers).length
  const total = q.questions.length

  return (
    <div className="hud-glass self-stretch rounded-2xl !border-hud-teal/40 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="hud-label text-hud-teal">TARS · Cuestionario de decisión</span>
        <span className="text-meta text-hud-dim">
          {answeredCount} / {total} {total === 1 ? 'respondida' : 'respondidas'}
        </span>
      </div>
      <div className="flex flex-col gap-4">
        {q.questions.map((item, idx) => {
          const picks = selected[idx] ?? []
          const customVal = custom[idx] ?? ''
          return (
            <div key={idx} className="flex flex-col gap-2 rounded-xl border border-white/[0.07] bg-black/25 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-meta text-hud-teal">{idx + 1}.</span>
                {item.header && (
                  <span className="rounded-full border border-hud-teal/30 bg-hud-teal/10 px-2 py-0.5 text-label text-hud-teal">
                    {item.header}
                  </span>
                )}
                <span className="text-small font-medium text-hud-fg">{item.question}</span>
              </div>
              {item.options && item.options.length > 0 && (
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {item.options.map((opt) => {
                    const active = picks.includes(opt.label) && (item.multiSelect || !customVal.trim())
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => toggle(idx, opt.label, item.multiSelect)}
                        className={`flex flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors ${
                          active
                            ? 'border-hud-teal/70 bg-hud-teal/18 text-hud-fg shadow-[inset_0_1px_0_rgba(215,255,252,0.22)]'
                            : 'border-white/[0.09] bg-white/[0.03] text-hud-dim hover:border-hud-teal/35 hover:text-hud-fg'
                        }`}
                      >
                        <span className="text-small font-medium text-hud-fg">{opt.label}</span>
                        {opt.description && <span className="text-meta text-hud-dim">{opt.description}</span>}
                      </button>
                    )
                  })}
                </div>
              )}
              <input
                type="text"
                value={customVal}
                onChange={(e) => {
                  const v = e.target.value
                  setCustom((prev) => ({ ...prev, [idx]: v }))
                  if (!item.multiSelect && v.trim()) setSelected((prev) => ({ ...prev, [idx]: [] }))
                }}
                placeholder="O escribe tu propia respuesta…"
                className="h-9 rounded-xl border border-hud-line bg-black/35 px-3 text-small text-hud-fg outline-none placeholder:text-hud-faint focus:border-hud-teal/55"
              />
            </div>
          )
        })}
      </div>
      <div className="mt-3.5 flex items-center gap-2">
        <GlassButton
          material="tinted"
          className="bg-teal-600 text-white"
          disabled={answeredCount === 0}
          onClick={() => onSubmit(q.id, answers)}
        >
          Enviar respuestas ({answeredCount}/{total})
        </GlassButton>
        <GlassButton onClick={() => onSubmit(q.id, null)}>Cancelar</GlassButton>
      </div>
    </div>
  )
}

const Message = memo(function Message({
  m,
  liveStatus,
  answer,
  answerQuestionnaire,
}: {
  m: Msg
  liveStatus?: string
  answer: (id: string, allow: boolean) => void
  answerQuestionnaire: (id: string, answers: Record<string, string> | null) => void
}) {
  if (m.role === 'user')
    return (
      <div className="max-w-[80%] self-end rounded-2xl rounded-br-md border border-hud-teal/35 bg-hud-teal/12 px-4 py-2.5 text-body whitespace-pre-wrap shadow-[inset_0_1px_0_rgba(215,255,252,0.16)] backdrop-blur-md [overflow-wrap:anywhere]">{m.text}</div>
    )
  if (m.role === 'notice')
    return <div className={`hud-glass-pill self-center rounded-full px-3.5 py-1 text-meta ${m.err ? 'text-hud-danger' : 'text-hud-dim'}`}>{m.text}</div>
  if (m.role === 'questionnaire') return <QuestionnaireCard q={m.q} onSubmit={answerQuestionnaire} />
  if (m.role === 'perm') {
    const p = m.perm
    return (
      <div className="hud-glass self-stretch rounded-2xl !border-hud-amber/35 !bg-amber-400/10 p-4">
        <div className="hud-label text-hud-amber">{p.who ?? 'TARS'} pide permiso · {p.tool}</div>
        <div className="my-2 font-mono text-meta break-all whitespace-pre-wrap text-hud-fg/90">{p.detail}</div>
        {p.state === 'pending' ? (
          <div className="flex gap-2">
            <GlassButton material="tinted" className="bg-teal-600 text-white" onClick={() => answer(p.id, true)}>
              Permitir
            </GlassButton>
            <GlassButton onClick={() => answer(p.id, false)}>Denegar</GlassButton>
          </div>
        ) : (
          <Pill>{p.state === 'allowed' ? 'Permitido' : 'Denegado'}</Pill>
        )}
      </div>
    )
  }
  // Text in order; tool calls folded into one "N actions" line so the answer reads cleanly.
  const tools = m.parts.filter((p) => p.kind === 'tool') as { name: string; detail: string }[]
  const text = m.parts
    .filter((p) => p.kind === 'text')
    .map((p) => (p as { text: string }).text)
    .join('')
  return (
    <div className="group max-w-[92%]">
      <div className="hud-label mb-1.5 flex items-center gap-2 text-hud-teal">
        TARS
        {m.streaming && <span className="pulse-dot size-1 rounded-full bg-hud-teal" />}
      </div>
      {m.streaming && liveStatus && (
        <div className="mb-2 flex items-center gap-2 truncate text-small text-hud-amber/90">
          <span className="pulse-dot size-1.5 shrink-0 rounded-full bg-hud-amber" />
          <span className="truncate">{liveStatus}</span>
        </div>
      )}
      {tools.length > 0 && (
        <details className="mb-2 text-meta text-hud-dim">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-full border border-hud-line px-2.5 py-0.5 hover:text-hud-fg [&::-webkit-details-marker]:hidden">
            <NavArrowRight width="1em" height="1em" strokeWidth={2} className="transition-transform duration-200 [details[open]_&]:rotate-90" />
            {tools.length} {tools.length === 1 ? 'acción' : 'acciones'}
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1 border-l border-hud-line pl-3">
            {tools.map((t, i) => (
              <li key={i} className="truncate font-mono" title={t.detail}>
                <span className="text-hud-amber">{t.name}</span> <span className="text-hud-faint">{t.detail}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className={`md min-w-0 text-body [overflow-wrap:anywhere] ${m.streaming ? 'caret' : ''}`}>
        {text ? <div dangerouslySetInnerHTML={{ __html: md(text) }} /> : m.streaming ? null : <p className="text-hud-dim italic">(sin texto)</p>}
      </div>
      {m.foot && <div className="mt-1 text-meta text-hud-faint opacity-0 transition-opacity duration-200 group-hover:opacity-100">{m.foot}</div>}
    </div>
  )
})

/** Message box: Enter sends, Shift+Enter adds a line. Grows with the text up to about six lines. */
function Composer({ value, onChange, onSend, placeholder, inputRef }: { value: string; onChange: (v: string) => void; onSend: () => void; placeholder: string; inputRef?: React.RefObject<HTMLTextAreaElement | null> }) {
  const own = useRef<HTMLTextAreaElement>(null)
  const ref = inputRef ?? own
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
  }, [value])
  return (
    <label className="min-w-0 flex-1">
      <span className="sr-only">Message for TARS</span>
      <textarea
        ref={ref}
        rows={1}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            onSend()
          }
        }}
        className="hud-glass hud-scroll block max-h-[168px] min-h-12 w-full resize-none rounded-3xl px-5 py-3 text-body leading-6 text-hud-fg transition-colors duration-200 outline-none placeholder:text-hud-faint focus:!border-hud-teal/55"
      />
    </label>
  )
}

function useMedia(query: string) {
  const [on, setOn] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const m = matchMedia(query)
    const f = () => setOn(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [query])
  return on
}

export default function App() {
  const notify = (message: string) => toast.error(message)
  const { msgs, status, activity, say, interrupt, reset, answer, answerQuestionnaire, setProject } = useTars(notify)
  const systems = useSystems(notify)
  // Systems with projects (CASE): the picked project filters their tasks, flow and notices, and goes to TARS.
  const [view, setView] = useState<string | null>(null) // system whose projects view is open
  const [picker, setPicker] = useState<string | null>(null) // system whose project picker is open
  const projects = useProjects(view !== null)
  const activeRef = useRef(projects.active)
  activeRef.current = projects.active
  const { flow, action, liveMessage, events } = useFlow(systems, projects.active)
  const ticker = liveMessage || activity || action
  // A task changes state: a notice when it needs attention (amber or red: also spoken unless muted), and a quiet
  // one when it finishes well. Working <-> waiting changes say nothing.
  const tasks = useTasks((t, before) => {
    const sys = systems.find((s) => s.id === t.system)
    if (sys?.projects && t.status !== 'running') void projects.refresh()
    if (!inActiveProject(t, activeRef.current)) return
    const who = `${sys?.name ?? t.system}${t.project ? ` · ${t.project}` : ''}`
    const text = `${who}: ${t.state.label}. ${t.task.slice(0, 80)}`
    if (ALERT_TONES.includes(t.state.tone)) {
      ;(t.state.tone === 'red' ? toast.error : toast.warning)(text)
      voice.feed(`${sys?.name ?? t.system} task: ${t.state.label}.

`)
      voice.flush()
    } else if (t.state.tone === 'ok' && before.key !== t.state.key) toast.success(text)
  })
  const projectSystems = systems.filter((s) => s.projects)
  const mainProjects = projectSystems[0]
  const mainSlug = mainProjects ? projects.active[mainProjects.id] : undefined
  /** Put an order in the message box for the user to send (never sent on its own). */
  const fillComposer = (t: string) => {
    setText(t)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }
  const pickProject = (system: string, slug: string) => {
    if (busyRef.current) return notify('TARS está respondiendo; cambia de proyecto cuando termine.')
    if (slug !== projects.active[system]) setProject(system, slug)
  }

  const [text, setText] = useState('')
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [muted, setMuted] = useState<boolean>(voice.isMuted())
  const [voices, setVoices] = useState<any[]>(voice.voices())
  const [voiceName, setVoiceName] = useState<string>(voice.currentVoice())
  const [ask] = useState(() => createConfirm())
  const [drawer, setDrawer] = useState(false)
  const [palette, setPalette] = useState(false)
  const drawerRef = useRef(false)
  drawerRef.current = drawer

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const core = useRef<Core | null>(null)
  const voiceLevelRef = useRef(0)
  const convoRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const busyRef = useRef(false)
  busyRef.current = status.busy

  const state: CoreState = listening ? 'listening' : speaking ? 'speaking' : status.busy ? 'thinking' : 'idle'

  useEffect(() => {
    core.current = startCore(canvasRef.current!)
    voice.setLevelSink((x: number) => {
      voiceLevelRef.current = x
      core.current?.level(x)
    })
    voice.onSpeaking(setSpeaking)
    voice.onVoices((v: any[]) => {
      setVoices([...v])
      setVoiceName(voice.currentVoice())
    })
    fetch('/api/config')
      .then((r) => r.json())
      .then((c) => voice.setLang(c.voice_lang))
      .catch(() => {})
    return () => core.current?.stop()
  }, [])
  useEffect(() => core.current?.set(state), [state])
  useEffect(() => core.current?.flow(flow), [flow.nodes, flow.running, flow.systems]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = convoRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [msgs])

  const send = (t: string) => {
    t = t.trim()
    if (!t || busyRef.current) return
    say(t)
    setText('')
  }

  const beginTalk = (continuous: boolean) => {
    if (busyRef.current || voice.isListening()) return
    voice.cancel()
    const ok = voice.startListening({
      continuous,
      onInterim: (t: string) => setText(t),
      onFinal: (t: string) => send(t),
      onEnd: () => setListening(false),
      onError: (err: string) => notify(`Speech recognition: ${err}`),
    })
    if (ok) {
      setListening(true)
      setText('')
    }
  }
  const endTalk = () => voice.stopListening()

  const toggleMute = () => {
    const m = !voice.isMuted()
    voice.setMuted(m)
    setMuted(m)
  }

  // Keyboard: hold Space (outside the text field) to talk, M mutes, Esc stops, Ctrl+K opens the commands.
  useEffect(() => {
    let spaceDown = false
    const typing = () => {
      const a = document.activeElement as HTMLElement | null
      return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable || a.getAttribute('role') === 'combobox')
    }
    const down = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      } else if (e.code === 'Space' && !typing() && !e.repeat && voice.canListen) {
        e.preventDefault()
        spaceDown = true
        beginTalk(true)
      } else if (e.key.toLowerCase() === 'm' && !typing() && !e.ctrlKey && !e.metaKey && !e.altKey) toggleMute()
      else if (e.key === 'Escape') {
        // The projects view and picker close themselves (they catch Esc first).
        if (drawerRef.current) return setDrawer(false)
        voice.cancel()
        if (busyRef.current) interrupt()
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space' && spaceDown) {
        spaceDown = false
        endTalk()
      }
    }
    document.addEventListener('keydown', down)
    document.addEventListener('keyup', up)
    return () => {
      document.removeEventListener('keydown', down)
      document.removeEventListener('keyup', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const newConversation = async () => {
    if (await ask()) reset()
  }

  const [hover, setHover] = useState<CoreHit | null>(null)
  const onCoreMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    core.current?.pointer(e.clientX - r.left, e.clientY - r.top)
    const h = core.current?.hit(e.clientX - r.left, e.clientY - r.top) ?? null
    setHover((p) => (p?.key === h?.key && p?.detail === h?.detail ? p : h))
  }

  const started = msgs.some((m) => m.role === 'user')
  // Split screen once there is a conversation, on wide screens, while the drawer is closed.
  const wide = useMedia('(min-width: 1024px)')
  const rail = useMedia('(min-width: 1180px)')
  const split = wide && started && !drawer
  const firstSplit = useRef(split)
  const [animate, setAnimate] = useState(false)
  useEffect(() => {
    if (split !== firstSplit.current) setAnimate(true)
    const el = convoRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [split])

  const voiceOptions = useMemo(() => voices.map((v) => ({ value: v.name, label: v.name.replace(/^Microsoft\s+/, '') })), [voices])
  const showSuggestions = !status.busy && !listening && !text.trim()

  const commands: Command[] = [
    ...PROMPTS.map((p) => ({ id: `p-${p.label}`, group: 'Preguntar a TARS' as const, label: p.label, hint: p.hint ?? `«${p.text}»`, disabled: status.busy, run: () => send(p.text) })),
    ...projectSystems.flatMap((s): Command[] => [
      { id: `view-${s.id}`, group: 'Proyectos', label: `Abrir tablero ${s.name}`, hint: 'Proyectos, tareas, órdenes y agentes', run: () => setView(s.id) },
      ...(s.hub
        ? HUB_ORDERS.map((o): Command => ({
            id: `hub-${s.id}-${o.id}`,
            group: 'Proyectos',
            label: `${o.label} (todos los proyectos de ${s.name})`,
            hint: `Coloca «${o.text}» en la caja de texto`,
            run: () => fillComposer(o.text),
          }))
        : []),
      { id: `switch-${s.id}`, group: 'Proyectos', label: 'Cambiar de proyecto', hint: `${s.name} · activo ${projects.active[s.id] ?? 'ninguno'}`, disabled: status.busy, run: () => (view ? setView(s.id) : setPicker(s.id)) },
      ...(projects.status[s.id]?.data?.projects ?? [])
        .filter((p) => p.slug !== projects.active[s.id])
        .map((p) => ({
          id: `to-${s.id}-${p.slug}`,
          group: 'Proyectos' as const,
          label: `Cambiar a ${p.name}`,
          hint: `${s.name} · ${projects.status[s.id]?.data?.vaults.find((v) => v.id === p.vault)?.name ?? p.vault} · ${openTasks(p)} abiertas`,
          disabled: status.busy,
          run: () => pickProject(s.id, p.slug),
        })),
    ]),
    { id: 'talk', group: 'Interfaz', label: 'Hablar', keys: 'Espacio', disabled: !voice.canListen || status.busy, run: () => beginTalk(false) },
    { id: 'new', group: 'Interfaz', label: 'Nueva conversación', disabled: status.busy, run: () => void newConversation() },
    { id: 'mute', group: 'Interfaz', label: muted ? 'Activar voz' : 'Silenciar voz', keys: 'M', run: toggleMute },
    { id: 'panel', group: 'Interfaz', label: 'Abrir sistemas y ajustes', run: () => setDrawer(true) },
  ]

  const iconBtn = 'w-12 !px-0'
  const running = tasks.filter((t) => t.status === 'running').length

  return (
    <>
      <AbyssalShaderBackdrop state={state} />
      <div className="hud-backdrop" aria-hidden />
      <div className="hud-grain" aria-hidden />

      {/* Systems rail (wide screens), centred core with the chat below; split screen while conversing. */}
      <div className="hud-layout" data-split={split} data-animate={animate || undefined}>
        <header className="area-head flex h-16 items-center gap-2">
          <div className="flex items-center gap-2.5">
            <span className="size-2.5 rotate-45 border-[1.5px] border-hud-teal shadow-[0_0_10px_var(--color-hud-teal)]" />
            <span className="font-display text-lead font-semibold tracking-[0.28em] text-hud-fg">TARS</span>
            <span title={status.link ? 'Conectado' : 'Sin conexión con el servidor'} className={`ml-0.5 size-1.5 rounded-full ${status.link ? 'bg-hud-ok shadow-[0_0_8px_var(--color-hud-ok)]' : 'bg-hud-danger'}`} />
          </div>
          {projectSystems.map((s) => (
            <div key={s.id} className="ml-2 min-w-0 sm:ml-4">
              <ProjectPill system={s} st={projects.status[s.id]} slug={projects.active[s.id]} onPick={() => setPicker(s.id)} />
            </div>
          ))}
          <div className="ml-auto flex items-center gap-2">
            {mainProjects && (
              <button
                type="button"
                onClick={() => setView(mainProjects.id)}
                title={`Abrir tablero de ${mainProjects.name}`}
                className="hud-glass-pill hidden shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-meta whitespace-nowrap text-hud-dim transition-colors hover:!border-hud-teal/50 hover:text-hud-fg sm:flex"
              >
                Tablero {mainProjects.name}
              </button>
            )}
            <button
              type="button"
              onClick={() => setPalette(true)}
              title="Comandos (Ctrl K)"
              className="hud-glass-pill mr-1 hidden shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-meta whitespace-nowrap text-hud-faint transition-colors hover:text-hud-fg md:flex"
            >
              Comandos <kbd className="rounded border border-hud-line px-1 text-label">Ctrl K</kbd>
            </button>
            {status.turns >= 30 && (
              <button
                type="button"
                onClick={() => void newConversation()}
                disabled={status.busy}
                title="Las sesiones largas reenvían todo el contexto en cada turno. Pulsa para empezar una conversación nueva y ahorrar tokens."
                className="hidden shrink-0 items-center gap-1.5 rounded-full border border-hud-amber/50 bg-hud-amber/12 px-3 py-1.5 text-meta whitespace-nowrap text-hud-amber transition-colors hover:bg-hud-amber/20 lg:flex"
              >
                Sesión larga ({status.turns} turnos) · Reiniciar
              </button>
            )}
            <GlassButton size="lg" className={iconBtn} icon={NewIcon} aria-label="Nueva conversación" title="Nueva conversación" disabled={status.busy} onClick={() => void newConversation()} />
            <GlassButton size="lg" className={iconBtn} icon={muted ? MuteIcon : SoundIcon} aria-label={muted ? 'Activar voz' : 'Silenciar voz'} title={muted ? 'Activar voz (M)' : 'Silenciar voz (M)'} onClick={toggleMute} />
            <span className="relative">
              <GlassButton size="lg" className={iconBtn} icon={PanelsIcon} aria-label="Sistemas y ajustes" title="Sistemas y ajustes" aria-expanded={drawer} onClick={() => setDrawer((d) => !d)} />
              {running > 0 && (
                <span className="pointer-events-none absolute -top-1 -right-1 grid size-5 place-items-center rounded-full bg-hud-amber text-label font-semibold text-black">{running}</span>
              )}
            </span>
          </div>
        </header>

        {rail && (
          <aside className="area-rail min-h-0 pb-5" aria-label="Agent systems">
            <Hub systems={systems} flow={flow} tasks={tasks} active={projects.active} onOpen={setView} />
          </aside>
        )}

        {/* The assistant's core. It also draws the work flow while systems are busy; hovering a node names it. */}
        <section className="area-core grid min-h-0 grid-rows-[minmax(180px,1fr)_auto_auto]">
          <div className="relative min-h-0" onMouseMove={onCoreMove} onMouseLeave={() => { setHover(null); core.current?.pointer(null) }}>
            <ChromeCoreOverlay state={state} compact={Object.values(flow.running).some(Boolean)} />
            <canvas ref={canvasRef} className={`absolute inset-0 z-[1] block size-full ${hover ? 'cursor-help' : ''}`} aria-hidden />
            <CoreScene3D state={state} levelRef={voiceLevelRef} systems={systems} flow={flow} />
            {hover && (
              <div
                className="pointer-events-none absolute z-10 max-w-[260px] -translate-x-1/2 -translate-y-full rounded-lg border border-hud-line bg-hud-bg/90 px-2.5 py-1.5 text-meta backdrop-blur-sm"
                style={{ left: hover.x, top: hover.y - 26 }}
              >
                <div className="hud-label text-hud-amber">{hover.label}</div>
                {hover.detail && <div className="truncate text-hud-dim">{hover.detail}</div>}
              </div>
            )}
          </div>
          <div className={`hud-label py-1 text-center tracking-[0.3em] ${state === 'thinking' ? 'text-hud-amber' : state === 'listening' ? 'text-hud-ok' : 'text-hud-teal/70'}`}>{LABELS[state]}</div>
          <div className="h-5 truncate px-4 text-center font-mono text-meta text-hud-amber/90">{ticker}</div>
        </section>

        <div ref={convoRef} aria-live="polite" className={`area-chat hud-scroll flex min-h-0 flex-col gap-3 overflow-x-hidden overflow-y-auto px-1.5 py-2 ${split ? 'pt-4' : 'max-h-[38vh]'}`}>
          {!started && (
            <p className="text-center text-small text-hud-dim">
              Pídele lo que necesites a TARS. Delega el trabajo al equipo adecuado y verás su actividad en vivo alrededor del núcleo.
            </p>
          )}
          {msgs.map((m) => (
            <Message key={m.id} m={m} liveStatus={m.role === 'tars' && m.streaming ? ticker : undefined} answer={answer} answerQuestionnaire={answerQuestionnaire} />
          ))}
          {!status.busy && (liveMessage || action) && (
            <div className="flex items-center gap-2 truncate px-1 text-meta text-hud-amber/90">
              <span className="pulse-dot size-1.5 shrink-0 rounded-full bg-hud-amber" />
              <span className="truncate">{liveMessage || action}</span>
            </div>
          )}
        </div>

        <div className="area-input mt-4 flex flex-col gap-2.5 pb-1">
          <div className={`transition-opacity duration-200 ${showSuggestions ? '' : 'pointer-events-none opacity-0'}`} aria-hidden={!showSuggestions}>
            <Suggestions items={PROMPTS.slice(0, started ? 3 : 4)} onPick={(p) => send(p.text)} />
          </div>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              send(text)
            }}
          >
            <GlassButton
              type="button"
              size="lg"
              material={listening ? 'tinted' : 'clear'}
              className={`${iconBtn} ${listening ? 'bg-emerald-500 text-white' : ''}`}
              icon={MicIcon}
              aria-label={listening ? 'Dejar de escuchar' : 'Hablar'}
              title="Pulsa para hablar o mantén Espacio"
              disabled={!voice.canListen || status.busy}
              onClick={() => (voice.isListening() ? endTalk() : beginTalk(false))}
            />
            <Composer
              value={text}
              onChange={setText}
              onSend={() => send(text)}
              inputRef={inputRef}
              placeholder={mainSlug ? `Encargo para ${mainSlug}, o mantén Espacio para hablar…` : 'Habla o escribe…'}
            />
            {status.busy ? (
              <GlassButton type="button" size="lg" material="tinted" className={`${iconBtn} bg-amber-500 text-black`} icon={StopIcon} aria-label="Detener" title="Detener (Esc)" onClick={() => { interrupt(); voice.cancel() }} />
            ) : (
              <GlassButton type="submit" size="lg" material="tinted" className={`${iconBtn} bg-teal-600 text-white`} icon={SendIcon} aria-label="Enviar" title="Enviar (Enter)" disabled={!text.trim()} />
            )}
          </form>
        </div>
      </div>

      {/* Drawer: systems and tasks (on small screens), voice and session info. */}
      <div className={`fixed inset-0 z-20 bg-black/40 transition-opacity duration-300 ${drawer ? 'opacity-100' : 'pointer-events-none opacity-0'}`} onClick={() => setDrawer(false)} aria-hidden />
      <aside
        aria-label="Sistemas y ajustes"
        inert={!drawer}
        className={`hud-glass-modal hud-scroll fixed inset-y-0 right-0 z-30 flex w-[min(400px,100vw)] flex-col gap-4 overflow-y-auto border-l border-hud-line p-4 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          drawer ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="hud-label text-hud-fg">Sistemas y ajustes</h2>
          <GlassButton className="w-10 !px-0" icon={CloseIcon} aria-label="Cerrar" onClick={() => setDrawer(false)} />
        </div>
        {!rail && (
          <Hub
            systems={systems}
            flow={flow}
            tasks={tasks}
            active={projects.active}
            onOpen={(id) => {
              setDrawer(false)
              setView(id)
            }}
          />
        )}
        <div className="mt-auto flex flex-col gap-3 pt-3">
          {voice.canSpeak && voiceOptions.length > 0 && (
            <GlassSelect
              label="Voz para las respuestas"
              className="w-full"
              options={voiceOptions}
              value={voiceName || null}
              onValueChange={(v) => {
                if (!v) return
                voice.setVoice(v)
                setVoiceName(v)
              }}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Pill>{status.model}</Pill>
            <Pill>{status.turns} {status.turns === 1 ? 'turno' : 'turnos'}</Pill>
            <Pill>${status.totalCost.toFixed(4)} esta sesión</Pill>
          </div>
          <p className="text-meta text-hud-faint">Ctrl K: comandos · Espacio: hablar · Enter: enviar · M: silenciar · Esc: detener</p>
        </div>
      </aside>

      <GlassDialog alert controller={ask.controller}>
        <GlassDialogContent>
          <GlassDialogTitle>¿Empezar una conversación nueva?</GlassDialogTitle>
          <GlassDialogDescription>TARS arrancará sin el contexto de esta conversación. Claude Code conserva la actual en su historial.</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>Cancelar</GlassDialogClose>
            <GlassDialogClose variant="solid" value="confirm">
              Empezar de cero
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <ProjectView
        open={view !== null}
        system={systems.find((s) => s.id === view)}
        st={view ? projects.status[view] : undefined}
        slug={view ? projects.active[view] : undefined}
        tasks={tasks}
        flow={flow}
        events={events}
        busy={status.busy}
        paused={palette}
        onPick={(slug) => view && pickProject(view, slug)}
        onAsk={(t) => {
          setView(null)
          fillComposer(t)
        }}
        onClose={() => setView(null)}
      />
      <ProjectPicker
        open={picker !== null}
        system={systems.find((s) => s.id === picker)}
        st={picker ? projects.status[picker] : undefined}
        slug={picker ? projects.active[picker] : undefined}
        onPick={(slug) => picker && pickProject(picker, slug)}
        onClose={() => setPicker(null)}
      />

      <CommandPalette open={palette} onClose={() => setPalette(false)} commands={commands} />

      <GlassToaster side="bottom" align="end" title="Notificaciones" aria-label="Notificaciones" labels={{ less: 'Mostrar menos', clear: 'Limpiar' }} />
    </>
  )
}
