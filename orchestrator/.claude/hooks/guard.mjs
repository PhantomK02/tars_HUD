// TARS only writes in its own folder; systems change their own files under their own rules.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { guard } from '../../../shared/guard.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const root = path.resolve(project, '..')

guard({
  name: 'TARS',
  writeRoots: [project],
  noShellWrites: [path.join(root, 'systems')],
  blocked: [[/\b(send-mailmessage|sendmail|smtp)\b/, 'TARS does not send mail']],
})
