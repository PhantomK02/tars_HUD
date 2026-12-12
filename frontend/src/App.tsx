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
import { Hub, useSystems, useTasks } from '@/components/Systems'
import { startCore, type Core, type CoreHit, type CoreState } from '@/lib/core'
import { md } from '@/lib/md'
import { useFlow } from '@/lib/useFlow'
import { useTars, type Msg } from '@/lib/useTars'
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

const LABELS: Record<CoreState, string> = { idle: 'Idle', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' }

const Pill = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded-full border border-hud-line px-2.5 py-0.5 text-meta whitespace-nowrap text-hud-dim">{children}</span>
)

const Message = memo(function Message({ m, answer }: { m: Msg; answer: (id: string, allow: boolean) => void }) {
  if (m.role === 'user')
    return (
      <div className="max-w-[80%] self-end rounded-2xl rounded-br-md border border-hud-teal/25 bg-hud-teal/10 px-4 py-2.5 text-body whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</div>
    )
  if (m.role === 'notice')
    return <div className={`self-center rounded-full border border-hud-line px-3 py-1 text-meta ${m.err ? 'text-hud-danger' : 'text-hud-dim'}`}>{m.text}</div>
  if (m.role === 'perm') {
    const p = m.perm
    return (
      <div className="self-stretch rounded-2xl border border-hud-amber/30 bg-amber-400/10 p-4">
        <div className="hud-label text-hud-amber">TARS asks for permission · {p.tool}</div>
        <div className="my-2 font-mono text-meta break-all whitespace-pre-wrap text-hud-fg/90">{p.detail}</div>
        {p.state === 'pending' ? (
          <div className="flex gap-2">
            <GlassButton material="tinted" className="bg-teal-600 text-white" onClick={() => answer(p.id, true)}>
              Allow
            </GlassButton>
            <GlassButton onClick={() => answer(p.id, false)}>Deny</GlassButton>
          </div>
        ) : (
          <Pill>{p.state === 'allowed' ? 'Allowed' : 'Denied'}</Pill>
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
      {tools.length > 0 && (
        <details className="mb-2 text-meta text-hud-dim">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-full border border-hud-line px-2.5 py-0.5 hover:text-hud-fg [&::-webkit-details-marker]:hidden">
            <NavArrowRight width="1em" height="1em" strokeWidth={2} className="transition-transform duration-200 [details[open]_&]:rotate-90" />
            {tools.length} {tools.length === 1 ? 'action' : 'actions'}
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
        {text ? <div dangerouslySetInnerHTML={{ __html: md(text) }} /> : m.streaming ? null : <p className="text-hud-dim italic">(no text)</p>}
      </div>
      {m.foot && <div className="mt-1 text-meta text-hud-faint opacity-0 transition-opacity duration-200 group-hover:opacity-100">{m.foot}</div>}
    </div>
  )
})

/** Message box: Enter sends, Shift+Enter adds a line. Grows with the text up to about six lines. */
function Composer({ value, onChange, onSend }: { value: string; onChange: (v: string) => void; onSend: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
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
        placeholder="Speak or type…"
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            onSend()
          }
        }}
        className="hud-scroll block max-h-[168px] min-h-12 w-full resize-none rounded-3xl border border-hud-line bg-black/45 px-5 py-3 text-body leading-6 text-hud-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-md transition-colors duration-200 outline-none placeholder:text-hud-faint focus:border-hud-teal/50"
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
  const { msgs, status, say, interrupt, reset, answer } = useTars(notify)
  const systems = useSystems(notify)
  const { flow, action } = useFlow(systems)
  const tasks = useTasks((t) => (t.status === 'done' ? toast.success : toast.error)(`Task ${t.status === 'done' ? 'finished' : 'failed'}: ${t.task.slice(0, 80)}`))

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
  const convoRef = useRef<HTMLDivElement>(null)
  const busyRef = useRef(false)
  busyRef.current = status.busy

  const state: CoreState = listening ? 'listening' : speaking ? 'speaking' : status.busy ? 'thinking' : 'idle'

  useEffect(() => {
    core.current = startCore(canvasRef.current!)
    voice.setLevelSink((x: number) => core.current?.level(x))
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
    ...PROMPTS.map((p) => ({ id: `p-${p.label}`, group: 'Ask TARS' as const, label: p.label, hint: p.hint ?? `“${p.text}”`, disabled: status.busy, run: () => send(p.text) })),
    { id: 'talk', group: 'Interface', label: 'Talk', keys: 'Space', disabled: !voice.canListen || status.busy, run: () => beginTalk(false) },
    { id: 'new', group: 'Interface', label: 'New conversation', disabled: status.busy, run: () => void newConversation() },
    { id: 'mute', group: 'Interface', label: muted ? 'Unmute voice' : 'Mute voice', keys: 'M', run: toggleMute },
    { id: 'panel', group: 'Interface', label: 'Open systems and settings', run: () => setDrawer(true) },
  ]

  const iconBtn = 'w-12 !px-0'
  const running = tasks.filter((t) => t.status === 'running').length

  return (
    <>
      <div className="hud-backdrop" aria-hidden />
      <div className="hud-grid" aria-hidden />

      {/* Systems rail (wide screens), centred core with the chat below; split screen while conversing. */}
      <div className="hud-layout" data-split={split} data-animate={animate || undefined}>
        <header className="area-head flex h-16 items-center gap-2">
          <div className="flex items-center gap-2.5">
            <span className="size-2.5 rotate-45 border-[1.5px] border-hud-teal shadow-[0_0_8px_var(--color-hud-teal)]" />
            <span className="font-display text-lead font-semibold tracking-[0.28em] text-hud-fg">TARS</span>
            <span className="hud-label ml-1 hidden text-hud-faint sm:inline">Agent hub</span>
            <span title={status.link ? 'Connected' : 'No connection to the server'} className={`ml-1 size-1.5 rounded-full ${status.link ? 'bg-hud-ok' : 'bg-hud-danger'}`} />
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPalette(true)}
              title="Commands (Ctrl K)"
              className="mr-1 hidden items-center gap-2 rounded-full border border-hud-line px-3 py-1.5 text-meta text-hud-faint transition-colors hover:text-hud-fg md:flex"
            >
              Commands <kbd className="rounded border border-hud-line px-1 text-label">Ctrl K</kbd>
            </button>
            <GlassButton size="lg" className={iconBtn} icon={NewIcon} aria-label="New conversation" title="New conversation" disabled={status.busy} onClick={() => void newConversation()} />
            <GlassButton size="lg" className={iconBtn} icon={muted ? MuteIcon : SoundIcon} aria-label={muted ? 'Unmute voice' : 'Mute voice'} title={muted ? 'Unmute voice (M)' : 'Mute voice (M)'} onClick={toggleMute} />
            <span className="relative">
              <GlassButton size="lg" className={iconBtn} icon={PanelsIcon} aria-label="Systems and settings" title="Systems and settings" aria-expanded={drawer} onClick={() => setDrawer((d) => !d)} />
              {running > 0 && (
                <span className="pointer-events-none absolute -top-1 -right-1 grid size-5 place-items-center rounded-full bg-hud-amber text-label font-semibold text-black">{running}</span>
              )}
            </span>
          </div>
        </header>

        {rail && (
          <aside className="area-rail min-h-0 pb-5" aria-label="Agent systems">
            <Hub systems={systems} flow={flow} tasks={tasks} />
          </aside>
        )}

        {/* The assistant's core. It also draws the work flow while systems are busy; hovering a node names it. */}
        <section className="area-core grid min-h-0 grid-rows-[minmax(180px,1fr)_auto_auto]">
          <div className="relative min-h-0" onMouseMove={onCoreMove} onMouseLeave={() => { setHover(null); core.current?.pointer(null) }}>
            <canvas ref={canvasRef} className={`absolute inset-0 block size-full ${hover ? 'cursor-help' : ''}`} aria-hidden />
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
          <div className="h-5 truncate px-4 text-center font-mono text-meta text-hud-amber/90">{action}</div>
        </section>

        <div ref={convoRef} aria-live="polite" className={`area-chat hud-scroll flex min-h-0 flex-col gap-3 overflow-x-hidden overflow-y-auto px-1.5 py-2 ${split ? 'pt-4' : 'max-h-[38vh]'}`}>
          {!started && (
            <p className="text-center text-small text-hud-dim">
              Ask TARS anything. It hands the work to the right team of agents and you can watch them work around the core.
            </p>
          )}
          {msgs.map((m) => (
            <Message key={m.id} m={m} answer={answer} />
          ))}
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
              aria-label={listening ? 'Stop listening' : 'Talk'}
              title="Click to talk, or hold Space"
              disabled={!voice.canListen || status.busy}
              onClick={() => (voice.isListening() ? endTalk() : beginTalk(false))}
            />
            <Composer value={text} onChange={setText} onSend={() => send(text)} />
            {status.busy ? (
              <GlassButton type="button" size="lg" material="tinted" className={`${iconBtn} bg-amber-500 text-black`} icon={StopIcon} aria-label="Stop" title="Stop (Esc)" onClick={() => { interrupt(); voice.cancel() }} />
            ) : (
              <GlassButton type="submit" size="lg" material="tinted" className={`${iconBtn} bg-teal-600 text-white`} icon={SendIcon} aria-label="Send" title="Send (Enter)" disabled={!text.trim()} />
            )}
          </form>
        </div>
      </div>

      {/* Drawer: systems and tasks (on small screens), voice and session info. */}
      <div className={`fixed inset-0 z-20 bg-black/40 transition-opacity duration-300 ${drawer ? 'opacity-100' : 'pointer-events-none opacity-0'}`} onClick={() => setDrawer(false)} aria-hidden />
      <aside
        aria-label="Systems and settings"
        inert={!drawer}
        className={`hud-scroll fixed inset-y-0 right-0 z-30 flex w-[min(400px,100vw)] flex-col gap-4 overflow-y-auto border-l border-hud-line bg-hud-bg/80 p-4 backdrop-blur-md transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          drawer ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="hud-label text-hud-fg">Systems and settings</h2>
          <GlassButton className="w-10 !px-0" icon={CloseIcon} aria-label="Close" onClick={() => setDrawer(false)} />
        </div>
        {!rail && <Hub systems={systems} flow={flow} tasks={tasks} />}
        <div className="mt-auto flex flex-col gap-3 pt-3">
          {voice.canSpeak && voiceOptions.length > 0 && (
            <GlassSelect
              label="Voice for the answers"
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
            <Pill>${status.totalCost.toFixed(4)} this session</Pill>
          </div>
          <p className="text-meta text-hud-faint">Ctrl K: commands · Space: talk · Enter: send · M: mute · Esc: stop</p>
        </div>
      </aside>

      <GlassDialog alert controller={ask.controller}>
        <GlassDialogContent>
          <GlassDialogTitle>Start a new conversation?</GlassDialogTitle>
          <GlassDialogDescription>TARS will start without this conversation's context. Claude Code keeps the current one in its history.</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>Cancel</GlassDialogClose>
            <GlassDialogClose variant="solid" value="confirm">
              Start over
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <CommandPalette open={palette} onClose={() => setPalette(false)} commands={commands} />

      <GlassToaster side="bottom" align="end" title="Notifications" aria-label="Notifications" labels={{ less: 'Show less', clear: 'Clear' }} />
    </>
  )
}
