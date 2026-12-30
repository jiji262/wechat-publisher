import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

import { logger } from '../utils/logger.js';
import { cookie_header, fetch_with_timeout } from '../utils/http.js';

const MAX_HOPS = 10;
const HOP_TIMEOUT_MS = 30_000;
const COOKIE_HOST = /(^|\.)google\.com$/;
const GOOGLE_CONTENT_HOST = /(^|\.)google(usercontent)?\.com$/;
// 只带 .google.com 域级鉴权 Cookie,跟浏览器一致;第三方图片站一个都不给
const DOMAIN_COOKIE = /^(SID|HSID|SSID|APISID|SAPISID|SIDCC|NID|__Secure-[13]P(SID|SIDTS|SIDCC|SIDRTS|APISID))$/;

// 2026-11 起 gg-dl 链接不带 alr=yes 会返回 403
function with_alr(url: string): string {
  if (!new URL(url).pathname.startsWith('/gg-dl/') || url.includes('alr=')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}alr=yes`;
}

function request_headers(url: string, cookies: Record<string, string> | null): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0',
    Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    Referer: 'https://gemini.google.com/',
  };
  const { protocol, hostname } = new URL(url);
  if (!cookies || protocol !== 'https:' || !COOKIE_HOST.test(hostname)) return headers;
  const shared = Object.entries(cookies).filter(([name]) => DOMAIN_COOKIE.test(name));
  if (shared.length > 0) headers.Cookie = cookie_header(Object.fromEntries(shared));
  return headers;
}

// 带 alr=yes 时 Google 用 200 text/plain 正文给下一跳地址,不走 3xx
async function text_redirect(res: Response, url: string): Promise<string | null> {
  const is_text = res.headers.get('content-type')?.startsWith('text/plain') ?? false;
  if (!res.ok || !is_text || !GOOGLE_CONTENT_HOST.test(new URL(url).hostname)) return null;
  const body = (await res.text()).trim();
  const target = !/\s/.test(body) && URL.canParse(body) ? new URL(body) : null;
  if (target?.protocol !== 'https:' || !GOOGLE_CONTENT_HOST.test(target.hostname)) {
    throw new Error('Image download failed: redirect body is not a Google https URL');
  }
  return body;
}

// 返回下一跳地址;null 表示当前响应就是最终结果
async function next_hop(res: Response, url: string): Promise<string | null> {
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    return loc ? new URL(loc, url).toString() : null;
  }
  return text_redirect(res, url);
}

async function fetch_following(start: string, cookies: Record<string, string> | null): Promise<Response> {
  let url = start;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const res = await fetch_with_timeout(url, {
      method: 'GET',
      headers: request_headers(url, cookies),
      redirect: 'manual',
      timeout_ms: HOP_TIMEOUT_MS,
    });
    const next = await next_hop(res, url);
    if (!next) return res;
    url = next;
  }
  throw new Error('Image download failed: too many redirects');
}

export class Image {
  constructor(
    public url: string,
    public title = '[Image]',
    public alt = '',
    public proxy: string | null = null,
  ) {}

  toString(): string {
    const u = this.url.length <= 20 ? this.url : `${this.url.slice(0, 8)}...${this.url.slice(-12)}`;
    return `Image(title='${this.title}', alt='${this.alt}', url='${u}')`;
  }

  async save(
    p: string = 'temp',
    filename: string | null = null,
    cookies: Record<string, string> | null = null,
    verbose: boolean = false,
    skip_invalid_filename: boolean = false,
  ): Promise<string | null> {
    filename = filename ?? this.url.split('/').pop()?.split('?')[0] ?? 'image';
    const m = filename.match(/^(.*\.\w+)/);
    if (m) filename = m[1]!;
    else {
      if (verbose) logger.warning(`Invalid filename: ${filename}`);
      if (skip_invalid_filename) return null;
    }

    const res = await fetch_following(with_alr(this.url), cookies);
    if (!res.ok) {
      throw new Error(`Error downloading image: ${res.status} ${res.statusText}`);
    }

    const ct = res.headers.get('content-type');
    if (ct && !ct.includes('image')) {
      logger.warning(`Content type of ${filename} is not image, but ${ct}.`);
    }

    const dir = path.resolve(p);
    await mkdir(dir, { recursive: true });

    const dest = path.join(dir, filename);
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(dest, buf);

    if (verbose) logger.info(`Image saved as ${dest}`);
    return dest;
  }
}

export class WebImage extends Image {}

export class GeneratedImage extends Image {
  constructor(
    url: string,
    title: string,
    alt: string,
    proxy: string | null,
    public cookies: Record<string, string>,
  ) {
    super(url, title, alt, proxy);
    if (!cookies || Object.keys(cookies).length === 0) {
      throw new Error('GeneratedImage is designed to be initialized with same cookies as GeminiClient.');
    }
  }

  async save(
    p: string = 'temp',
    filename: string | null = null,
    cookies: Record<string, string> | null = null,
    verbose: boolean = false,
    skip_invalid_filename: boolean = false,
    full_size: boolean = true,
  ): Promise<string | null> {
    const u = full_size ? `${this.url}=s2048` : this.url;
    const f = filename ?? `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}_${u.slice(-10)}.png`;
    const img = new Image(u, this.title, this.alt, this.proxy);
    return await img.save(p, f, cookies ?? this.cookies, verbose, skip_invalid_filename);
  }
}
