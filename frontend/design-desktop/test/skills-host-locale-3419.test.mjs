import assert from 'node:assert/strict'
import test from 'node:test'
import { BUILTIN_DESIGN_SKILLS, createDesignSkillsHost } from '../src/skills-host.mjs'

test('skills-host localizes built-in skill descriptions for zh-CN and en (#3419)', async () => {
  const zhHost = createDesignSkillsHost()
  const zh = await zhHost.list()
  assert.equal(zh.status, 'ok')
  const landingZh = zh.skills.find(skill => skill.name === 'landing-page-craft')
  const componentZh = zh.skills.find(skill => skill.name === 'component-spec')
  assert.ok(landingZh && componentZh)
  for (const term of ['Hero', 'CTA']) {
    assert.equal(landingZh.description.includes(term), false, `zh landing description still contains ${term}`)
  }
  assert.match(landingZh.description, /首屏主视觉/)
  assert.match(landingZh.description, /行动按钮/)
  for (const term of ['Default', 'Hover', 'Active', 'Disabled']) {
    assert.equal(componentZh.description.includes(term), false, `zh component description still contains ${term}`)
  }
  assert.match(componentZh.description, /默认 \/ 悬停 \/ 激活 \/ 禁用/)
  assert.ok(BUILTIN_DESIGN_SKILLS.every(skill => skill.descriptionEn && skill.titleEn))

  const enHost = createDesignSkillsHost({ locale: () => 'en' })
  const en = await enHost.list()
  assert.equal(en.status, 'ok')
  const landingEn = en.skills.find(skill => skill.name === 'landing-page-craft')
  const componentEn = en.skills.find(skill => skill.name === 'component-spec')
  assert.match(landingEn.description, /Hero/)
  assert.match(landingEn.description, /CTA/)
  assert.match(componentEn.description, /Default \/ Hover \/ Active \/ Disabled/)
  assert.equal(/[\u4e00-\u9fff]/.test(landingEn.title), false)
  const loadedEn = await enHost.load({ name: 'landing-page-craft' })
  assert.equal(loadedEn.status, 'ok')
  assert.match(loadedEn.skill.description, /Hero/)

  const requestedEn = await zhHost.list({ locale: 'en' })
  assert.equal(requestedEn.status, 'ok')
  assert.match(requestedEn.skills.find(skill => skill.name === 'component-spec').description, /Default \/ Hover/)
  const requestedZh = await zhHost.load({ name: 'component-spec', locale: 'zh-CN' })
  assert.equal(requestedZh.status, 'ok')
  assert.match(requestedZh.skill.description, /默认 \/ 悬停 \/ 激活 \/ 禁用/)
})
