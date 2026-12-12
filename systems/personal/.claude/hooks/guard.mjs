// The personal assistant is read-only, except reply drafts in drafts/. It never sends mail.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { guard } from '../../../../shared/guard.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

guard({
  name: 'The personal assistant',
  writeRoots: [path.join(project, 'drafts')],
  noShellWrites: [path.join(project, 'data')],
  blocked: [
    [/\b(send-mailmessage|sendmail|smtp|mailto:)/, 'the personal assistant never sends mail'],
    [/(^|[\s;|&(])(rm|del|remove-item)\s/, 'the personal assistant does not delete files'],
  ],
})
