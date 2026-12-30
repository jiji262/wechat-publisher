# 排版卡 / typeset-card —— 代码渲染的排版海报卡

一套**手写 HTML/CSS → Playwright 无头截图**产出的图片风格,和本 skill 默认的 `generate_image.py`
生图(手绘水彩信息图 / infographic 系列)是**两条完全不同的路**。

**一句话**:排版卡不是"生成"的,是"排"出来的。核心优势是 AI 生图做不到的——**文字精确、可控、不糊**,
还能上品牌色、真实数字、@handle、logo 文字。

## 什么时候用排版卡(而不是 generate_image 手绘生图)

| 用排版卡 | 用 generate_image(手绘信息图) |
|---|---|
| 严肃 / 沉重题材(讣告、网暴、争议),手绘调性不对 | 轻松 / 生活 / 故事向、常规文章配图 |
| 信息要**精确**:新闻 changelog、数据、对比、带出处的原话、@handle、版本号 | 氛围 / 场景 / 有角色的信息图 |
| 要品牌色 / 官方视觉(OpenAI 黑、Claude 陶土橙) | 统一账号手绘水彩指纹 |
| 单信息点卡:一个事实或数字放大(封面或 newspic 首卡) | 文章内高密度多卡信息图 |

**判据**:图里有**必须一字不差**的文字(新闻、数据、引用、对比)就走排版卡;`generate_image` 的 gemini
会把中文和数字糊掉。

## 在 wechat-publisher 里怎么用

- **封面图**:排版卡做封面(尺寸 `1200×510` ≈ 2.35:1,或直接 4:5 竖版再裁),视觉冲击强、标题精确。
- **贴图(newspic)卡**:代替 / 混入手绘信息图,尤其"单信息点 / 新闻 / 对比"类首卡(`1080×1350` 或 `1080×1920`)。
- **文内插图**:需要精确数据 / 对比 / 引用的那一两张。
- 文内卡和普通配图一样:PNG 存到正文图片引用指向的 `images/` 路径,`publish.py` 发布时自动上传;单独要 CDN 链接用 `scripts/image_handler.py upload <png>`;
  封面走 `publish.py --cover <png>`。

## 语法(每张卡的固定骨架)

- **画布**:写死 `html,body` 尺寸 + `overflow:hidden`。常用 `1080×1350`(4:5)/ `1080×1920`(9:16 贴图)/ `1200×510`(封面)。
- **结构**(上→下):kicker(等宽小标签)→ hero(大号标题,放事实或数字,只给一个词上强调色)→ body(要点行 / 卡片)→ footer / 来源(等宽暗色;**新闻类必须署来源 + @handle**)。
- **一个底色 + 一个强调色**,克制装饰,大留白。
- **字体**(macOS 自带):sans `"PingFang SC"` · serif `"Songti SC"`(庄重)· mono `"SF Mono","Menlo"`(kicker/footer)。

## 四套配色变体(按情绪选)

| 变体 | 底色 / 字体 / 强调 | 适合 |
|---|---|---|
| `ink` 挽联 | 墨黑渐变 · Songti · 暖白字 · 暗红强调 | 沉重 / 人文 / 讣告 / 反网暴 |
| `signal` 广播 | 深蓝渐变 · PingFang · 白字 · X 蓝 + 广播环 | 公告 / 号召 / 涨粉 |
| `terminal` 终端 | 近黑 + 淡网格 · PingFang+SF Mono · 一个强调色 · 带色标记的 changelog 行 | 产品新闻 / release note / 开发工具 |
| `versus` 对比 | 深底 · 两张品牌色卡叠 + 中间连接 pill | A vs B / 同日对比 / 双方并列 |

## 渲染(核心机制)

```bash
# 从技能目录运行，输出 2160×2700 的 2× PNG
python3 scripts/article_browser.py shot /abs/card.html out.png --width 1080 --height 1350

# 多张卡共用一个浏览器，每张卡独享上下文。任一失败即停止，整批成功再上传。
python3 scripts/article_browser.py batch <<'JSONL'
{"source":"01.html","output":"01.png","width":1200,"height":760}
{"source":"cover.html","output":"cover.png","width":900,"height":383,"scale":2}
JSONL
```

已有 `mp-articles/main/_gen_tools/chartkit.py` 的文章继续用 `chartkit.shot(build, name, html, w, h)`，在整批的 `finally` 里调用 `chartkit.cleanup()`。新脚本不要照搬旧稿中的浏览器路径或强杀命令。渲染失败时不得上传上一次留下的 PNG。

## 浏览器实验

在与实验相同的沙箱和环境里执行预检，保留原有进程隔离。默认用 Playwright 自己匹配的 Headless Shell，预检会实际启动并检查页面。若缺包或浏览器版本不匹配，停止本批，先修复实验环境。不要切换到个人浏览器、遍历缓存猜版本或关闭沙箱。

```bash
python3 scripts/article_browser.py check && python3 scripts/article_browser.py run /abs/case.py
```

每轮实验脚本定义 `run(context)`，只在传入的上下文里操作。入口会在成功或异常时关闭上下文和浏览器。脚本失败请抛出异常，让调度方停止后续轮次。

```python
def run(context):
    page = context.new_page()
    page.set_viewport_size({"width": 390, "height": 844})
    page.set_content("<button>确认</button>")
    page.get_by_role("button", name="确认").click()
```

独立子会话必须收到入口的绝对路径与失败处理要求。只在确实要验正式版 Chrome 时给 `check` 和 `run` 都显式加 `--system-chrome`，使用新上下文。若研究对象是模型自主选择工具的行为，固定浏览器会改变实验条件，单独分组记录，不与历史结果合并。

## 坑(都是踩过的)

- **必看渲染图再发**:内容超出画布会**静默裁掉 footer / 来源行**。修法:调小 padding / 字号,或把
  `margin-top:auto` 换成固定 margin(auto 会把元素顶到底,内容一高就溢出)。
- `html,body{width:Wpx;height:Hpx;overflow:hidden}` 必须和 `--width`、`--height` **完全一致**。
- 中文换行:避免 `" / "`(带空格),会在斜杠处尴尬断行。
- **发前逐字核对文字**——排版卡的全部意义就在于文字精确、能被信任;新闻类还要先核实事实源。

## 卡面文字规则(渲染前检查,渲染后改不了)

- hero 放一条有材料支持的具体信息；真实对比与实际数量可以保留，不因句式而改坏信息。
- kicker 写分类、日期、来源这类标签,不用功能性标签(开篇 / 写在最后之类),不用数量模板。
- 文字和正文一样受改稿清单(`references/anti-ai-checklist.md` A 层)约束。渲染前分两步查:
  1. 把卡上全部文字(kicker / hero / body / footer)逐行写成 `## <这行文字>` 存进一个临时 `.md`(按小标题列出位置风格提示),跑 `python3 scripts/ai_score.py <tmp.md> --advisory --digest ""`,命中后按语境判断，不要求清零。它只稳定覆盖否定对照和价值宣告(真正 / 最这类);写成单行的格言、金句它不报。
  2. lint 抓不到的逐行人工核对:功能性 kicker(包括用 `//`、`/` 分隔的写法)、数量模板、前后两半对称的对仗 hero、格言式或判断句式的 hero(靠才是、即是这类判断词撑起来的)。lint 不能代替可读性和事实核对。
- 来源行写真实出处,没有出处的数据不上卡。

## 模板

`assets/typeset-card/template.html` 是带注释的通用起手式(terminal 变体)。复制它,改配色/结构/文字,
渲染即可。四套变体差异主要在 `body` 背景、字体栈、强调色这几个变量。
