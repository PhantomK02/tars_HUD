// Command palette (Ctrl+K) and suggestions under the conversation. Only a user's click sends a message.
import { Search } from 'iconoir-react'
import { useEffect, useMemo, useRef, useState } from 'react'

export type Prompt = { label: string; text: string; hint?: string }

export const PROMPTS: Prompt[] = [
  { label: 'What do I have today?', text: 'What do I have today?', hint: 'Calendar, mail and meeting follow-ups' },
  { label: 'Summarise my inbox', text: 'Summarise my inbox: what needs a reply and what is urgent?' },
  { label: 'My action items', text: 'What action items do I have from recent meetings?' },
  { label: 'Add dark mode', text: 'Add a dark mode to the portfolio site that follows the system preference, with tests, and open a PR if possible.', hint: 'Code agents: plan, code, test, review' },
  { label: 'How are my tasks?', text: 'How are the tasks I delegated going?' },
]

export function Suggestions({ items, onPick }: { items: Prompt[]; onPick: (p: Prompt) => void }) {
  if (!items.length) return null
  return (
    <div className="flex flex-wrap gap-2" aria-label="Suggestions">
      {items.map((p) => (
        <button
          key={p.label}
          type="button"
          title={p.hint}
          onClick={() => onPick(p)}
          className="rounded-full border border-hud-line bg-white/[0.03] px-3 py-1 text-meta text-hud-dim transition-colors duration-200 hover:border-hud-teal/50 hover:text-hud-fg focus-visible:outline-2 focus-visible:outline-hud-teal"
        >
          {p.label}
        </button>
      ))}
    </div>
  )
}

export type Command = { id: string; group: 'Ask TARS' | 'Interface'; label: string; hint?: string; keys?: string; disabled?: boolean; run: () => void }

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

export function CommandPalette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: Command[] }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!open) return
    setQ('')
    setSel(0)
    const id = window.setTimeout(() => input.current?.focus(), 0)
    return () => clearTimeout(id)
  }, [open])

  const shown = useMemo(() => {
    const f = fold(q.trim())
    return commands.filter((c) => !f || fold(`${c.label} ${c.hint ?? ''} ${c.group}`).includes(f))
  }, [q, commands])
  useEffect(() => setSel(0), [q])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  if (!open) return null
  const run = (c?: Command) => {
    if (!c || c.disabled) return
    onClose()
    c.run()
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSel((s) => Math.min(shown.length - 1, s + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel((s) => Math.max(0, s - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(shown[sel])
    }
  }

  let lastGroup = ''
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/50 px-4 pt-[14vh] backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Commands"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
        className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-hud-line bg-hud-bg/90 shadow-[0_24px_80px_rgba(0,0,0,0.6)] backdrop-blur-xl"
      >
        <div className="flex items-center gap-3 border-b border-hud-line px-4">
          <Search width="1.1em" height="1.1em" strokeWidth={1.8} className="shrink-0 text-hud-faint" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ask for something or search an action…"
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="hud-commands"
            aria-activedescendant={shown[sel] ? `cmd-${shown[sel].id}` : undefined}
            className="h-13 min-w-0 flex-1 bg-transparent text-body text-hud-fg outline-none placeholder:text-hud-faint"
          />
          <kbd className="rounded border border-hud-line px-1.5 py-0.5 text-label text-hud-faint">Esc</kbd>
        </div>
        <ul id="hud-commands" ref={list} role="listbox" className="hud-scroll max-h-[50vh] overflow-y-auto p-2">
          {shown.length === 0 && (
            <li className="px-3 py-6 text-center text-small text-hud-faint">
              Nothing matches. Press <b className="text-hud-dim">Esc</b> and ask TARS directly.
            </li>
          )}
          {shown.map((c, i) => {
            const head = c.group !== lastGroup ? (lastGroup = c.group) : null
            return (
              <li key={c.id} role="presentation">
                {head && <div className="hud-label px-3 pt-3 pb-1.5 text-hud-faint">{head}</div>}
                <div
                  id={`cmd-${c.id}`}
                  role="option"
                  aria-selected={i === sel}
                  aria-disabled={c.disabled || undefined}
                  onMouseMove={() => setSel(i)}
                  onClick={() => run(c)}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ${i === sel ? 'bg-white/[0.07]' : ''} ${c.disabled ? 'cursor-not-allowed opacity-40' : ''}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-small text-hud-fg">{c.label}</span>
                    {c.hint && <span className="block truncate text-meta text-hud-faint">{c.hint}</span>}
                  </span>
                  {c.keys && <kbd className="shrink-0 rounded border border-hud-line px-1.5 py-0.5 text-label text-hud-faint">{c.keys}</kbd>}
                </div>
              </li>
            )
          })}
        </ul>
        <div className="flex gap-4 border-t border-hud-line px-4 py-2 text-label text-hud-faint">
          <span>↑↓ move</span>
          <span>Enter run</span>
          <span className="ml-auto">Ctrl K open and close</span>
        </div>
      </div>
    </div>
  )
}
