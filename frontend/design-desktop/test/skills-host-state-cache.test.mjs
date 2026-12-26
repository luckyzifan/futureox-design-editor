import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesignSkillsHost } from '../src/skills-host.mjs'

test('skills host reloads disabled state when the dynamic profile directory changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-skills-cache-'))
  try {
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    let current = first
    const host = createDesignSkillsHost({ skillsDir: () => current })
    const disabled = await host.toggle({ name: 'landing-page-craft', enabled: false })
    assert.equal(disabled.status, 'ok')
    assert.equal((await host.list()).skills.find(skill => skill.name === 'landing-page-craft').enabled, false)
    current = second
    assert.equal((await host.list()).skills.find(skill => skill.name === 'landing-page-craft').enabled, true)
    current = first
    assert.equal((await host.list()).skills.find(skill => skill.name === 'landing-page-craft').enabled, false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('skills host reports a non-missing scan failure without breaking built-in listings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-skills-scan-'))
  try {
    const notADirectory = path.join(root, 'file.txt')
    await writeFile(notADirectory, 'not a directory')
    const reported = []
    const host = createDesignSkillsHost({ skillsDir: notADirectory, reportError: operation => reported.push(operation) })
    const listed = await host.list()
    assert.equal(listed.status, 'ok')
    assert.ok(listed.skills.some(skill => skill.name === 'landing-page-craft'))
    assert.deepEqual(reported, ['skills-scan'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('#7623 mixed case lookup, external toggles and malformed settings preserve the local skill',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'fx-skills-state-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const host=createDesignSkillsHost({skillsDir:dir}), peer=createDesignSkillsHost({skillsDir:dir})
  assert.equal((await host.toggle({name:'Demo',enabled:false})).code,'SKILL_NOT_FOUND')
  assert.equal((await host.save({name:'Demo',body:'A local task'})).status,'ok')
  assert.equal((await host.load({name:'DEMO'})).skill.enabled,true)
  assert.equal((await peer.toggle({name:'demo',enabled:false})).status,'ok')
  assert.equal((await host.load({name:'Demo'})).skill.enabled,false)
  const state=path.join(dir,'.skills-state.json')
  const {readFile}=await import('node:fs/promises')
  for(const raw of ['{}','{"disabled":"demo"}','{"disabled":["demo",1]}','']) {
    await writeFile(state,raw)
    assert.equal((await host.toggle({name:'demo',enabled:true})).code,'SKILL_STATE_CORRUPT')
    assert.equal((await host.remove({name:'demo'})).code,'SKILL_STATE_CORRUPT')
    assert.equal(await readFile(state,'utf8'),raw)
    assert.match(await readFile(path.join(dir,'demo','SKILL.md'),'utf8'),/A local task/)
  }
})

test('#7623 removal refuses a linked skill directory',async t=>{
  const {symlink,lstat,mkdir}=await import('node:fs/promises')
  const dir=await mkdtemp(path.join(tmpdir(),'fx-skill-link-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(path.join(dir,'real'))
  const link=path.join(dir,'linked')
  await symlink(path.join(dir,'real'),link,'dir')
  const host=createDesignSkillsHost({skillsDir:dir})
  assert.equal((await host.remove({name:'Linked'})).code,'SKILL_UNSAFE_PATH')
  assert.equal((await lstat(link)).isSymbolicLink(),true)
})

test('#7623 English built-in bodies are localized with host-owned locale',async()=>{
  const host=createDesignSkillsHost({locale:'en'})
  for (const info of (await host.list()).skills) {
    const loaded=await host.load({name:info.name,locale:'zh-CN'})
    assert.doesNotMatch(loaded.skill.body,/\p{Script=Han}/u)
    assert.match(loaded.skill.body,/get_selection|get_metadata/)
  }
})
