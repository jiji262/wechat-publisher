/**
 * 假的 ego-browser:执行 stdin 里的脚本,给它一个假的头条页面。不开浏览器、不联网。
 *
 * 照着真 ego 的脾气来(2026-12-30 实测):page.evaluate 最多等 15 秒、报错里带着整段代码、
 * 字符串形式的 waitForFunction 不收参数、重名只能从报错文字里认、结束时往 stdout 打一行空间状态、
 * 不在当前目录里执行、看不到 shell 的环境变量、console.error 前面加 [error]。
 * 所有等待都按百分之一算,测试里照样写真实的秒数。
 *
 * FAKE_EGO 是场景(JSON),FAKE_EGO_EVENTS 是记录文件,一行一个事件。
 */
import fs from 'node:fs'
import path from 'node:path'

const SPEED = 100
const EVALUATE_LIMIT_MS = 15_000

const scene = JSON.parse(process.env.FAKE_EGO || '{}')
const eventsFile = process.env.FAKE_EGO_EVENTS!
const record = (event: object) => fs.appendFileSync(eventsFile, `${JSON.stringify(event)}\n`)

if (scene.crash) {
  console.error(scene.crash)
  process.exit(1)
}

process.chdir('/')
for (const name of Object.keys(process.env)) if (name.startsWith('TOUTIAO_')) delete process.env[name]
const realError = console.error
console.error = (...a) => realError('[error]', ...a)
const realSetTimeout = setTimeout
const page: any = globalThis
page.setTimeout = (fn: () => void, ms: number) => realSetTimeout(fn, ms / SPEED)
const sleep = (ms: number) => new Promise((r) => setTimeout(r as () => void, ms))
page.window = globalThis
page.location = { href: 'about:blank' }

// ---------------------------------------------------------------- 头条的接口

const IMAGE = {
  image_uri: 'tos-cn-i-x/uri', image_url: 'https://p3.toutiaoimg.com/x',
  image_width: 960, image_height: 540, image_mime_type: 'image/png',
}

let offline = scene.offlineTimes ?? 0

async function answer(url: URL, init: any): Promise<object> {
  if (url.pathname === '/mp/agw/media/get_media_info') {
    if (offline-- > 0) throw new TypeError('Failed to fetch')
    return scene.signedOut
      ? { code: 100004, message: 'user not login' }
      : { code: 0, data: { user: { id: 7, screen_name: '测试号' } } }
  }
  if (url.pathname === '/spice/image') {
    record({ upload: url.searchParams.get('upload_source'), bytes: init.body.get('image').size })
    await sleep(scene.uploadMs ?? 0)
    return scene.uploadReply ?? { code: 0, data: IMAGE }
  }
  record({ publish: Object.fromEntries(new URLSearchParams(init.body)) })
  if (scene.diesAfterSaving) process.exit(1)
  if (scene.leavesWhilePublishing) {
    for (const key of Object.keys(page)) if (key.startsWith('__wechatPublisher')) delete page[key]
    await sleep(3_600_000)
  }
  await sleep(scene.publishMs ?? 0)
  return scene.publishReply ?? { code: 0, message: '保存成功', data: { pgc_id: '7123456789' } }
}

const signedFetch = async (url: string, init: any) => {
  const reply = await answer(new URL(url, 'https://mp.toutiao.com'), init)
  return { json: async () => reply }
}
/** 签名 SDK 晚一步才接管 fetch,被看过几次之后才换上。没接管时发出去的请求没有签名,真站会拒绝 */
const nativeFetch = async (url: string, init: any) => {
  if (!url.includes('get_media_info')) record({ unsigned: url })
  return signedFetch(url, init)
}
let looks = 0
nativeFetch.toString = () => {
  if (++looks === 3 && !scene.neverSigns) page.fetch = signedFetch
  return 'function fetch() { [native code] }'
}
page.fetch = nativeFetch

// ---------------------------------------------------------------- ego 的接口

const run = (code: unknown, arg?: unknown) => (0, eval)(typeof code === 'function' ? `(${code})(${JSON.stringify(arg)})` : String(code))

const fakePage = {
  async goto(url: string) {
    record({ goto: url })
    if (scene.loginPageDown && url.includes('/auth/')) throw new Error('page.goto timed out after 45000ms')
    page.location = { href: url }
  },
  async evaluate(code: unknown, arg?: unknown) {
    if (scene.closesOnSave && String(code).includes('article/publish')) throw new Error(`Target closed; expression: ${code}`)
    const limit = sleep(EVALUATE_LIMIT_MS).then(() => { throw new Error('page.evaluate timed out after 15000ms') })
    try {
      const value = await Promise.race([run(code, arg), limit])
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
    } catch (e) {
      throw new Error(`JavaScript evaluation failed at line 0, column 0: ${e}; expression: ${code}`)
    }
  },
  async waitForFunction(code: unknown, arg?: unknown, options: { timeout?: number } = {}) {
    if (typeof code === 'string' && arg !== undefined) throw new TypeError('page.waitForFunction string expression does not accept an argument')
    let expired = false
    setTimeout(() => { expired = true }, options.timeout ?? 30_000)
    while (!await run(code, arg)) {
      if (expired) throw new Error(`page.waitForFunction timed out after ${options.timeout}ms on page p1`)
      await sleep(100)
    }
    return true
  },
}

page.createTaskSpace = async (name: string, options: { profileId?: string }) => {
  if (scene.throwsText) throw scene.throwsText
  if (scene.noSuchProfile) throw new Error('createTaskSpace: Profile not found')
  if (scene.openSpaces?.includes(name)) throw new Error(`createTaskSpace: A task space named "${name}" already exists. Call useTaskSpace("${name}") to continue in it, or choose a different task space name.`)
  record({ space: name, profile: options.profileId ?? null })
  return {
    page: () => fakePage,
    handOff: async () => record({ handOff: name }),
    finish: async () => {
      record({ finish: name })
      if (scene.finishFails) throw new Error('finish failed')
    },
  }
}

const script = path.join(path.dirname(eventsFile), `script-${process.pid}.mjs`)
fs.writeFileSync(script, await Bun.stdin.text())
await import(script)
console.log('[1 "头条" closed]')
process.exit(0)
