/**
 * 把头条命令交给 ego-browser 执行,用 ego lite 里登录好的 profile。
 *
 * 出错就报错停下,不换回 Chrome:那边是另一套登录态,可能是别的账号。
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { MAYBE_SAVED } from './toutiao_api.ts'
import type { EgoJob } from './toutiao_ego_page.ts'

const DEFAULT_PROFILE = 'Profile 1'
// 比 toutiao_publish.py 的 600 秒短,让这边先收尾、说清楚原因
const TIMEOUT_MS = 570_000
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024
const ERROR_TAIL = 800
const LOG_TAG = '[toutiao]'

/** ego 不在当前目录里执行,相对路径它找不到 */
function withAbsolutePaths(input: any): any {
  return {
    ...input,
    ...(input.images && { images: input.images.map((i: any) => ({ ...i, path: path.resolve(i.path) })) }),
    ...(typeof input.cover === 'string' && { cover: path.resolve(input.cover) }),
  }
}

/** 结果写进文件,不从终端输出里解析:ego 会往里面混自己的提示。写完再改名,读到的一定是完整的 */
function scriptFor(job: EgoJob, resultFile: string): string {
  const page = new URL('./toutiao_ego_page.ts', import.meta.url).href
  return `
const { rename, writeFile } = await import('node:fs/promises');
const { runToutiao } = await import(${JSON.stringify(page)});
const result = await runToutiao(${JSON.stringify(job)}).catch((e) => ({ error: String(e?.message || e || '未知错误') }));
await writeFile(${JSON.stringify(`${resultFile}.part`)}, JSON.stringify(result));
await rename(${JSON.stringify(`${resultFile}.part`)}, ${JSON.stringify(resultFile)});
`
}

/** ego 没跑完时说清楚为什么。去掉它的更新提示和调用栈 */
function whyNoResult(command: string, { error, status, stdout, stderr }: SpawnSyncReturns<string>): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT') {
    return '找不到 ego-browser。请安装 ego lite(https://lite.ego.app),' +
      '或在 wechat-publisher.yaml 的 integrations.toutiao 里写 browser: chrome 改用 Chrome。'
  }
  const how = code === 'ETIMEDOUT' ? `${TIMEOUT_MS / 1000}s 超时` : `exit=${status}`
  const noise = /^\s+at |^\[ego-browser:notice\]/
  const detail = `${stdout ?? ''}${stderr ?? ''}`.split('\n').filter((l) => l.trim() && !noise.test(l)).join('\n')
  const hint = command === 'publish' ? `\n${MAYBE_SAVED}` : ''
  return `ego-browser 没有返回结果(${how}): ${detail.slice(-ERROR_TAIL)}${hint}`
}

export function runInEgo(command: string, input: any): object {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toutiao-'))
  const resultFile = path.join(dir, 'result.json')
  const profileId = process.env.TOUTIAO_EGO_PROFILE || DEFAULT_PROFILE
  try {
    console.error(LOG_TAG, `用 ego lite(${profileId})`)
    const ego = spawnSync('ego-browser', ['nodejs'], {
      input: scriptFor({ command, input: withAbsolutePaths(input), profileId }, resultFile),
      encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES,
    })
    if (!fs.existsSync(resultFile)) throw new Error(whyNoResult(command, ego))
    for (const line of ego.stderr.split('\n')) {
      const at = line.indexOf(LOG_TAG)
      if (at >= 0) console.error(line.slice(at))
    }
    const { error, ...data } = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
    if (error !== undefined) throw new Error(error)
    return data
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
