// Command palette (Ctrl+K) and suggestions under the conversation. Only a user's click sends a message.
import { Search } from 'iconoir-react'
import { useEffect, useMemo, useRef, useState } from 'react'

export type Prompt = { label: string; text: string; hint?: string }

export const PROMPTS: Prompt[] = [
  { label: '¿Qué hay de nuevo?', text: '¿Qué hay de nuevo hoy?', hint: 'Correo, agenda, bloqueos y tareas nuevas' },
  { label: 'Estado del proyecto', text: 'Resume el estado del proyecto activo y qué está pendiente' },
  { label: '¿Cómo van las órdenes?', text: '¿Cómo van las órdenes que te he encargado?' },
  { label: 'Briefing global', text: 'Haz un briefing diario de todos los proyectos de CASE', hint: 'Hub de CASE: todos los proyectos' },
]

export function Suggestions({ items, onPick }: { items: Prompt[]; onPick: (p: Prompt) => void }) {
  if (!items.length) return null
  return (
    <div className="flex flex-wrap gap-2" aria-label="Sugerencias">
      {items.map((p) => (
        <button
          key={p.label}
          type="button"
          title={p.hint}
          onClick={() => onPick(p)}
          className="hud-glass-pill rounded-full px-3.5 py-1 text-meta text-hud-dim transition-colors duration-200 hover:border-hud-teal/50 hover:text-hud-fg focus-visible:outline-2 focus-visible:outline-hud-teal"
        >
          {p.label}
        </button>
      ))}
    </div>
  )
}

export type Command = { id: string; group: 'Preguntar a TARS' | 'Proyectos' | 'Interfaz'; label: string; hint?: string; keys?: string; disabled?: boolean; run: () => void }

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
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/55 px-4 pt-[14vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Comandos"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
        className="hud-glass-modal w-full max-w-[560px] overflow-hidden rounded-2xl"
      >
        <div className="flex items-center gap-3 border-b border-hud-line px-4">
          <Search width="1.1em" height="1.1em" strokeWidth={1.8} className="shrink-0 text-hud-faint" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Pide algo o busca una acción…"
            aria-label="Buscar comandos"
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
              Sin resultados. Pulsa <b className="text-hud-dim">Esc</b> y pregúntale directamente a TARS.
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
                  className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 transition-colors ${i === sel ? 'bg-hud-teal/12 text-hud-fg' : ''} ${c.disabled ? 'cursor-not-allowed opacity-40' : ''}`}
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
          <span>↑↓ mover</span>
          <span>Enter ejecutar</span>
          <span className="ml-auto">Ctrl K abrir y cerrar</span>
        </div>
      </div>
    </div>
  )
}
