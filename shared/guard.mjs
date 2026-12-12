// Shared PreToolUse safety hook. Each Claude Code project (the orchestrator and every system) has a small
// .claude/hooks/guard.mjs that calls guard() with its own rules. Exit code 2 blocks the tool call; the reason goes
// to stderr, where the agent reads it.
import { readFileSync } from 'node:fs'
import path from 'node:path'

// Never allowed, in any project.
const ALWAYS = [
  [/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)[a-z]*\s+(\/|~|\$home|[a-z]:\/?)(\s|$)/, 'deleting a whole drive or home folder'],
  [/\bgit\b[^|;&]*?\bpush\b[^|;&]*\s(--force\b|-f\b|--force-with-lease\b)/, 'force push'],
  [/\b(curl|wget|iwr|invoke-webrequest)\b[^|]*\|\s*(sh|bash|zsh|iex|invoke-expression|python)\b/, 'running a script downloaded from the internet'],
  [/\b(mkfs|format\s+[a-z]:|diskpart|shutdown|reboot)\b/, 'system-level command'],
  [/(^|[\s;|&])(cat|type|get-content)\s+[^\n]*(\.env\b|id_rsa|\.ssh\/|credentials)/, 'reading secrets'],
]

const WRITE_VERBS = /(^|[\s;|&(])(rm|del|erase|rmdir|rd|mv|move|ren|rename|cp|copy|remove-item|move-item|rename-item|set-content|add-content|out-file|clear-content|new-item|copy-item|robocopy|xcopy|truncate|tee|touch|mkdir|md)(\s|$)|sed\s+-i|>{1,2}/

const norm = (p) =>
  String(p ?? '')
    .replace(/\\/g, '/')
    .toLowerCase()
    .replace(/(^|[\s"'=(])\/([a-z])\//g, '$1$2:/')

function block(reason) {
  process.stderr.write(`Blocked by the safety hook: ${reason}\n`)
  process.exit(2)
}

/**
 * @param {object} rules
 * @param {string}   rules.name        who is speaking, for messages
 * @param {string[]} rules.writeRoots  absolute folders the project may write in (Write/Edit tools)
 * @param {string[]} [rules.noShellWrites] absolute folders shell commands must not modify
 * @param {[RegExp, string][]} [rules.blocked] extra command patterns to refuse (matched on the lower-cased command)
 */
export function guard({ name, writeRoots, noShellWrites = [], blocked = [] }) {
  let req
  try {
    req = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    block('could not read the tool request')
  }
  const tool = req.tool_name ?? ''
  const input = req.tool_input ?? {}
  const cwd = req.cwd || process.cwd()

  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const target = norm(path.resolve(cwd, input.file_path || input.notebook_path || ''))
    const ok = writeRoots.some((r) => target === norm(r) || target.startsWith(norm(r).replace(/\/?$/, '/')))
    if (!ok) block(`${name} may only write in ${writeRoots.map((r) => path.basename(r)).join(', ')} (tried ${target})`)
    return
  }

  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = norm(input.command)
    for (const [re, why] of [...ALWAYS, ...blocked]) if (re.test(cmd)) block(why)
    const touches = noShellWrites.some((r) => cmd.includes(norm(r)))
    if (touches && WRITE_VERBS.test(cmd)) block(`${name} must not modify that folder from the shell`)
  }
}
