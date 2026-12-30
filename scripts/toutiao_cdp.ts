#!/usr/bin/env bun
/**
 * 头条发文的浏览器侧入口。选好浏览器,把命令交给它:
 *   ego     toutiao_ego.ts,用 ego lite 里登录好的 profile
 *   chrome  toutiao_cdp_client.ts,自己启一个独立 profile 的 Chrome
 * 具体调哪些头条接口、为什么必须过浏览器,见 toutiao_api.ts。
 *
 * 为什么不需要浏览器扩展:CDP 的 Runtime.evaluate 默认就在 MAIN world,
 * 直接就能用页面的签名能力。wechatsync 必须做成扩展,是因为扩展的
 * content script 在 isolated world,只能绕道 chrome.scripting.executeScript。
 *
 * 零依赖:只用 bun/Node 内建模块。
 *
 * 用法(JSON 走 stdin/stdout,日志走 stderr):
 *   echo '{}'        | bun toutiao_cdp.ts check
 *   echo '{images…}' | bun toutiao_cdp.ts upload
 *   echo '{title…}'  | bun toutiao_cdp.ts publish
 */
import { log, runCommand } from './toutiao_api.ts'
import { Session } from './toutiao_cdp_client.ts'
import { runInEgo } from './toutiao_ego.ts'

/** 配了就按配的来;没配时,装了 ego lite 就用 ego。选定之后出错也不换另一个 */
function pickBrowser(): 'ego' | 'chrome' {
  const wanted = process.env.TOUTIAO_BROWSER
  if (!wanted) return Bun.which('ego-browser') ? 'ego' : 'chrome'
  if (wanted === 'ego' || wanted === 'chrome') return wanted
  throw new Error(`integrations.toutiao.browser 只能写 ego 或 chrome,现在是「${wanted}」`)
}

async function runInChrome(command: string, input: any): Promise<object> {
  const session = await Session.open()
  try {
    const user = await session.waitLogin()
    log(`已登录: ${user.name} (${user.id})`)
    await session.waitSigningReady()
    return { user, ...(await runCommand(session.evaluate, command, input, user)) }
  } finally {
    await session.close()
  }
}

async function readStdin(): Promise<any> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  const text = Buffer.concat(chunks).toString('utf-8').trim()
  return text ? JSON.parse(text) : {}
}

async function main() {
  const cmd = process.argv[2]
  if (!['check', 'upload', 'publish'].includes(cmd || '')) {
    console.error('用法: bun toutiao_cdp.ts <check|upload|publish>   (JSON 走 stdin)')
    process.exit(2)
  }
  const input = await readStdin()
  try {
    const data = pickBrowser() === 'ego' ? runInEgo(cmd, input) : await runInChrome(cmd, input)
    console.log(JSON.stringify({ ok: true, ...data }))
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: (e as Error).message }))
    process.exitCode = 1
  }
}

main()
