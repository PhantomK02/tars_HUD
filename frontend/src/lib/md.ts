// Small, safe markdown for TARS replies: escape first, then bold/italic/code/lists/headings.
export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export function md(src: string): string {
  const blocks: string[] = []
  const text = esc(src).replace(/```[^\n]*\n?([\s\S]*?)(```|$)/g, (_, code: string) => {
    blocks.push(code)
    return `\u0000${blocks.length - 1}\u0000`
  })
  const inline = (s: string) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1')
  const out: string[] = []
  let list: string[] | null = null
  for (const line of text.split('\n')) {
    const li = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/)
    if (li) {
      ;(list ??= []).push(`<li>${inline(li[1])}</li>`)
      continue
    }
    if (list) {
      out.push(`<ul>${list.join('')}</ul>`)
      list = null
    }
    const h = line.match(/^#{1,6}\s+(.*)$/)
    if (h) out.push(`<h4>${inline(h[1])}</h4>`)
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`)
  }
  if (list) out.push(`<ul>${list.join('')}</ul>`)
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre>${blocks[+i]}</pre>`)
}

/** Panel text: plain, with **bold** kept. */
export const strong = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
