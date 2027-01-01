#!/usr/bin/env node
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { TextDecoder } = require('node:util')
const YAML = require('yaml')

const unsupported = new Set(['VideoPlayer', 'Chart', 'Callout', 'CustomComponent', 'Interactive', 'Demo', 'Widget'])

// Strip just the container prefix for classification, never for emission.
function quotePrefix(line) {
  let rest = line, prefix = '', depth = 0, match
  while ((match = /^ {0,3}>[ \t]?/.exec(rest))) {
    prefix += match[0]; rest = rest.slice(match[0].length); depth++
  }
  return { prefix, depth, rest }
}
function indentWidth(line) {
  let column=0
  for (const c of line) {
    if (c === ' ') column++
    else if (c === '\t') column += 4-(column%4)
    else break
  }
  return column
}
function fenceStart(line) {
  const q = quotePrefix(line)
  const list = /^([ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+)/.exec(q.rest)
  const marker = list?.[0] || ''
  const content = q.rest.slice(marker.length)
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content)
  if (!match || (match[1][0] === '`' && match[2].includes('`'))) return null
  return { depth: q.depth, prefix: q.prefix, indent: indentWidth(marker.replace(/[^ \t]/g,' ')), mark: match[1] }
}

// Code fences (including quoted and list-item fences) are opaque. An indented
// literal block is protected conservatively, even if a target MDX dialect
// does not render it as a block. Raw lines, spacing and prefixes are retained.
function segments(body) {
  const chunks = []
  let prose = [], code = [], fence = null, indented = false
  const flushProse = () => { if (prose.length) chunks.push({ lines: prose }); prose = [] }
  const flushCode = () => { if (code.length) chunks.push({ code: true, lines: code }); code = []; fence = null; indented = false }
  for (const line of body.split('\n')) {
    const q = quotePrefix(line)
    if (fence) {
      // Quote/list termination implicitly closes a fenced code block.
      const endsQuote = q.depth < fence.depth
      const endsList = fence.indent > 0 && q.rest.trim() && indentWidth(q.rest)<fence.indent
      if (endsQuote || endsList) flushCode()
      else {
        code.push(line)
        const closing = new RegExp('^[ \\t]*'+fence.mark[0]+'{'+fence.mark.length+',}[ \\t]*$')
        if (q.depth === fence.depth && indentWidth(q.rest)<=fence.indent+3 && closing.test(q.rest)) flushCode()
        continue
      }
    }
    const start = fenceStart(line)
    if (start) {
      if (indented) flushCode()
      flushProse(); fence = start; code = [line]; continue
    }
    const literalIndent = /^(?: {4}|\t)/.test(q.rest)
    if (literalIndent || (indented && !q.rest.trim())) {
      if (!indented) { flushProse(); indented = true }
      code.push(line); continue
    }
    if (indented) flushCode()
    prose.push(line)
  }
  if (fence) code.push(fence.prefix + ' '.repeat(fence.indent) + fence.mark)
  flushCode(); flushProse()
  return chunks
}

function escapedAt(text, index) {
  let n = 0
  for (let p = index - 1; p >= 0 && text[p] === '\\'; p--) n++
  return n % 2 === 1
}
function tagEnd(text, start) {
  let quote = '', braces = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'" || (braces && c === '`')) quote = c
    else if (c === '{') braces++
    else if (c === '}' && braces) braces--
    else if (c === '>' && !braces) return i + 1
    else if (c === '<' && !braces) return -1
  }
  return -1
}
function cleanComponents(text) {
  // Match complete tags rather than stopping at a quoted or expression ">".
  // Paired components are removed only after their matching closing tag;
  // nested same-name components and escaped markup must not leak broken tails.
  const starts = /<(\/?)([A-Za-z][\w.:-]*)(?=[\s/>])/g
  const pending = new Map(), ranges = []
  let match
  while ((match = starts.exec(text))) {
    if (escapedAt(text, match.index)) continue
    const end = tagEnd(text, starts.lastIndex)
    if (end < 0) continue
    starts.lastIndex = end
    const name = match[2]
    if (!unsupported.has(name)) continue
    if (match[1]) {
      const opener = pending.get(name)?.pop()
      if (opener !== undefined) ranges.push([opener, end])
    } else if (/\/\s*>$/.test(text.slice(match.index, end))) ranges.push([match.index,end])
    else {
      if (!pending.has(name)) pending.set(name, [])
      pending.get(name).push(match.index)
    }
  }
  ranges.sort((a,b) => a[0]-b[0] || b[1]-a[1])
  let pos=0, out=''
  for (const [start,end] of ranges) {
    if (start >= pos) out += text.slice(pos,start)
    pos = Math.max(pos,end)
  }
  return out + text.slice(pos)
}

function cleanProse(value) {
  // Preserve inline literal spans before cleaning unsupported markup, including multiline spans.
  const literals = []
  let key = '\u0000mdx'
  while (value.includes(key)) key += 'x'
  const saved = value.replace(/(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g, whole => key + (literals.push(whole) - 1) + '\u0000')
  const noImports = saved.replace(/^[ \t]*import[ \t]+.+?[ \t]+from[ \t]+['"][^'"\n]+['"];?[ \t]*$/gm, '')
  return cleanComponents(noImports).replace(/\n{3,}/g, '\n\n').replace(new RegExp(key + '(\\d+)\u0000', 'g'), (_, i) => literals[i])
}

function truncate(text, limit, suffix='') {
  const chars = Array.from(text)
  return chars.length > limit ? chars.slice(0,limit).join('')+suffix : text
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
  const parts = segments(lines.join('\n')).map(p => ({ code: p.code, value: p.code ? p.lines.join('\n') : cleanProse(p.lines.join('\n')) }))
  const prose = parts.filter(p => !p.code).map(p => p.value).join('\n')
  const body = parts.map(p => p.value).join('\n')
  const title = prose.split('\n').map(l => l.trim()).find(Boolean) || 'Untitled'
  if (!doc.get('title')) doc.set('title', truncate(title.replace(/^#+\s*/, ''),100))
  if (!doc.get('date')) doc.set('date', today)
  if (!doc.has('tags')) doc.set('tags', [])
  if (!doc.has('draft')) doc.set('draft', false)
  if (!String(doc.get('summary') ?? '').trim()) {
    const s = prose.replace(/^#+\s+/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()
    doc.set('summary', truncate(s,150,'\u2026'))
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
const outputKey = p => p.normalize('NFC').toLowerCase().split(path.sep).join('/')
function planOutputs(input, output) {
  const jobs = [], byTarget = new Map(), conflicts = new Set()
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
      const source = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(source)
      else if (entry.isFile() && /\.txt$/i.test(entry.name)) {
        const relative = path.relative(input,source)
        const name = relative.replace(/\.txt$/i, '.mdx')
        const key = outputKey(name)
        const job = {source,target:path.join(output,name),relative,key}
        jobs.push(job)
        if (!byTarget.has(key)) byTarget.set(key,[])
        byTarget.get(key).push(job)
      }
    }
  }
  visit(input)
  for (const [key,group] of byTarget) {
    if (group.length > 1) conflicts.add(key)
    let parent = key
    while (parent.includes('/')) {
      parent = parent.slice(0,parent.lastIndexOf('/'))
      if (byTarget.has(parent)) { conflicts.add(parent); conflicts.add(key) }
    }
  }
  return {jobs,conflicts}
}
function readUtf8(source) {
  const bytes=fs.readFileSync(source)
  try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes) }
  catch {throw new Error('Invalid UTF-8; convert this source to UTF-8 before retrying')}
}
function run(input = 'input', output = 'output') {
  input = path.resolve(input); output = path.resolve(output)
  rejectLinkedAncestors(input); rejectLinkedAncestors(output)
  if (!fs.statSync(input).isDirectory()) throw new Error('Input must be a directory')
  const isInside = (a,b) => { const r=path.relative(a,b); return !r || (r !== '..' && !r.startsWith('..'+path.sep) && !path.isAbsolute(r)) }
  if (isInside(input, output) || isInside(output, input)) throw new Error('Input and output must be separate, non-overlapping directories')
  let successes = 0, failures = 0
  const {jobs,conflicts}=planOutputs(input,output)
  for (const {source,target,relative,key} of jobs) {
    if (conflicts.has(key)) {
      failures++
      console.error(relative + ': Output path collision; rename the conflicting input(s)')
      continue
    }
    let temp
    try {
      rejectLinkedAncestors(target)
      const result = convert(readUtf8(source))
      fs.mkdirSync(path.dirname(target), {recursive:true})
      temp = target + '.' + randomUUID() + '.tmp'
      fs.writeFileSync(temp, result, {encoding:'utf8',flag:'wx'})
      fs.renameSync(temp, target); temp = undefined; successes++
      console.log('OK ' + relative)
    } catch (err) { failures++; console.error(relative + ': ' + err.message) }
    finally { if (temp) fs.rmSync(temp, {force:true}) }
  }
  console.log(successes + ' converted; ' + failures + ' failed.')
  return failures === 0 ? 0 : 1
}
if (require.main === module) {
  try {process.exitCode = run(process.argv[2], process.argv[3])}
  catch (err) { console.error(err.message); process.exitCode = 1 }
}
module.exports = {convert, run}
