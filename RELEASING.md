# 发布 PoBR 语言包

## 新补丁

RePoE 发布 `facts/<patch>-<n>` 后，从有最新 `main` 历史和 tag 的检出运行预演。传补丁号时会选择该补丁最新的正式 facts Release。也可用 `--facts` 指定一个正式 tag。

```sh
mise run locale:publish -- --patch 1.0.0.4.3
mise run locale:publish -- --facts facts/1.0.0.4.3-2
```

命令核对 Release 附件与 `SHA256SUMS`，以同补丁优先、补丁从新到旧的顺序读取 `china-text/*` 和可用的历史 `inputs/*`。同补丁内先读 `china-text/*`，同类按序号从大到小。国服文本按稳定 ID 和逐字节相同的英文采用。国服资料缺席时由现有基础字典、补译和回退规则处理，查询失败会终止构建。PoBR 的 `pobr-pack` 从 [基础配置](config/locale-base.json) 固定的提交构建，只生成英文目标投影。基础词典成员、catalog 和兼容种子也在该配置集中维护。

每次预演会在 `.cache/release/locale-publish/` 下建新目录，保存语言 ZIP、`receipt.json`、`SHA256SUMS`、`publish-plan.json` 和 `run-metrics.json`。审核计划里的目标、输入 tag、摘要和补译取舍，确认同一提交的 `verify` 已通过，再由维护者发布。

```sh
mise run locale:publish -- --facts facts/1.0.0.4.3-2 --yes
```

正式发布需要已认证的 `gh`、可在远端 `main` 核实的干净提交、Rustup/Cargo，以及已合并到 PoBR `master` 并写入 `target_compiler.revision` 的 `pobr-pack` 提交。这个 pin 只在升级编译器时调整。GitHub Actions 的 **Publish PoBR locale** 可填 patch 或 facts tag，启用 `publish` 才会发布。受权的上游也可发送 `repoe-facts-published`，`client_payload.facts` 填正式 facts tag。工作流在 `main` 上运行，先通过 `mise run locale:dispatch-guard` 从 RePoE 核对已发布状态与最新序号，跳过已被更新序号或更新补丁取代的旧事件，再构建并发布 `locale/<patch>-<m>`。仅在正式发布成功后，工作流才会运行 `mise run locale:dispatch` 二次核对 Release 与 `SHA256SUMS`，并使用可选仓库密钥 `POBR_DISPATCH_TOKEN`（最小权限：`ackness/pobr` 的 `contents: write`）向 `ackness/pobr` 发送 `pobr-locale-published`；未配置该密钥或处于 dry-run 时跳过派发且不使已发布的语言包失败。

新版 facts 还提供职业、升华、天赋和物品基底的英文与国际服繁中名称。构建时按 ID 配对，四张表必须成套出现。
同时提取 `ActiveSkills.DisplayedName`，供没有独立宝石基底译名的技能使用。
译名只写入 `zh-TW/display_texts.json` 对应的作用域，供简中缺译时回退。旧 facts 没有这些表时仍可重建。

国服新宝石和装备基底的补译放在 `curation/display-supplements.json` 的 `base_names`。
记录国服文本出处、核对时的 facts 摘要及复核意见。只有已复核、版本不晚于目标、ID 和英文名与目标一致的条目
才写入简中 `BaseItemTypes.Name`，并保留补译来源。可用的国服客户端配对结果优先。
在预演的 `receipt.json` 中可查看 `supplemented_base_names`。旧版 `base_items.json` 保持原样，供旧分享识别。

宝石显示补译放在同一文件的 `gem_text`。按稳定 ID 和逐字节相同的英文原文核对，
已复核的补译只写入独立的 `PoBR.*` 显示表。客户端已有译文优先，导入匹配不读取这些补译。
缺少说明的召唤物指令可在 `commands` 里用宝石变体 ID 关联被命令技能的 ID 和简中补译。
英文与繁中取自该技能的 `ActiveSkills.ShortDescription`。关联仅适用原补丁及原 facts 摘要，
同补丁下 `facts_sha256` 与当前 facts 不一致时会直接终止构建，更新前须逐条复核。没有可信原文的说明留空。采纳记录见 `supplemented_gem_text`。

职业、升华与独立短语可在 `display_labels` 记录核对来源。该批次只对指定 facts 摘要和补丁生效，
同补丁下 `facts_sha256` 与当前 facts 不一致时会直接终止构建，避免静默跳过整批补译。
职业与升华的简中译名还须匹配本版 ID 和完整英文。独立短语仅补充词典未收录的键，并保留
现有的冲突标记。请在 `supplemented_display_labels` 核对采纳清单。数值词条仍用 `entries`
的 `stat-line` 记录，必须匹配英文模板和关联的属性 ID 集合。

`display_labels.specific_skills` 记录指定技能等级珠宝的查表编号和宝石基底 ID。
构建时检查当前补丁、facts 摘要、等级模板和 `specific_skill` 查表方式，要求宝石英文名和查表结果一致。
两个语言版本分别使用自己的基底译名。只有基础词缀 `UniqueJewelSpecificSkillLevelBonus1/2`
允许的等级及范围才生成完整显示文本，已有文本和冲突标记优先。此表不改变导入名称或装备数值。
补丁更新时还要核对原始等级区间和命令关联，再更新这批补译的来源。

## 本地预演

正式 facts 尚未发布时，可用本地 facts ZIP 和已有的 `pobr-pack` checkout 预演。默认仍从 RePoE 查询国服包。

```sh
mise run locale:publish -- --facts /path/to/facts.zip --pobr-repo /path/to/pobr
```

离线时显式提供国服 ZIP 和兼容种子。已有且摘要匹配的种子缓存也可使用。没有国服 ZIP 时可传 `--china-text none`。

```sh
mise run locale:publish -- --offline --facts /path/to/facts.zip \
  --china-text inputs/0.5.5.5-1=/path/to/china.zip \
  --pobr-repo /path/to/pobr --compat-seed /path/to/seed.zip
```

`--pobr-repo` 使用该检出的 `target/release/pobr-pack` 和规则。也可直接给 `--target-dir`，构建仍会核对投影的目标、输入和 overlay 摘要。所有本地覆盖仅供预演。`--out .cache/FRESH` 可指定一个尚不存在的输出目录。

## 换掉已发布的文件

国服包补齐后，对同一个正式 facts tag 重跑预演和发布。ZIP 内容变化会分配同补丁的下一个 `locale/<patch>-<n>`，同一个翻译提交可对应多个序号。ZIP 内容已发布时会返回原 tag。已有 tag 或草稿遇到中断时，重跑会比较 tag 的附件摘要和草稿状态。若输入已经变化，先恢复原输入组合再续跑。所有正式 `locale/*`、`handoff/*` tag 和 Release 都保留原样。采用新包时由 PoBR 更新数据锁。

## 历史重放

历史源目录、配方、快照和原生产者由 `locale/0.5.5.8-1` 固定。`mise run release:historical-replay` 或 **Replay historical locale Releases** 在独立检出重建档案中的发布包，核对正式 Release 和再生配方。旧格式见[语言包配置参考](docs/release-config.md)。日常 `mise run check` 运行离线测试并核对常青输入和补译。
