'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {spawnSync}=require('node:child_process')
const YAML=require('yaml')
const {convert}=require('./txt-to-mdx')
const meta=s=>YAML.parse(s.split('\n---\n')[0].slice(4))
const body=s=>s.slice(s.indexOf('\n---\n')+5)
test('creates readable metadata without losing Unicode',()=>{const s=convert('# 秋日\n一段文字','2027-01-01');assert.equal(meta(s).title,'秋日');assert.equal(meta(s).date,'2027-01-01');assert.equal(body(s),'# 秋日\n一段文字')})
test('preserves authored YAML keys, lists, comment and multiline summary',()=>{const s=convert('\uFEFF---\r\ntitle: 原标题 # 保留\r\nsummary: |\r\n  第一段\r\n  第二段\r\ntags: [a, b]\r\n---\r\n正文');assert.deepEqual(meta(s).tags,['a','b']);assert.equal(meta(s).summary,'第一段\n第二段\n');assert.match(s,/# 保留/);assert.equal(body(s),'正文')})
test('preserves imports, JSX and vertical spacing inside code fences',()=>{const code="```jsx\nimport A from 'x'\n<Chart />\n\n\n\n```";const s=body(convert("import B from 'y'\n<Chart />\n"+code));assert.ok(s.includes(code));assert.ok(!s.includes("from 'y'"))})
test('preserves literal inline examples and similarly named real components',()=>{const s=body(convert('Use `<Chart />` or <ChartLegend />. <Chart />\n<Demo>omit</Demo>'));assert.ok(s.includes('`<Chart />`'));assert.ok(s.includes('<ChartLegend />'));assert.ok(!s.includes('omit'));assert.equal(s.match(/<Chart \/>/g).length,1)})
test('repairs unclosed tilde fence with matching length',()=>{assert.equal(body(convert('~~~~ts\ncode\n~~~')),'~~~~ts\ncode\n~~~\n~~~~')})
test('long fence can contain a shorter example',()=>{const v='````md\n```\nexample\n```\n````';assert.equal(body(convert(v)),v)})
test('bad front matter fails clearly without execution',()=>{for(const s of ['---\nkey: [\n---\nbody','---\na: b','---\n- one\n---','---\na: 1\na: 2\n---'])assert.throws(()=>convert(s))})
const cli=path.resolve(__dirname,'txt-to-mdx.js')
function fixture(t) {const wd=fs.mkdtempSync(path.join(os.tmpdir(),'mdx-cli-'));t.after(()=>fs.rmSync(wd,{recursive:true,force:true}));return wd}
function exec(wd,args) {return spawnSync(process.execPath,[cli,...args],{cwd:wd,encoding:'utf8'})}
test('documented CLI converts nested uppercase TXT into separate output and leaves input unchanged',t=>{const wd=fixture(t);fs.mkdirSync(path.join(wd,'input','嵌套'),{recursive:true});const file=path.join(wd,'input','嵌套','hello.TXT');fs.writeFileSync(file,'# Hello');assert.equal(exec(wd,[]).status,0);assert.equal(fs.readFileSync(file,'utf8'),'# Hello');assert.equal(fs.existsSync(path.join(wd,'input','嵌套','hello.mdx')),false);assert.equal(meta(fs.readFileSync(path.join(wd,'output','嵌套','hello.mdx'),'utf8')).title,'Hello')})
test('no input and overlapping trees exit nonzero',t=>{const wd=fixture(t);assert.notEqual(exec(wd,['missing','out']).status,0);fs.mkdirSync(path.join(wd,'posts'));assert.notEqual(exec(wd,['posts','posts/out']).status,0)})
test('invalid input leaves previous output intact while good files convert',t=>{const wd=fixture(t);for(const d of ['a','b'])fs.mkdirSync(path.join(wd,d));fs.writeFileSync(path.join(wd,'a','bad.txt'),'---\nkey: [\n---');fs.writeFileSync(path.join(wd,'a','ok.txt'),'# ok');fs.writeFileSync(path.join(wd,'b','bad.mdx'),'old');const r=exec(wd,['a','b']);assert.notEqual(r.status,0);assert.equal(fs.readFileSync(path.join(wd,'b','bad.mdx'),'utf8'),'old');assert.ok(fs.existsSync(path.join(wd,'b','ok.mdx')));assert.deepEqual(fs.readdirSync(path.join(wd,'b')).sort(),['bad.mdx','ok.mdx'])})

test('nested blockquote and list fences remain opaque and closed',()=>{
  const quoted='> ~~~jsx\n> <Chart />\n> import X from "x"\n> ~~~'
  const listed='- ```jsx\n  <Chart />\n  ```\n\n# End'
  const source=quoted+'\n\n'+listed+'\n<Chart />'
  assert.equal(body(convert(source)),quoted+'\n\n'+listed+'\n')
})
test('container fence ends without swallowing later prose',()=>{
  assert.equal(body(convert('> ~~~jsx\n> <Chart />\nOutside <Chart />')), '> ~~~jsx\n> <Chart />\nOutside ')
  assert.equal(body(convert('- ~~~jsx\n  <Chart />\nOutside <Chart />')), '- ~~~jsx\n  <Chart />\nOutside ')
})
test('indented code examples remain intact, including spacer lines',()=>{
  const sample='Example:\n\n    <Chart />\n\n\n    import X from "x"'
  assert.equal(body(convert(sample)),sample)
})
test('quoted JSX attributes and nested same-name components are removed without leaked tails',()=>{
  const input='Before\n<VideoPlayer title="a > b" />\n<Demo value={{ text: ">" }}><Demo>inner</Demo>outer</Demo>\nAfter'
  assert.equal(body(convert(input)),'Before\n\nAfter')
})
test('Unicode truncation never splits surrogate pairs',()=>{
  const value='A'.repeat(99)+'\u{1F33F}'+' B'.repeat(60)
  const result=meta(convert(value))
  assert.ok(result.title.endsWith('\u{1F33F}'))
  assert.equal(Array.from(result.title).length,100)
  const v2=meta(convert('A'.repeat(149)+'\u{1F33F}'+' later'))
  assert.equal(v2.summary,'A'.repeat(149)+'\u{1F33F}\u2026')
})
test('malformed UTF-8 is rejected and previous output is untouched',t=>{
  const wd=fixture(t);for(const d of ['input','output'])fs.mkdirSync(path.join(wd,d));
  fs.writeFileSync(path.join(wd,'input','legacy.txt'),Buffer.from([0xe9,0x41,0xff]));
  fs.writeFileSync(path.join(wd,'input','ok.txt'),'# valid');fs.writeFileSync(path.join(wd,'output','legacy.mdx'),'existing');
  const r=exec(wd,[]);assert.notEqual(r.status,0);assert.match(r.stderr,/UTF-8/i);
  assert.equal(fs.readFileSync(path.join(wd,'output','legacy.mdx'),'utf8'),'existing');
  assert.ok(fs.existsSync(path.join(wd,'output','ok.mdx')))
})
test('duplicate prospective output names fail without replacing either version',t=>{
  const wd=fixture(t);for(const d of ['input','output'])fs.mkdirSync(path.join(wd,d));
  const src=path.join(wd,'input');fs.writeFileSync(path.join(src,'note.txt'),'one');
  const alias=path.join(src,'note.TXT');
  // Linux CI covers truly distinct case variants; Windows/macOS filesystems may alias these names.
  if(fs.existsSync(alias)){t.skip('case-insensitive filesystem');return}
  fs.writeFileSync(alias,'two');fs.writeFileSync(path.join(src,'ok.txt'),'# valid');fs.writeFileSync(path.join(wd,'output','note.mdx'),'existing');
  const r=exec(wd,[]);assert.notEqual(r.status,0);assert.match(r.stderr,/collision/i)
  assert.equal(fs.readFileSync(path.join(wd,'output','note.mdx'),'utf8'),'existing');
  assert.ok(fs.existsSync(path.join(wd,'output','ok.mdx')))
})

// Existing files cannot be turned into a directory merely by naming another input.
test('a file/directory output conflict is detected before either write',t=>{
  const wd=fixture(t);const src=path.join(wd,'input')
  fs.mkdirSync(path.join(src,'note.mdx'),{recursive:true});fs.mkdirSync(path.join(wd,'output'))
  fs.writeFileSync(path.join(src,'note.txt'),'one');fs.writeFileSync(path.join(src,'note.mdx','child.txt'),'two')
  fs.writeFileSync(path.join(src,'ok.txt'),'# valid');fs.writeFileSync(path.join(wd,'output','note.mdx'),'prior')
  const r=exec(wd,[]);assert.notEqual(r.status,0);assert.match(r.stderr,/collision/i)
  assert.equal(fs.readFileSync(path.join(wd,'output','note.mdx'),'utf8'),'prior')
  assert.ok(fs.existsSync(path.join(wd,'output','ok.mdx')))
})
test('escaped markup remains literal',()=>{assert.equal(body(convert('Use \\<Chart />. <Chart />')),'Use \\<Chart />. ')})

test('over-indented pseudo closing fence remains literal',()=>{
  const v='~~~jsx\n    ~~~\n<Chart />\n~~~'
  assert.equal(body(convert(v)),v)
})
test('canonically identical Unicode output names are rejected portably',t=>{
  const wd=fixture(t);for(const d of ['input','output'])fs.mkdirSync(path.join(wd,d));
  const src=path.join(wd,'input'), one='caf\u00e9.txt', two='cafe\u0301.txt'
  fs.writeFileSync(path.join(src,one),'one');
  if(fs.existsSync(path.join(src,two))){t.skip('normalization-insensitive filesystem');return}
  fs.writeFileSync(path.join(src,two),'two');
  const r=exec(wd,[]);assert.notEqual(r.status,0);assert.match(r.stderr,/collision/i)
  assert.deepEqual(fs.readdirSync(path.join(wd,'output')),[])
})
