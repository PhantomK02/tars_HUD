import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const html = read('index.html')
const css = read('styles.css')

test('page has a title and a language', () => {
  assert.match(html, /<title>[^<]+<\/title>/)
  assert.match(html, /<html lang="en">/)
})

test('navigation links point to existing sections', () => {
  const targets = [...html.matchAll(/<nav>[\s\S]*?<\/nav>/g)][0][0].matchAll(/href="#([\w-]+)"/g)
  for (const [, id] of targets) assert.match(html, new RegExp(`id="${id}"`), `missing section #${id}`)
})

test('colours come from custom properties', () => {
  const root = css.match(/:root\s*{([^}]*)}/)
  assert.ok(root, ':root block missing')
  for (const name of ['--bg', '--fg', '--accent']) assert.ok(root[1].includes(name), `${name} missing`)
  const rules = css.replace(/:root\s*{[^}]*}/, '')
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b/i, 'use variables instead of hex colours outside :root')
})
