// TARS only writes in its own folder; systems change their own files under their own rules.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { guard } from '../../../shared/guard.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const root = path.resolve(project, '..')
const read = (f) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return ''
  }
}

// config.toml plus config.local.toml (this machine's settings). Only the few keys the hook needs are read.
const config = read(path.join(root, 'config.toml')) + '\n' + read(path.join(root, 'config.local.toml'))
const tomlString = (text, key) => [...text.matchAll(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, 'gm'))].at(-1)?.[1]
// Lines of every [name] table in the text (a table may appear in both files; later lines win when read in order).
const section = (text, name) => {
  let inside = false
  const out = []
  for (const line of text.split('\n')) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/)
    if (header) inside = header[1].trim() === name
    else if (inside) out.push(line)
  }
  return out.join('\n')
}

// Folders with systems: the repository's systems/ and the private ones in [systems] extra.
const extra = [...section(config, 'systems').matchAll(/^\s*extra\s*=\s*\[([^\]]*)\]/gm)]
  .flatMap((m) => [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => path.resolve(root, x[1])))
const systems = []
for (const base of [path.join(root, 'systems'), ...extra]) {
  let ids = []
  try {
    ids = readdirSync(base)
  } catch {}
  for (const id of ids) {
    const toml = read(path.join(base, id, 'system.toml'))
    if (toml && !systems.some((s) => s.id === id)) systems.push({ id, folder: path.join(base, id), toml })
  }
}

// Systems with projects (requires_project = true): delegate.py already refuses them without --project; this is a
// second layer. Systems installed elsewhere (system_dir, or [systems.<id>] system_dir): no shell writes there.
const needProject = systems.filter((s) => /^\s*requires_project\s*=\s*true\b/m.test(s.toml)).map((s) => s.id)
const external = []
for (const s of systems) {
  const dir = tomlString(section(config, `systems.${s.id}`), 'system_dir') || tomlString(s.toml, 'system_dir')
  if (dir && dir.trim()) external.push(path.resolve(s.folder, dir))
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const blocked = [[/\b(send-mailmessage|sendmail|smtp)\b/, 'TARS does not send mail']]
if (needProject.length)
  blocked.push([
    // Looks for the flag up to the end of this command (| ; &), skipping quoted text: the order itself may contain them.
    new RegExp(
      `delegate\\.py["']?\\s+["']?(${needProject.map(esc).join('|')})["']?\\s` +
        `(?!(?:"[^"]*"|'[^']*'|[^|;&"'])*?(--project[\\s=]|--hub\\b))`,
    ),
    `delegating to ${needProject.join(', ')} needs --project <slug> (the active project unless the user named another), or --hub for work across projects`,
  ])

guard({
  name: 'TARS',
  writeRoots: [project],
  noShellWrites: [path.join(root, 'systems'), ...extra, ...external.filter((d) => existsSync(d))],
  blocked,
})
