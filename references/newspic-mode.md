# 贴图模式(newspic / 图片消息)完整流程

和 7 阶段"图文"(news)流程**并列**的第二种发布形态。对标微信公众号的"图片消息":5-10 张图的**卡片墙** + 一段约 300 字以内的**短描述**,适合:

- 单一主题的"拆卡"式讲解(示例:[Claude Code /rewind](https://mp.weixin.qq.com/s/erEF74HRGkrBPxTGsKDsSQ))
- 信息点串(一卡一个具体信息点:数字、步骤、命令、对比)
- 图片清单 / 作品合集
- 任何"文字偏少、靠图主导"的内容

### 贴图默认就是高密度手绘信息图

**不需要在 brief.md 里写 `image_style`**,贴图模式的默认兜底是 `infographic-warm`。默认要求是:

- **高密度中文信息图**,不是普通插画、不是大字海报
- **手绘水彩 + 墨线**,不是 flat vector、不是 3D
- 9:16 竖版,每张卡都要承载足够信息
- 配色、布局、设计组件和画面元素按主题自适应,不要固定成同一套版式
- 机器人、小男孩、终端条、2×2 网格、胶囊标签等都是可选元素,只在内容合适时使用

想换整体氛围就在 brief.md 写 `image_style: infographic-blue` / `infographic-dark` / `infographic-mint`(见 [`assets/image-styles/README.md`](../assets/image-styles/README.md))。即使用这些风格,也只是给一个视觉方向,不是强制固定布局。

**账号级别**:`wechat-publisher.yaml` 里每个账号可以配 `newspic_image_style`,与文章模式的 `image_style` 分开(因为文章线条手绘和贴图水彩信息图是两种完全不同的视觉语言)。当前默认:
- main 账号 → `newspic_image_style: infographic-warm`(参考图同款)
- tech 账号 → `newspic_image_style: infographic-blue`(冷蓝变体)

### 何时用贴图,何时用图文

| 判据 | 图文(news) | 贴图(newspic) |
|---|---|---|
| 正文字数 | 2500-5000 字 | 约 300 字以内的短描述 |
| 图数 | 6-10 张内联 | 5-10 张卡片墙 |
| 主载体 | 文字 | 图片 |
| 结构 | 按信息分节 | 拆卡,一卡一要点 |
| 适合 | 深度观察 / 教程长文 | 信息点串 / 技巧卡 / 清单 |
| AI 味检查 | 完整打分 + advisory + humanize_log 覆盖检查 | 短文本按 newspic 权重打分;标题 + 要点 + 短文本跑 advisory(只打印) |

### 4 步流程

```
brief.md → newspic_build.py 拆卡 → `scripts/generate_image.py` 批量生图 → publish.py --type newspic
```

#### 1. 写 brief.md

下面是**格式示例**(带完整注释的版本见仓库根的 `brief.md.example`):尖括号里是占位说明,内容必须来自真实素材,不要照抄说明文字的措辞。说明只写在 front matter 的 `#` 注释里,`# 要点` 和 `# 短文本` 两节的内容会被画进卡片或原样发布。

```markdown
---
topic: "<贴图的核心主题>"
image_style: infographic-warm  # 可选,不写用账号 newspic_image_style,再兜底 infographic-warm
card_count: 4                  # 可选,不写按要点数
title: "<写具体对象或事实的标题>"
account: main
experiences:                   # 可选,用户亲口提供的经历,一条一行;没有写 无
  - 无
---

# 要点

1. <一个功能或事实 + 一个数字、命令或版本号>
2. <一个操作步骤:在哪里做什么,做完看到什么>
3. <一个具体的限制或坑:什么条件下会出什么问题>
4. <一个可核对的对比:A 与 B 在某个指标上的差别,带来源>

# 短文本

```

**frontmatter 字段**:
- `topic`(必填):整个贴图的核心主题,用于给 Claude 提供语境
- `image_style`(可选):配图风格。不填就走 **账号 `newspic_image_style` → 全局 `infographic-warm`** 兜底。贴图模式默认就是高密度手绘水彩信息图,正常情况下这行留空。
- `card_count`(可选):卡片数量,不填按要点数,必须 ≤ 要点数,≤ 20
- `title`(可选):贴图标题,不填也行
- `account`(可选):发到哪个账号
- `experiences`(可选):用户亲口提供的经历。短文本和标题里的第一人称经历、反应要能对上这里,否则发布门会拦;要点里的只提示不拦,生图前自己核对

**正文**至少要有 `# 要点` 小节,每行一条要点;`# 短文本` 可选,整节原样作为短描述发布,只放要发布的文字(不填就留空,让 Claude 根据要点写)。

**要点和短文本的写法**:一卡一个具体信息点(数字 / 步骤 / 命令 / 对比),不写格言,不为了压到 20 字以内把事实压缩成口号。卡面文字会被画进图片,生成后改不了,所以要点和短文本都要先过 `references/anti-ai-checklist.md` 的 A 层(否定对照、价值宣告、格言收束、三连排比等在卡面上同样是问题)。`newspic_build.py` 会对每条要点跑 lint,命中写进 `card_plan.json` 每张卡的 `warnings`,生图前先处理。lint 只稳定覆盖否定对照和价值宣告;格言收束和功能性标签(写在最后、记住这 N 件事这类)它不报,生图前逐条人工核对。

**拆卡前过一遍整组**(编辑检查,不是平台规则):

- 要画进图的事实、数值和出处在要点里写全。`infographic-*` 的 prompt 会把一条要点拆成几个子点,要点越薄,子点越靠模型发挥。
- 每张卡带一条别的卡没有的信息;去掉某张卡,整组内容不受影响就删掉它。
- 第 1 张是封面:缩成信息流小图仍能读出重点。标题点一个这张卡上看得见的细节。
- 看同账号最近几份贴图 brief 的标题和短文本首尾,不复用同一句式。`fingerprint.py` 只扫 `article.md`,贴图这一步靠人工。
- 参考别人的贴图只学选题角度和结构,不搬图片、原文和别人的经历。

#### 2. 拆卡 + 生成计划

```bash
python3 scripts/newspic_build.py brief.md
# → 同目录写出 card_plan.json,列出每张卡的主副文字 + 完整 Gemini prompt + 目标文件名
```

生图前先看 `card_plan.json` 每张卡的 `warnings`(`newspic_build.py` 控制台也会提示),有命中先改要点、重跑拆卡,再生图。

Claude 读 `card_plan.json`,按每张卡的 `prompt` 字段调项目内置 `scripts/generate_image.py` 生图,保存到 `brief.md` 同目录的 `images/01.png`、`02.png` ...

**生图后逐张回读**(生图前的 lint 看不到成图):

- 打开每张图,对照 `card_plan.json` 里这张卡的 `point_full` 核对中文、数字、命令和产品名。模型从要点拆出的小标签可以保留;要点和 `topic` 推不出来的事实、数据算错。
- 画面不违反常识和物理关系;示意图不能让人当成实拍或现场记录。
- 第 1 张缩到手机信息流大小,还能看出讲什么。
- 哪张错了只重生哪张;同一段字反复画错,这张改用排版卡([typeset-card.md](typeset-card.md))。

#### 3. 写 / 检验短文本

如果 `brief.md` 的 `# 短文本` 还是空的,Claude 根据要点写好填回去。短文本补卡面上没有的内容(背景、成立条件、怎么用、出处),不复述图里看得见的字。长度以讲清为准,通常不超过 300 字,不为凑下限加话。结尾停在信息讲完处,不泛泛征集评论。

写完做一次检查:去掉标题里的问句和文末的提问,剩下的文字里还有没有卡面看不到的信息?没有就回材料补,或者写短。标题、首卡和短文本说的是同一件事。

**短文本要过 AI 味检查**:短文本按 newspic 权重打分(不计 burstiness / structural,具体权重以 `scripts/ai_score.py` 的 `WEIGHTS_NEWSPIC` 为准);标题、要点和短文本都跑 advisory lint:

```bash
# publish.py 会自动在发送前跑一次,这里是手动预检
# brief 里的 title 自动读出,列出风格提示并检查同形字；要点逐条提示，不因句式拒发
python3 scripts/ai_score.py brief.md --newspic-brief --advisory
```

风格分数只供编辑参考，命中不要求清零。短文本的亲历/反应和引语须能核对 brief 的 experiences 或来源；发布会读取这份 brief，并复用长文的出处硬门。没有来源就删除相关表述，不用虚构体验增加人味。

#### 4. 发布

发布前人工核对(经验性检查,不是平台官方规则,以后台当前提示为准):

- 图片和文字有使用权限,没有别人的原图、原文或经历。
- 卡片是生图模型出的:按后台当前选项声明 AI 生成内容,不说成实拍或亲历。
- 不写医疗功效、收益承诺这类需要资质或证据的说法,不靠擦边和引战换阅读。
- 同题、同版式的内容不在短时间里成批发。
- 本 skill 建的草稿默认不开留言(`need_open_comment=0`),要读者留言就在发表前到后台打开。

```bash
python3 scripts/publish.py --account main --type newspic --brief brief.md
# 或显式覆盖风格
python3 scripts/publish.py --account main --type newspic --brief brief.md --image-style knowledge-card
```

`publish.py` 做的事:
1. 从 brief.md 读 frontmatter + 短文本
2. 跑发布预检：短文本风格分数和普通 advisory 只提示；同形字及短文本未核对的亲历/引语阻断，出处缺口不能靠风格保留豁免
3. 扫 `brief.md 同目录/images/*.{png,jpg,jpeg,webp}`,按文件名排序作为展示顺序
4. 逐张上传为微信永久素材(每张占一个永久素材名额,5000 上限)
5. 调 `draft/add` 建 newspic 草稿

⚠️ **永久素材成本提醒**:贴图每张都走 `add_material`,5-10 张贴图每次发布占 5-10 个永久素材名额。文章模式的正文图走 `uploadimg` 不占名额,但**封面图**和**贴图图片**都要占。

### 发布后复盘

用户回报阅读和互动数据时,下一条只改一个主要变量(选题、标题、首卡之一)。单条数据不下结论,同一方向看过几条再决定换不换。

### newspic 的限制

- 微信最多 20 张图,建议 5-10 张,低于 2 张会警告
- 不支持多平台同步(`--sync` / `--sync-from-config`)
- 不支持行内标色、HTML 主题 —— 短文本只是一段纯文本
- 选了 `marker-*` 大字卡风格时:卡面字数超过 20 字会影响阅读,但卡面优先放事实,不要为了压字数把信息改写成格言
