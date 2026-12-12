// The code agents only write in their workspace (system.toml) and never push to main/master.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { guard } from '../../../../shared/guard.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const toml = readFileSync(path.join(project, 'system.toml'), 'utf8')
const ws = toml.match(/^\s*workspace\s*=\s*["']([^"']+)["']/m)?.[1] ?? 'workspace'
const workspace = path.resolve(project, ws)

guard({
  name: 'The code agents',
  writeRoots: [workspace],
  blocked: [
    [/\bgit\b[^|;&]*?\bpush\b(?![^|;&]*\btars\/)/, 'push only tars/* branches'],
    [/\bgit\b[^|;&]*?\bpush\b[^|;&]*\b(main|master)\b/, 'never push to main or master'],
    [/\bgit\b[^|;&]*?\b(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s)/, 'discarding work is not allowed'],
    [/\bgh\b[^|;&]*\bpr\s+merge\b/, 'merging is for the user to do'],
  ],
})
