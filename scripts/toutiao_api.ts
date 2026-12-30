/**
 * 头条的接口和页面探针。ego 和 Chrome 两种方式共用,接口改版只改这里。
 *
 * 为什么需要浏览器:mp.toutiao.com 的发布接口强制 msToken/a_bogus 签名,
 * 由页面里的字节风控 SDK(bdms.js)劫持 window.fetch 现算。实测对照:
 *   页面 fetch(自动签名) → code 0 保存成功
 *   iframe 原生 fetch(无签名) → code 7050 保存失败
 *
 * ego 的 Node 也会加载这个文件。它只抹掉类型、不做转换,所以不能用 enum 和参数属性。
 */
import fs from 'node:fs'

export const PUBLISH_PAGE = 'https://mp.toutiao.com/profile_v4/graphic/publish?from=toutiao_pc'
export const SIGNING_TIMEOUT_MS = 45_000
export const SIGNING_FAILED =
  '页面的签名 SDK 未就绪(45s 超时)。可能是网络问题导致 bdms.js 没加载出来,请重试。'
/** 存草稿没等到答复时的提醒:每次都是新建,直接重跑会多一份 */
export const MAYBE_SAVED = '草稿可能已经存进去了,先看一眼头条的草稿箱,没有再重跑。'

/** 在头条页面里执行一段表达式,等它的 Promise 有结果 */
export type Evaluate = <T>(expr: string, timeoutMs?: number) => Promise<T>
export interface User { id: number; name: string }

export const log = (...a: unknown[]) => console.error('[toutiao]', ...a)
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------- 探针

/** 问一次当前登录的是哪个头条号。user 为 null 是没登录;failed 有值是没问成,说不清登没登录 */
export function askWho(ev: Evaluate): Promise<{ user: User | null; failed?: string }> {
  return ev(`(async () => {
    try {
      const r = await fetch('https://mp.toutiao.com/mp/agw/media/get_media_info', {credentials:'include'});
      const j = await r.json();
      return {user: j && j.data && j.data.user ? {id:j.data.user.id, name:j.data.user.screen_name} : null};
    } catch (e) { return {user: null, failed: String((e && e.message) || e)} }
  })()`, 30_000)
}

/** 在发文页,且风控 SDK 已经劫持了 window.fetch。没劫持就发请求会拿到 7050 保存失败 */
export const SIGNING_READY = `(() => {
  try {
    return location.href.includes('graphic/publish')
      && !/\\[native code\\]/.test(window.fetch.toString());
  } catch (e) { return false }
})()`

// ---------------------------------------------------------------- 命令

/** user 是现在登录的号。check 只看登录态,没有别的要做 */
export async function runCommand(ev: Evaluate, command: string, input: any, user: User): Promise<object> {
  if (command === 'upload') return cmdUpload(ev, input)
  if (command !== 'publish') return {}
  // 传图和存草稿是分两次开的页面。中间换了号就停:图在原来那个号里
  if (input.user && input.user.id !== user.id) {
    throw new Error(`传图时登录的是「${input.user.name}」,现在是「${user.name}」,没有存草稿。`)
  }
  return cmdPublish(ev, input)
}

// 图片是 base64 内联进 Runtime.evaluate 的表达式里走 CDP WebSocket 的,
// 单条消息有上限(bun 默认 16MB)。超了会报成"CDP 连接断开"那种看不懂的错,
// 所以先自己拦一道,给人话。base64 膨胀约 4/3,留出余量取 9MB。
const MAX_IMAGE_BYTES = 9 * 1024 * 1024

/** 把本地图片经 /spice/image 上传到头条 CDN。body 与 cover 用不同的 upload_source。 */
async function uploadImage(ev: Evaluate, filePath: string, kind: 'body' | 'cover') {
  if (!fs.existsSync(filePath)) throw new Error(`图片不存在: ${filePath}`)
  const size = fs.statSync(filePath).size
  if (size > MAX_IMAGE_BYTES) {
    throw new Error(
      `图片过大(${(size / 1024 / 1024).toFixed(1)}MB > ${MAX_IMAGE_BYTES / 1024 / 1024}MB): ` +
      `${filePath}。请先压缩后重试。`)
  }
  const b64 = fs.readFileSync(filePath).toString('base64')
  const query = kind === 'cover'
    ? 'upload_source=20020003&aid=1231&device_platform=web&need_cover_url=1'
    : 'upload_source=20020002&aid=1231&device_platform=web'
  return ev<any>(`(async () => {
    const bin = atob(${JSON.stringify(b64)});
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    const fd = new FormData();
    fd.append('image', new Blob([buf]), 'image.jpg');
    const r = await fetch('https://mp.toutiao.com/spice/image?${query}',
      {method:'POST', credentials:'include', body: fd});
    const j = await r.json();
    if (j.code !== 0 || !j.data || !j.data.image_uri) {
      throw new Error('图片上传失败: ' + (j.message || j.code));
    }
    return j.data;
  })()`)
}

async function cmdUpload(ev: Evaluate, input: any) {
  const images: Record<string, any> = {}
  const list: { key: string; path: string }[] = input.images || []
  for (let i = 0; i < list.length; i++) {
    log(`上传正文图 ${i + 1}/${list.length}`)
    images[list[i].key] = await uploadImage(ev, list[i].path, 'body')
  }
  let cover = null
  if (input.cover) {
    log('上传封面')
    cover = await uploadImage(ev, input.cover, 'cover')
  }
  return { images, cover }
}

/** 写草稿。save=0 存草稿,不直接发布 —— 与本 skill 微信侧的约定一致。 */
async function cmdPublish(ev: Evaluate, input: any) {
  const covers = input.cover ? [{
    url: input.cover.image_url, uri: input.cover.image_uri, web_uri: input.cover.image_uri,
    ic_uri: '', width: input.cover.image_width, height: input.cover.image_height,
    thumb_width: input.cover.image_width, thumb_height: input.cover.image_height, id: 0, pos: 0,
  }] : []
  const payload = {
    title: input.title, content: input.content,
    covers: JSON.stringify(covers),
    // 1 无封面、2 单图、3 三图。填错的话,一打开编辑器它就自动保存,把封面清空
    coverType: input.cover ? 2 : 1,
  }
  const res = await ev<any>(`(async () => {
    const P = ${JSON.stringify(payload)};
    const fields = {
      pgc_id: '0', source: '29', content: P.content, title: P.title,
      search_creation_info: '{"searchTopOne":0,"abstract":"","clue_id":""}',
      title_id: Date.now() + '_' + Math.floor(Math.random() * 1e16),
      mp_editor_stat: '{}', is_refute_rumor: '0',
      save: '0', timer_status: '0', timer_time: '', educluecard: '',
      draft_form_data: JSON.stringify({coverType: P.coverType}),
      pgc_feed_covers: P.covers,
      article_ad_type: '3', is_fans_article: '0', govern_forward: '0', praise: '0',
      disable_praise: '0', tree_plan_article: '0', activity_tag: '0',
      trends_writing_tag: '0', claim_exclusive: '0',
      extra: JSON.stringify({content_source: 100000000402, content_word_cnt: P.content.length,
        is_multi_title: 0, sub_titles: [],
        gd_ext: {entrance:'', from_page:'publisher_mp', enter_from:'PC',
                 device_platform:'mp', is_message: 0}}),
    };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) p.set(k, v);
    const r = await fetch('https://mp.toutiao.com/mp/agw/article/publish?source=mp&type=article&aid=1231&mp_publish_ab_val=0',
      {method:'POST', credentials:'include',
       headers:{'Content-Type':'application/x-www-form-urlencoded'}, body: p.toString()});
    const j = await r.json();
    return {code: j.code, msg: j.message || j.reason, pgc_id: j.data && j.data.pgc_id};
  })()`).catch((e: Error) => {
    throw new Error(`没等到头条的答复(${e.message})。${MAYBE_SAVED}`)
  })
  // 有明确的错误码才算被拒。说成功却没给编号、或者看不懂的答复,都说不清存没存
  if (res.code) throw new Error(`头条拒绝保存: [${res.code}] ${res.msg || '未知错误'}`)
  if (res.code !== 0 || !res.pgc_id) {
    throw new Error(`头条的答复里没有草稿编号(${res.msg || '没有说明'})。${MAYBE_SAVED}`)
  }
  return {
    pgc_id: String(res.pgc_id),
    draft_url: `https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=${res.pgc_id}`,
  }
}
