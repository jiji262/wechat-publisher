/**
 * 头条发文在 ego-browser 里执行的部分,由 toutiao_ego.ts 送进去。
 *
 * createTaskSpace 由 ego 的运行时注入,用法见 `ego-browser skill`。
 */
import {
  PUBLISH_PAGE, SIGNING_FAILED, SIGNING_READY, SIGNING_TIMEOUT_MS,
  askWho, log, runCommand, sleep, type Evaluate, type User,
} from './toutiao_api.ts'

const LOGIN_PAGE = 'https://mp.toutiao.com/auth/page/login'
/** 带上 profile:别的 profile 的登录页开着不算,不然用户会登进错的那个 */
const loginSpace = (profileId: string) => `头条登录（${profileId}）`
const GOTO = { timeout: 45_000, waitUntil: 'domcontentloaded' }
const REQUEST_TIMEOUT_MS = 120_000
const REASON_LENGTH = 300

export interface EgoJob { command: string; input: any; profileId: string }

/** 页面里那次请求的状态。跳走之后整个就没了 */
interface Slot<T> { pending?: boolean; value?: T; error?: string }

// 只声明用到的部分
interface EgoPage {
  goto(url: string, options: { timeout: number; waitUntil: string }): Promise<unknown>
  evaluate<T>(code: string): Promise<T>
  waitForFunction(fn: string | ((key: string) => boolean), key: string | undefined, options: { timeout: number }): Promise<unknown>
}
interface EgoTask {
  page(label: string): EgoPage
  handOff(): Promise<unknown>
  finish(options: { keep: string[] }): Promise<unknown>
}
declare const createTaskSpace: (name: string, options: { profileId: string }) => Promise<EgoTask>

/**
 * ego 的 page.evaluate 最多等 15 秒,到点就报错,请求却还在页面里接着跑 —— 传大图、存草稿都可能超过。
 * 所以只用它发起,结果记在 window 上,再等结果出现。
 *
 * 失败也当数据带回来:直接抛的话,ego 会把整段代码(含图片的 base64)拼进报错里。发起时就失败的,把那段截掉。
 */
const evaluateIn = (page: EgoPage): Evaluate => async <T>(expr: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> => {
  const key = `__wechatPublisher_${crypto.randomUUID()}`
  const slot = `window[${JSON.stringify(key)}]`
  await page.evaluate(`(() => {
    ${slot} = { pending: true };
    Promise.resolve(${expr}).then(
      (value) => { ${slot} = { value } },
      (e) => { ${slot} = { error: String((e && e.message) || e) } });
  })()`).catch((e: Error) => { throw new Error(e.message.split('; expression:')[0].slice(0, REASON_LENGTH)) })
  await page.waitForFunction((k: string) => !(window as any)[k]?.pending, key, { timeout: timeoutMs })
    .catch((e: Error) => { throw new Error(/timed out/.test(e.message) ? `等了 ${timeoutMs / 1000} 秒没有结果` : e.message) })
  const result = await page.evaluate<Slot<T> | null>(`(() => { const r = ${slot}; delete ${slot}; return r || null })()`)
  if (!result) throw new Error('页面中途跳走了')
  if (result.error !== undefined) throw new Error(result.error)
  return result.value as T
}

async function openSpace(name: string, profileId: string): Promise<EgoTask> {
  try {
    return await createTaskSpace(name, { profileId })
  } catch (e) {
    if (!/Profile not found/.test((e as Error).message)) throw e
    throw new Error(
      `ego lite 里没有「${profileId}」这个 profile。在 wechat-publisher.yaml 的 integrations.toutiao 里` +
      '把 ego_profile 改成登录头条号的那个,或写 browser: chrome 改用 Chrome。')
  }
}

/**
 * 没登录为 null。页面刚打开时可能还没准备好、正在跳去登录页,所以多问几次再下结论。
 * 一直没问成就报原因,别当成没登录:多半是断网,登录也没用。
 */
async function findUser(evaluate: Evaluate): Promise<User | null> {
  let failed: string | undefined
  for (let i = 0; i < 4; i++) {
    const answer = await askWho(evaluate).catch((e: Error) => ({ user: null, failed: e.message }))
    if (answer.user) return answer.user
    failed = answer.failed
    await sleep(2000)
  }
  if (failed) throw new Error(`查不到头条的登录状态: ${failed}`)
  return null
}

/** 把登录页交给用户,没加载出来也交,刷新一下就行。返回它在哪。上次的还开着就不再开一个 */
async function openLogin(profileId: string): Promise<string> {
  const where = `登录页已经开在 ego lite 的任务空间「${loginSpace(profileId)}」里`
  let task: EgoTask
  try {
    task = await openSpace(loginSpace(profileId), profileId)
  } catch (e) {
    if (/already exists/.test((e as Error).message)) return `${where}(里面要是换成了别的页面,先关掉这个空间)`
    throw e
  }
  await task.page('p1').goto(LOGIN_PAGE, GOTO).catch(() => {})
  await task.handOff()
  return where
}

export async function runToutiao({ command, input, profileId }: EgoJob): Promise<object> {
  // 名字带随机后缀,同时发两篇不撞名
  const task = await openSpace(`头条发布 ${crypto.randomUUID().slice(0, 8)}`, profileId)
  try {
    const page = task.page('p1')
    await page.goto(PUBLISH_PAGE, GOTO)
    const evaluate = evaluateIn(page)
    const user = await findUser(evaluate)
    if (!user) {
      throw new Error(
        `头条号还没登录。${await openLogin(profileId)},登录后重跑。` +
        '和微信一起发的只重跑头条(--platform toutiao),不然微信会多一份草稿。')
    }
    log(`已登录: ${user.name} (${user.id})`)
    await page.waitForFunction(SIGNING_READY, undefined, { timeout: SIGNING_TIMEOUT_MS })
      .catch(() => { throw new Error(SIGNING_FAILED) })
    return { user, ...(await runCommand(evaluate, command, input, user)) }
  } finally {
    // 关不掉最多留个标签页,不能因此丢了已经拿到的结果
    await task.finish({ keep: [] }).catch(() => {})
  }
}
