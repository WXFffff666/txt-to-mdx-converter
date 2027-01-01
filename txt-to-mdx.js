#!/usr/bin/env node
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const YAML = require('yaml')

// Fence payload is opaque, including import statements, JSX and significant blank lines.
function segments(body) {
  const chunks = []
  let prose = [], code = [], fence
  for (const line of body.split('\n')) {
    if (fence) {
      code.push(line)
      if (new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}[ \\t]*$').test(line)) {
        chunks.push({ code: true, lines: code }); code = []; fence = null
      }
    } else {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        if (prose.length) chunks.push({ lines: prose })
        prose = []; fence = match[1]; code = [line]
      } else prose.push(line)
    }
  }
  if (fence) chunks.push({ code: true, lines: [...code, fence] })
  if (prose.length) chunks.push({ lines: prose })
  return chunks
}

function cleanProse(value) {
  // Preserve inline literal spans before cleaning unsupported markup, including multiline spans.
  const literals = []
  let key = '\u0000mdx'
  while (value.includes(key)) key += 'x'
  const saved = value.replace(/(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g, whole => key + (literals.push(whole) - 1) + '\u0000')
  let out = saved.replace(/^[ \t]*import[ \t]+.+?[ \t]+from[ \t]+['"][^'"\n]+['"];?[ \t]*$/gm, '')
  for (const name of ['VideoPlayer', 'Chart', 'Callout', 'CustomComponent', 'Interactive', 'Demo', 'Widget']) {
    out = out.replace(new RegExp('<' + name + '(?=[\\s/>])[^>]*?\\s*/>', 'g'), '')
    out = out.replace(new RegExp('<' + name + '(?=[\\s>])[^>]*>[\\s\\S]*?</' + name + '\\s*>', 'g'), '')
  }
  return out.replace(/\n{3,}/g, '\n\n').replace(new RegExp(key + '(\\d+)\u0000', 'g'), (_, i) => literals[i])
}

function convert(raw, today = new Date().toISOString().slice(0, 10)) {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let lines = normalized.split('\n')
  let doc = new YAML.Document({})
  if (lines[0].trimEnd() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(line))
    if (end < 0) throw new Error('Unclosed YAML front matter')
    doc = YAML.parseDocument(lines.slice(1, end).join('\n'))
    if (doc.errors.length) throw new Error('Invalid YAML front matter: ' + doc.errors[0].message.split('\n')[0])
    if (doc.contents === null) doc = new YAML.Document({})
    if (!YAML.isMap(doc.contents)) throw new Error('Front matter must be a mapping')
    lines = lines.slice(end + 1)
  }
  const parts = segments(lines.join('\n'))
  const prose = parts.filter(p => !p.code).map(p => cleanProse(p.lines.join('\n'))).join('\n')
  const body = parts.map(p => p.code ? p.lines.join('\n') : cleanProse(p.lines.join('\n'))).join('\n')
  const title = prose.split('\n').map(l => l.trim()).find(Boolean) || 'Untitled'
  if (!doc.get('title')) doc.set('title', title.replace(/^#+\s*/, '').slice(0, 100))
  if (!doc.get('date')) doc.set('date', today)
  if (!doc.has('tags')) doc.set('tags', [])
  if (!doc.has('draft')) doc.set('draft', false)
  if (!String(doc.get('summary') ?? '').trim()) {
    const s = prose.replace(/^#+\s+/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()
    doc.set('summary', s.length > 150 ? s.slice(0, 150) + '…' : s)
  }
  doc.delete('categories') // Legacy converter policy.
  return '---\n' + doc.toString({ lineWidth: 0 }) + '---\n' + body
}

function rejectLinkedAncestors(p) {
  const abs = path.resolve(p)
  const parent = path.dirname(abs)
  if (abs !== parent) rejectLinkedAncestors(parent)
  const st = fs.lstatSync(abs, {throwIfNoEntry:false})
  if (st?.isSymbolicLink()) throw new Error('Refusing symbolic link: ' + abs)
}

function run(input = 'input', output = 'output') {
  input = path.resolve(input); output = path.resolve(output)
  rejectLinkedAncestors(input); rejectLinkedAncestors(output)
  if (!fs.statSync(input).isDirectory()) throw new Error('Input must be a directory')
  const isInside = (a,b) => { const r=path.relative(a,b); return !r || (r !== '..' && !r.startsWith('..'+path.sep) && !path.isAbsolute(r)) }
  if (isInside(input, output) || isInside(output, input)) throw new Error('Input and output must be separate, non-overlapping directories')
  let successes = 0, failures = 0
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
      const source = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(source)
      else if (entry.isFile() && /\.txt$/i.test(entry.name)) {
        const target = path.join(output, path.relative(input, source).replace(/\.txt$/i, '.mdx'))
        let temp
        try {
          rejectLinkedAncestors(target)
          const result = convert(fs.readFileSync(source, 'utf8'))
          fs.mkdirSync(path.dirname(target), {recursive:true})
          temp = target + '.' + randomUUID() + '.tmp'
          fs.writeFileSync(temp, result, {encoding:'utf8',flag:'wx'})
          fs.renameSync(temp, target); temp = undefined; successes++
          console.log('OK ' + path.relative(input, source))
        } catch (err) { failures++; console.error(path.relative(input, source) + ': ' + err.message) }
        finally { if (temp) fs.rmSync(temp, {force:true}) }
      }
    }
  }
  visit(input)
  console.log(successes + ' converted; ' + failures + ' failed.')
  return failures === 0 ? 0 : 1
}
if (require.main === module) {
  try {process.exitCode = run(process.argv[2], process.argv[3])}
  catch (err) { console.error(err.message); process.exitCode = 1 }
}
module.exports = {convert, run}
