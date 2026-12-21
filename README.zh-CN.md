# PoE2 语言数据（英文／简中／繁中）

[English](README.md) | **简体中文**

为 PoBR 及其他《流放之路 2》工具提供可追溯的英文、简体中文和繁体中文词条、名称与显示文本。本仓库采集交易词条、
配对客户端语言、维护人工补译，并把 PoBR 使用的语言文件发布为 GitHub Release `locale/<patch>-<n>`。仓库名沿用
最初的 `zh-cn-stats`。

每份输出都记录来源、版本身份和校验摘要；缺译和冲突单独记录，供维护者核对。

**语言范围**：只有英文（`en`）、简体中文（`zh-CN`）和繁体中文（`zh-TW`）。简中是重点，也需要单独处理：
它的官方文本属于腾讯国服，所以简中数据由腾讯交易目录、国服客户端官方文本（固定的 RePoE `china-text/*` 与历史 `inputs/*` Release）、固定的客户端语言表和审核过的人工补译组成，区服与
语言分开记录。英文和繁中来自国际服客户端与 GGG 交易目录。国际服客户端里的简中文本不能证明国服数值相同。

## 从哪里开始

| 你的目的 | 入口 |
| --- | --- |
| 发布或更新 PoBR 语言包 | [RELEASING.md](RELEASING.md) |
| 在自己的工具里使用交易词条翻译 | [交易词典读取示例](docs/trade-dictionary.md#consuming-from-other-repositories) |
| 采集交易目录、补一条译文、修正模板 | [交易词典维护](docs/trade-dictionary.md) |
| 配对原生名称、技能说明或 stat 描述 | [原生显示目录](docs/native-catalog.md)／[原生描述接入口](docs/native-localization.md) |
| 审核原生文本补译和区服差异 | [原生补译工作台](docs/translation-workbench.md) |
| 改代码或提交 PR | [AGENTS.md](AGENTS.md)（目录、命令、校验、约定）、[CONTRIBUTING.md](CONTRIBUTING.md) |

全部文档见[文档导航](docs/README.md)。

## 与 RePoE、PoBR 的关系

RePoE 解码客户端并发布 `facts/<patch>-<n>`、`art/<patch>-<n>` 和 `china-text/<patch>-<n>`。本仓库负责译文、模板与人工补译，发布 `locale/<patch>-<n>`。PoBR 在 `pipeline/data.lock.json` 固定数据 Release，运行时使用编译后的数据。分工、三仓本地联调与共同约定维护在 [PoBR 跨仓贡献指南](https://github.com/ackness/pobr/blob/master/docs/cross-repo-guide.zh-CN.md) 与 [PoBR 数据架构](https://github.com/ackness/pobr/blob/master/docs/data-architecture.md)；当前跨仓缺口见 [数据现状](https://github.com/ackness/pobr/blob/master/docs/data-status.md)。

## 提供哪些数据

| 数据 | 来源与产物 | 使用边界 |
| --- | --- | --- |
| 交易词条 | GGG／腾讯交易目录、分裂词缀译文复用、PoE2DB 补缺；`data/snapshots/<id>/generated/` 的 `dictionary.json`、`pairs.json` | 主键为完整交易 ID **加英文分支** |
| 编号模板 | 交易词典的保守转换及 `curation/curated.json`；`templates.json` | 自动转换只接受零／单数值槽，多参数由人工审核 |
| 原生描述与名称 | 固定的 RePoE 客户端事实、CSD 描述和显式语言表 | 保留 stat ID、表身份、条件和分支，按精确上下文查询 |
| PoBR 语言包 | 名称、显示文本（含宝石说明和召唤生物／灵体名）、在固定的历史简中词典上叠加国服客户端官方文本的词条行，以及简中和繁中显示文本表 | 以 `locale/<patch>-<n>` Release 发布，PoBR 固定其附件的 SHA-256（仅历史 `locale/0.5.5.5-2`、`-3` 另带独立辅助宝石说明） |
| 人工补译 | `curation/` 下的工作表及审核记录 | 草稿不进入已审核输出，来源变化后需要复核；官方文本始终优先于补译，出货的补译行带 `origin`（`agent` 或 `human`） |

交易 ID、游戏 stat ID 和显示文本各有用途，不能互相代替。交易覆盖率也不代表完整汉化或计算机制覆盖率。
历史兼容词典保留其社区来源，繁中保留独立来源；不能把整个仓库描述为纯官方文本或完整客户端语言库。

## 本地开发

先安装 [mise](https://mise.jdx.dev/)，在仓库根目录执行：

```sh
mise trust
mise install --locked
mise run setup
mise run check
```

`mise.lock` 固定 Node 版本；`setup` 按 `package-lock.json` 安装依赖并禁用依赖包的生命周期脚本，首次需要联网。
`check` 运行测试，并离线核对语言包基础输入和显示补译。所有命令都经 mise 执行：有任务的用
`mise run <任务>`，其余用 `mise exec -- <命令>`。

```sh
mise exec -- npm run refresh   # 联网重新采集交易目录与配置的 PoE2DB 页面，验证后激活新快照
mise exec -- npm run build     # 编辑 curation/ 后，用保存的原始响应离线重建
mise run report                # 查看覆盖报告
```

按需要修改的内容选择编辑位置：

| 要改的内容 | 编辑位置 |
| --- | --- |
| 已有交易 ID＋英文分支缺译 | [`curation/translations.json`](curation/translations.json) 的 `manual_chinese`、`manual_note`、`manual_source_url`（agent 补译须另填 `manual_origin`、`manual_author`、`manual_status`，审核或拒绝时再写 `manual_review`） |
| 明确覆盖既有交易译文 | [`curation/overrides.json`](curation/overrides.json)，附理由与来源 |
| 非交易模板、多参数模板、稀有名组成词 | [`curation/curated.json`](curation/curated.json) |
| 原生名称／描述补译 | [`curation/native-translations.json`](curation/native-translations.json)，按[工作台流程](docs/translation-workbench.md)审核 |
| 交易目录以外的词条模板、召唤生物／灵体名称、已发布 `stat_lines.json` 行的修正，以及已复核的 `base_names`、`gem_text`（含 `commands`）与 `display_labels`（含 `specific_skills`）批次 | [`curation/display-supplements.json`](curation/display-supplements.json)；每条都写 `origin`（`agent` 或 `human`），一直带到 PoBR。同补丁重建时，若 `gem_text.commands` 或 `display_labels` 固定的 `facts_sha256` 与当前 `facts` 包不一致会直接终止构建，须逐条复核并更新（[显示补译与来源标记](docs/translation-workbench.md#display-supplements-and-origin-markers)、[RELEASING.md](RELEASING.md)） |
| 补充采集页面 | [`curation/trade-sources.json`](curation/trade-sources.json) |

## 目录

```text
curation/                              人工维护的输入（交易补译、模板、修正、原生补译、显示补译、采集页面）
config/locale-base.json                语言包发布的固定依赖
data/                                  本地生成的交易词典快照和当前指针（由 refresh 生成，Git 忽略）
reports/                               已提交的可读待办快照，由 workbench 命令生成，不是输入
src/cli.mjs                            交易词典与原生文本命令入口
src/trade/                             交易词典：采集、配对、生成与验证
src/release/                           现行语言包发布与历史重放
src/pobr/                              PoBR 语言文件生产者与历史简中词典生成
src/*.mjs                             原生目录库和补译工作台
test/<领域>/                           按 src/ 领域分组的离线测试（test/native/ 对应原生目录库）
docs/                                  数据契约和维护指南
sources/                               语言来源台账
.cache/                                本地候选与临时文件，不提交
```

## 语言包发布

`mise run locale:publish -- --patch <patch>` 自动发现 facts 和国服文本 Release，用固定的 `pobr-pack` 生成目标投影，并暂存语言 ZIP 和回执。维护者可以从 `main` 发布核对通过的语言包；也可由 [`.github/workflows/publish-locale.yml`](.github/workflows/publish-locale.yml) 接收 RePoE 的 `repoe-facts-published` 派发（经 `mise run locale:dispatch-guard` 跳过已过时的 facts 或旧补丁），构建发布 `locale/<patch>-<m>`，并在配置 `POBR_DISPATCH_TOKEN` 时经 `mise run locale:dispatch` 向 `ackness/pobr` 派发 `pobr-locale-published`。历史输入和配方可用 `mise run release:historical-replay` 重放。见 [RELEASING.md](RELEASING.md)。

## 来源与权利

交易来源为 [GGG](https://www.pathofexile.com/api/trade2/data/stats)、[腾讯](https://poe.game.qq.com/api/trade2/data/stats)
和配置中的 [PoE2DB](https://poe2db.tw/) 页面。官方交易端点不提供客户端补丁号，所以交易快照的 `game_patch` 为
`null`。采集范围、访问限制和失败行为见[来源与访问边界](docs/trade-dictionary.md#sources-and-access-boundaries)。

游戏文本、原始响应及网页内容的权利归各自来源方。仓库公开不为这些内容授予新的许可；本项目与 GGG、腾讯和
PoE2DB 无隶属关系。
