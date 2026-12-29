# psa-lit-extractor

DeepSeek Harness（DSH）插件：从压敏胶（PSA）文献 PDF 中抽取**样品配方/工艺**与**性能数值观测**，每个数值附原文证据句与页码，输出独立的批次表（CSV / Excel / JSON / SQLite），并可按已有金标准库回测命中率。不修改 Zotero、现有数据库或金标准文件。

- 支持英文期刊正文与支撑信息（SI）文本型 PDF；扫描件/图片型 PDF 标记为 `skipped`（v1 不做 OCR）。
- 直接读取**本地已下载的 PDF**：单个文件、多个文件，或整个文件夹（递归扫描）。
- 也可从本机 **Zotero 库**（`zotero.sqlite` + `storage/` 附件）发现文献。
- 单元格级溯源：`page`、`evidence`（原文证据句）、`unit_original`、`conversion_formula`、`evidence_verified` 等。
- 指标归一化：新抽取聚焦 **9 项核心性能指标**（见下节），统一换算为规范单位并记录换算公式；旧批次/金标准的历史指标词表保留用于兼容与回测。
- 测试条件结构化并统一为**每观测一行的宽表**（v0.7.0）：初粘、剥离、静态剪切四类测试的温度、湿度、速度、停留时间、宽度/面积、剥离角度、静态载荷等写入 `test_conditions.csv`（含原文证据与核验）；探针初粘的材质、形状、直径/面积、接触力/压力、接触时间、分离速度、温度仍单独输出 `probe_conditions.csv` 作为探针专用视图（v0.5.0）。
- 配方抽取新增**结构化组分**（名称、用量值/原文表达式、单位、基准、备注），输出 `components.csv` 与 Excel「配方组分」工作表；样品与性能观测采用简单短号并显式记录标签对齐方式（v0.6.0）。自 v0.12.0 起配方组分为**一行一个配方**的宽表，不再区分或输出 `role`。
- 产出标注**抽取所用插件版本号**（v0.6.1）：批次结果记录本次运行的版本，每篇文献记录其最初抽取时的版本（命中缓存时保留原版本）；旧批次重新导出时不伪造版本。
- **跨批次机器学习数据集构建器**（v0.7.0）：聚合多批次结果，按文献去重（同文献保留最新成功抽取，旧观测不泄漏到数据集），生成稳定内容哈希 ID（doc/sample/obs/component/group）并按共享配方连通组做 train/val/test 防泄漏切分，输出可直接建模的 `dataset.csv`、`train/val/test.csv`、`samples.csv`、`components.csv`、`documents.csv`、`splits.csv`、`schema.json`、`manifest.json` 与报告。
- **结构化工艺步骤与配方上下文**（v0.7.1）：把原先只在样品自由文本中的工艺与配方状态进一步抽成长表——`process_steps`（每步的类型、操作、温度/时间/升温速率/压力/湿度/UV/涂布速度与厚度、气氛，带证据与核验）与 `formulation_context`（固含量、黏度、pH、外观、密度、混配比、中和度、分子量、酸值、羟值、Tg 等，保留原文值与规范数值）。单独输出 `process_steps.csv`、`formulation_context.csv` 及 Excel/SQLite 表；ML 数据集同步带上两张样品级长表（稳定 `step_uid`/`context_uid`、`group_id`、`split`，通过 `sample_uid` 关联，schema 1.1）。
- **抓取范围前端**（v0.8.0 性能指标，v0.8.1 增加快捷入口，v0.8.2 增加配方条件）：在 DSH 侧栏底部（设置/账号区旁）新增「压敏胶指标」入口，点击弹出紧凑面板；也可从「设置 → 插件 → psa-lit-extractor」详情页的「压敏胶抓取指标」卡片进入。两处共用同一份配置：性能指标按初粘力 / 粘接力 / 内聚力三组勾选（至少保留 1 项），配方条件可独立勾选**配方组分 / 工艺步骤 / 配方性质**（可全部关闭，只抽性能）。保存后实时写入插件配置，下一次 `psa_extract` 立即生效（无需重载），`psa_schema` 与 `psa_status` 也会显示当前启用的性能指标与配方条件。
- **证据与一致性审计**（v0.9.0）：新抽取、`psa_export` 与新增的 `psa_audit` 工具会生成 `evidence_ledger.csv`（逐条主张：观测、探针条件、统一测试条件、工艺步骤、配方上下文）、`audit_report.json`、`audit_report.md`，并在 `result.json.audit` 与抽取报告中给出 `pass` / `pass_with_warnings` / `review_required`。有页文本时重新定位引文、检查数值是否出现在引文数值中，并核对引用/编号/计数完整性、平头圆柱探针面积与压力、静态剪切搭接面积。它是**确定性的词法/结构审计，不是语义真值或实验有效性判断**；只生成审计产物，不改写抽取值、金标准、历史批次或 ML 数据集。
- **滚球初粘**（v0.10.0）：在初粘力组新增两条独立观测口径：`rolling_ball_tack`（钢球在近似水平胶面上滚动的距离，统一 `mm`，距离越长初粘越小、原值方向不翻转）与 `rolling_ball_number`（滚球法能粘住的最大球号，无单位有序等级）。另抓球径/球质量、斜面倾角、助跑距离等条件协变量到统一测试条件宽表；两者可独立开关；详见下文「当前抽取范围」与「滚球初粘」。
- **配方组分归一化**（v0.11.0）：在结构化组分上增加**派生的组内占比** `normalized_fraction` 及 `normalization_type/group/status/note`。只在同一样品、同一计量单位族且同一 `basis` 的数值组分之间计算（质量 g/mg/kg/µg、体积 ml/l/µl、物质的量 mol/mmol/µmol 各自族内先换算；wt%、vol%、mol%、% 及 phr/phm/parts/ratio 各自独立成族，不跨族合并）；归一组内合计为 1，组内占比之和为 1。原始 `amount_value/amount_text/unit/basis` 不改写，不推测缺量、不对缺量/负值/零合计/单组分归一，也不把 `eq` 等非组成单位当成配方份额。详见下文「配方组分归一化（v0.11.0）」。
- **每次抽取独立时间目录**（v0.11.1）：每次 `psa_extract` 都在输出根目录下新建一个以本地开始时间命名的目录 `YYYYMMDD-HHMMSS/`（同一秒内重复启动依次追加 `-2`、`-3`……），本次的全部文件只写入该目录；再次运行即使使用相同 `batchId` 也不会覆盖旧结果。`batchId` 仅作逻辑批次标签，`psa_status` / `psa_export` / `psa_audit` / `psa_backtest` / `psa_dataset` 仍可按键、目录名或 `latest` 访问，旧版 `<batchId>/` 目录保持只读兼容、不迁移不改写。
- **配方组分一行一个配方**（v0.12.0）：`components.csv`、Excel「配方组分」和 SQLite `components` 改为每个配方样品一行，不再把同一配方的组分拆成多行，也不再抽取或输出 `role`。固定列为 `batch_id, sample_id, sample_label, component_count`，随后每种原料一列（`ingredient:<原料名>`），最后一列 `components_json` 保留该行全部组分的结构化明细（含原始用量与 v0.11.0 派生归一化字段）。同一原料多次加入时仍只占一列，各条用量在单元格内以 `; ` 拼接并可用 `note` 区分；原料列顺序按批次内首次出现顺序。旧批次不改写；`psa_export` 时即时把旧的每组分一行数据汇总为宽表，旧 `role` 值被忽略。
- **本地可复核证据库与自动复核开关**（v0.13.0）：新抽取完成后默认自动把本批次写入 `<outputDir>/psa_evidence.sqlite`，保留原 PDF 页面文本全文索引并逐条重定位观测的原文锚点（`exact`/`partial`/`prefix`/`not_found`/`page_only`），汇总需人工回看的项目；新增 `psa_evidence` 工具用于索引、查询原文窗口、FTS5 全文检索、复核统计和按需渲染证据页/图区域。侧栏「压敏胶指标」和插件详情页「压敏胶抓取设置」卡片新增「抽取后自动复核」开关（`reviewEnabled`，默认开启）；保存后仅对之后的新抽取生效，关闭只跳过自动入库与复核，抽取主值、导出、历史批次与手动 `psa_evidence` 均不受影响。证据库独立于批次与 `psa_audit` 审计，不改写原 PDF、观测值、金标准或 ML 数据集。
- 模型调用：内置 DeepSeek API（OpenAI 兼容），带重试；输出被截断或 JSON 非法时自动把文本块对半拆分重试；无 API Key 时可改用当前对话模型（`llmBackend=auto`）。

## 当前抽取范围（v0.5.0 起，v0.6.0/v0.7.0/v0.7.1/v0.8.0/v0.10.0/v0.11.0/v0.12.0 延续）

新抽取只记录压敏胶三类核心性能；其余性能不作为观测输出。样品配方/工艺/配方性质按 `enabledFormulationAspects` 的范围抽取（v0.8.2 起可单独关闭，缺省全开）。

| 类别 | 属性名 | 含义 | 统一标准单位 | 说明 |
| --- | --- | --- | --- | --- |
| 初粘力 | `probe_tack` | 探针初粘峰值应力 | `Pa` | 原文 kPa ×1000 → Pa |
| 初粘力 | `probe_tack_N` | 探针初粘峰值力 | `N` | 原文以力报告时用；mN、gf 等换算为 N |
| 初粘力 | `loop_tack` | 环形初粘力 | `N/25mm` | N/25mm、N/mm、N/cm、N/m、gf/25mm 等统一换算；原文只给力（N、gf 等）时优先用正文/Methods/表注给出的环形试样宽度 w，按 F×25/w 换算并记录原文宽度依据；确实未给宽度时才按 25 mm 标准环形试样取 1 N = 1 N/25mm 并在 notes 注明 |
| 初粘力 | `rolling_ball_tack` | 滚球初粘距离（滚球法几何读数） | `mm` | 钢球在近似水平胶面上自由滚动的距离；cm ×10、m ×1000、in ×25.4、µm ÷1000 → mm；只收非负距离，**距离越长初粘越小，保留原方向不取倒数/不反向** |
| 初粘力 | `rolling_ball_number` | 滚球初粘最大球号（最大可粘球号） | `dimensionless` | 滚球法能粘住的最大标准球号（有序等级，非连续物理量）；如 `No. 8`、`8号`、`#8` → 数值 `8`；球径 mm 不当作球号；需保留原文球号体系，不跨标准外推 |
| 粘接力 | `peel_180` | 180° 剥离强度 | `N/mm` | 原文 N/25mm ×0.04；N/m ÷1000；gf/25mm ×0.000392266 |
| 粘接力 | `peel_90` | 90° 剥离强度 | `N/mm` | 同上；仅原文明确 180°/90° 时记录，角度不明、T 型剥离不输出 |
| 内聚力 | `holding_time` | 持黏/静态剪切失效时间（或“未失效”界限值） | `min` | h ×60、s ÷60、d ×1440；温度、载荷、">" 等界限符写入 condition |
| 内聚力 | `holding_displacement` | 规定时间内的持黏/静态剪切位移 | `mm` | µm ÷1000、cm ×10、m ×1000、in ×25.4；规定时间与载荷写入 condition |

- 环形初粘若原文只给应力单位（kPa、Pa、N/m²）且没有接触面积，程序不会猜测换算，`value_standard` 留空并在 notes 说明。
- 环形初粘以未归一化的力报告时，每条观测可附 `specimen_width_mm`、`width_evidence_quote`、`width_page`。程序只在宽度证据句逐字回查原文成功、且句中确实写出该宽度时按 w 换算（N/25mm = 原文力换算为 N × 25 ÷ w）；宽度句与数据可跨页。证据缺失、找不到或与数值不符时忽略宽度，退回 25 mm 标准假设并在 notes 记录原因。已按宽度归一的单位（N/25mm、N/mm、N/m、gf/25mm 等）只做单位换算，不再乘以试样宽度。图估 loop_tack（纵轴为 N 等力单位）适用同一规则。
- 同一数值只保留一条；不同测试条件/基材/角度的数值分别保留。模型若输出旧指标名，`shear_h`、`static_shear_h`、`shear_70C_h` 等失效时间会归并为 `holding_time`，`peel_90_steady_state` 归并为 `peel_90`；其余超出范围的属性直接丢弃。
- **滚球初粘（v0.10.0）**：`rolling_ball_tack` 与 `rolling_ball_number` 是两种不同的滚球读数，分别受 `enabledMetrics` 控制，也可以只启用其中一个。常见别名（如 `rolling_ball_distance`、`rolling_ball_tack_distance` → `rolling_ball_tack`；`rolling_ball_grade`、`max_ball_number`、旧 `tack_ball` → `rolling_ball_number`）在归一阶段归并并保留 `property_raw`/notes。只抓原文明确采用滚球法（rolling ball / ball tack）且是胶面初粘读数的数据：**不把医疗器械/药物滚球试验、胶带持粘或钢球压痕/剥离力当作滚球初粘**。原文只给球号（如「8 号」）没有距离时只产出 `rolling_ball_number`；只给滚动距离 mm/cm 时只产出 `rolling_ball_tack`，不反推球号。读图估值同样支持两者（距离纵轴按单位换算、球号分级序列按有序等级保存），并保留 `is_estimated=true`。旧版 `tack_ball` 金标准仍可回测到 `rolling_ball_number`（单位「号」/无单位按等级口径兼容）；滚动距离不与球号做数值回测/匹配，回测不会把 mm 与球号混配。
- 兼容性：旧批次文件不改写；历史 80+ 项词表保留在 `PROPERTY_MAP` 中供 `psa_export` / `psa_backtest` 使用。由于新抽取范围收窄，用新批次对**完整历史金标准**回测时整体命中率天然下降（金标准里的大量 Tg、模量、SAFT 等指标不在新范围内），应只看核心指标子集。

## 前端：选择抓取的性能指标与配方条件（v0.8.0 性能指标，v0.8.1 侧栏快捷入口，v0.8.2 配方条件）

前端由两份界面共用同一套状态与保存逻辑组成，包为 `@local/psa-lit-extractor`，入口为 `./client`（`client.js`，由 `package.json` 的 `dsh.client` 声明为 web 平台立即加载），**不是**独立网页，也不需要另起前端服务：

- **详情页卡片**：注册在 `plugins.bundle.config` 插槽，完整版展示三组性能指标和一组配方条件、说明与操作按钮，位于「设置 → 插件 → psa-lit-extractor」详情页。
- **侧栏快捷入口（v0.8.1，v0.8.2 扩展）**：注册在 `sidebar.footer.action` 插槽，固定在侧栏底部（头像/设置区上方）。宽侧栏显示图标 +「压敏胶指标」及当前启用数量（如 `9/9 · 3/3`，分别表示性能指标与配方条件）；折叠时只显示图标。点击在按钮上方弹出紧凑面板「压敏胶抓取设置」，性能指标与配方条件的勾选、组选、恢复或保存都在面板内完成；再次点击入口、点击面板外部或按 `Escape` 可关闭，面板打开时会显示当前保存的启用状态。

卡片把 9 项核心指标按三类展示，每项带中文名、标准单位和英文属性说明：

| 组 | 指标 |
| --- | --- |
| 初粘力 | `probe_tack`（探针初粘峰值应力，Pa）、`probe_tack_N`（探针初粘峰值力，N）、`loop_tack`（环形初粘，N/25mm）、`rolling_ball_tack`（滚球初粘距离，mm，距离越大初粘越小）、`rolling_ball_number`（滚球最大球号，dimensionless，有序等级） |
| 粘接力 | `peel_180`（180° 剥离强度，N/mm）、`peel_90`（90° 剥离强度，N/mm） |
| 内聚力 | `holding_time`（持粘失效时间，min）、`holding_displacement`（规定时间内的位移，mm） |

同一面板/卡片还包含**配方条件**（`enabledFormulationAspects`，v0.8.2）：

| 组 | 勾选项 | 配置值 | 关闭后的效果 |
| --- | --- | --- | --- |
| 配方条件 | 配方组分（一行一个配方：原料名称/用量/单位/基准，不区分角色） | `components` | 不提示模型抽组分；新结果与 `components.csv` / Excel「配方组分」/ SQLite `components` 为空 |
| 配方条件 | 工艺步骤（温度、时间、升温速率、压力、湿度、UV、涂布速度/厚度、气氛） | `process_steps` | 不提示模型抽工艺步骤；`process_steps` / `process_steps.csv` 为空 |
| 配方条件 | 配方性质（固含量、黏度、pH、外观、密度、Tg、分子量、酸值/羟值等） | `formulation_context` | 不提示模型抽配方状态/性质；`formulation_context` / `formulation_context.csv` 为空 |

配方条件默认全开。与性能指标不同，配方条件允许全部取消（空数组合法，表示只抓性能）。只停用某一项时，同组的其它项照常抽取，例如停用「配方性质」但保留「配方组分」，则 `components` 仍是结构化输出。被停用的内容不会由模型返回后的程序再补建，也不会从自由文本 `formulation` / `process` / `formulation_raw` 回填；但每篇样品的标签、胶黏剂体系（`system`）、测试条件/基材等用于**对齐性能观测**的最小信息仍会保留，性能指标的抽取与关联不受影响。全开时模型提示词与 v0.8.1 逐字一致；缓存键同时包含 PDF、模型、解析参数、`enabledMetrics` 与 `enabledFormulationAspects`，不同范围不会互相复用缓存。

操作与状态：

- 打开卡片会读取当前配置；勾选/取消任意性能指标或配方条件后出现「未保存」标记，可「全选」「清空」「恢复已保存」。性能指标至少保留一项，空选保存会被拦截并提示；配方条件可全部取消。
- 点击「保存更改」才写入配置；成功后卡片显示已保存项数与「下一次抽取立即生效」，失败时保留当前草稿并显示原因，不把失败伪装成已保存。
- 保存调用 DSH `configEditor.edit` 合并写入 `enabledMetrics` 与 `enabledFormulationAspects`（保留 `apiKey`、路径等其它配置）；两个字段也显示在插件详情页的普通配置编辑器中，修改效果相同。直接改 `local.defaults.json` 或环境变量不会覆盖已保存的配置值。
- **「抽取后自动复核」开关（v0.13.0）**：卡片内独立的「复核设置」开关绑定 `reviewEnabled`（默认开启），打开卡片时回显已保存状态，改动后计入「有未保存更改」，与抓取范围一起或单独保存；「恢复已保存」同时恢复开关。开启时新抽取在正常保存全部输出后自动写入本地证据库并汇总锚点复核结果，结果/失败状态保存在批次 `result.json` 与 `progress.json` 的 `review` 字段，可用 `psa_status` 查看；自动复核失败不回滚或改变抽取结果。关闭时跳过自动写库（不会新建证据库），批次记录 `review.status="disabled"`，仍可随时手动调用 `psa_evidence` 对任意已完成批次建库或复核。开关只影响之后的新抽取，不改变已有批次、缓存里的观测值、金标准或 ML 数据集。
- 生效范围：**仅影响之后新启动的 `psa_extract`**。停用的性能指标不会进入新批次的 `observations`、`lookupObservations`、`test_conditions`（以及探针视图）；停用的配方条件不会进入新批次的 `samples[].components / process_steps / formulation_context`、相关 CSV/Excel/SQLite 表与后续 ML 数据集。已有批次、缓存里的历史结果、`psa_export`、`psa_dataset`、`psa_backtest` 均不改写。命中缓存的旧范围结果不受新设置追溯修改；当前缓存键包含 PDF、模型、解析参数与两个抓取范围，语义等价的顺序会得到同一键。
- 运行中修改设置：当前批次沿用启动时的配置快照，新设置从下一次 `psa_extract` 开始生效；`psa_extract` 返回、`psa_status` 与 `psa_schema` 会显示当前/当次启用的性能指标与配方条件列表。
- 运行时兜底：若性能指标配置意外为空或全部无效，程序会回退为全部 9 项，避免静默变成 0 项的空跑；配方条件若为空或全部无效，则按「全部关闭」处理（仅抽性能），不会回退成全部开启。保存接口严格拒绝未知性能指标/未知配方条件与空性能指标；配方条件空数组合法。

HTTP 接口：host 注册同源路由 `GET/POST /psa-lit-extractor/metrics`（仅回环 Host；拒绝跨站 `Origin` 与 `Sec-Fetch-Site: cross-site`，POST 仅接受 `application/json` 且限 64 KB）。`GET` 返回 `{catalog, all, defaults, enabled, formulationAspects:{catalog, all, enabled}, review:{enabled, default:true, label:"抽取后自动复核", description}, pluginVersion}`；`POST` 可传 `enabledMetrics`、`enabledFormulationAspects`、`reviewEnabled`（严格布尔值 `true`/`false`，或单独提交 `{reviewEnabled:false}`；至少传一个字段），未传字段保持原值，校验/去重并按目录顺序规范化后保存，返回相同结构（`review.enabled` 为已保存开关）。该路由供卡片使用，不暴露 `apiKey` 等其它配置。

排障：若卡片或侧栏入口未出现，确认插件已启用并重载一次（DSH 不会热加载本地插件的新增前端入口），然后刷新页面/设置页；若出现「当前 DSH 未提供 configEditor」提示，说明该 DSH 版本不支持由前端安全写入配置，可在插件详情页的普通配置项中手动编辑 `enabledMetrics` 数组。若侧栏没有足够的垂直空间或入口被折叠，可先展开侧栏查看。

## 结构化配方与样品关联（v0.6.0 新增）

- **v0.12.0 起一行一个配方**：配方抽取的每个样品仍保留原始 `components` 数组；程序在 `components.csv` / Excel「配方组分」/ SQLite `components` 中把同一配方的全部组分写到一行，不再按组分或角色拆行、拆表。固定列为 `batch_id, sample_id, sample_label, component_count`，随后按批次内原料首次出现顺序展开动态列 `ingredient:<原料名>`（每种原料一列），最后一列为 `components_json`。`COMPONENT_COLUMNS` 仅表示固定列，实际表头可用 `formulationColumns(rows)` 获取。按 `batch_id + sample_id` 关联样品。
- **不区分 role**：自 v0.12.0 起抽取提示词、校验、归一化与导出均不再要求或输出 `role`；单体、增粘树脂、溶剂等只作为原料名称本身记录，不归入角色类别、不按角色拆列。原文若写了加入阶段、作用或备注，可保留在对应组分的 `note` 原文描述中。只记录原文明确列出的组分，不猜商品胶带的未知组成。
- **用量与明细**：原始用量与派生结果保存在每行的 `components_json`（以及 `samples.components_json` 与 `result.json` 中样品的 `components` 数组）内，每条含 `name, amount_value, amount_text, unit, basis, note` 及归一化字段。`amount_value` 仅在原文给出单一明确数值时填写；范围（`2–3`）、比例表达式（`4:1`）、不等式、未报告一律为空并保留 `amount_text`。`basis` 记录计量基准（如 total formulation / total monomer / dry polymer），`unit` 保留原文口径（如 g、wt%、phr），原始用量不改写、不补 100%。为便于直接阅读，宽表 `ingredient:<原料名>` 单元格把 `amount_text`（无则 `amount_value`）、`unit` 和可选的 `[basis]` 拼成展示文本，如 `90 wt% [total monomers]`；需要精确数值、基准或归一化字段时请解析 `components_json`。同一原料多次加入时仍只占一列，各条加入记录在单元格内用 `; ` 连接，在明细 JSON 中仍是多条并用 `note` 区分。
- **短样品编号**：`F001、F002…` 为配方抽取建立的样品；`U001、U002…` 为配方未列出、仅由性能观测标签自动补建的样品。编号仅批次内递增，不带日期/批次，跨批次可能重复，请与 `batch_id` 联合使用。观测编号简化 `O001、O002…`。
- **标签对齐**：性能抽取提示词要求优先复用配方清单标签；程序按 `exact`（规范化标签相等）→ `alias`（去括号/描述后缀或唯一代码别名）→ `llm_matched`（仅对剩余描述性标签，把配方、工艺、上下文与原标签交给模型判断）→ `auto_created`（仍无法确认则保留原标签并另建 U 样品）。旧的 substring 包含匹配已移除，不再把 `PSA-1` 与 `PSA-10` 混为一谈，也不把 `A1 + 1% XL` 强行当作裸 `A1`。`observations.sample_label_original` 保留原标签、`link_status` 记录对齐方式、`sample_label` 为归一后的样品标签。
- 样品行新增 `aliases`（由对齐得到的别名字符串）、`component_count`、`components_json`（结构化组分 JSON，便于无需 JOIN 的下游读取）。旧批次在 `psa_export` 时自动补空列/空表/空 `components` 数组，不改写原始数据。
- 样品行还含 `process_step_count`、`formulation_context_count`（v0.7.1）；结构化条目分别放在批次顶层 `processSteps` / `formulationContext`（长表行，带 `sample_id`）与 `docs/<doc>.json` 的样品嵌套数组 `process_steps` / `formulation_context` 中，详见“结构化工艺步骤与配方上下文”一节。

### 配方组分归一化（v0.11.0）

- **派生字段**：每个结构化组分条目新增 `normalized_fraction`（0–1 的小数，归一组内合计为 1；不是百分数，也不是整条配方的物料平衡结果）、`normalization_type`（如 `wt_percent_share`、`mass_fraction`、`mole_fraction`、`phr_share`、`ratio_share`）、`normalization_group`（样品内候选组 ID，如 `F001:G1`）、`normalization_status`（`complete` / `partial` / `not_normalizable`）、`normalization_note`（合计/覆盖范围或未归一原因）。v0.12.0 起这五个字段随每条组分保存在宽表每行的 `components_json`、`samples.components_json` 以及 `result.json` 的样品 `components` 数组内，不再是 `components.csv` 顶层的独立列；ML 数据集的组分特征表 `components.csv` 同步带出（schema 1.2）。
- **分组规则**：同一样品内按“计量单位族 + 规范化 `basis`”分组；`basis` 不同的组分不混组。质量（g/mg/kg/µg）、体积（ml/l/µl）、物质的量（mol/mmol/µmol）各自在本族内换算后相加；`wt%`、`vol%`、`mol%`、`%`、`phr`、`phm`、`parts`、`ratio` 各自独立成族（`ratio` 仅在自身 `ratio` 组内取相对份额，`eq`、`equiv`、空单位等不参与归一）。不同单位族之间永不合并。
- **完整性与限制**：`normalized_fraction = 该组分组分换算后的用量 ÷ 组内换算后合计`。只有组内每个组分都有单一有限非负数值、成员至少 2 个且合计 > 0 才计算；`complete` 表示该组覆盖样品全部结构化组分，`partial` 表示该组本身可归一但样品还有其它组分未纳入（例如另有不同单位族、不同 `basis` 或未定量/非组成单位组分）。这里的“归一化”是**按已知数值组分在组内重新定标到合计 1** 的描述性派生特征：原文 wt% 为 60/40 时结果为 0.6/0.4；原文只列出部分已知用量时仍按该组已知值计算组内份额，不据此声称其余组分不存在；如果同组内有缺量/非数值，则整个组不归一，绝不把缺失组分补 0、不凭空补足其余百分比、也不跨组强行加总到 100%。`partial`、`not_normalizable` 或 `normalization_note` 应结合原文解读。
- **旧批次兼容**：新抽取时由 `assignIds` 写入派生字段，并随一行一个配方的 `components_json` 保存。已有批次不会被自动改写；显式对其运行 `psa_export` 时，程序把旧的每组分一行数据（含旧 `role`）在内存中展开、按原料首次出现顺序汇总成每配方一行的宽表，并重新派生归一化字段写入本次导出物，原始 `amount_value` / `amount_text` / `unit` / `basis` / `note` 不改写，旧 `role` 不再出现在任何新导出物中。`psa_dataset` 同样只在内存中读取旧格式并派生归一化字段，schema 版本仍为 `1.2`，不改旧批次文件、不因派生列改变组分/样品/观测 UID 或切分。没有结构化组分的旧批次对应表仍只有表头，不补造。

## 探针初粘测试条件（v0.5.0 新增）

初粘峰值和得到该峰值时的测试条件是两类信息。每条 `probe_tack`（峰值应力，Pa）或 `probe_tack_N`（峰值力，N）观测可附带一条结构化的 `probe_condition`；它只作为解释初粘力差异的**协变量**，不写入 `value_standard`、不参与回测，也不改变初粘主值。`loop_tack`、剥离、内聚指标不携带该对象。

| 规范列 | 字段 | 规范单位 / 取值 | 原文抽取键（值 + 单位） |
| --- | --- | --- | --- |
| `probe_material` | 探针/压头材质 | 文本（照原文，不翻译、不推断） | `probe_material` / `material` / `probe_tip_material` |
| `probe_shape` | 探针几何 | 枚举：`flat_cylindrical` 平头圆柱、`spherical` 球/半球、`annular` 环形、`rectangular_flat` 矩形平面、`other`、`unknown` | `probe_shape` / `shape` / `probe_geometry` / `geometry` |
| `probe_diameter_mm` | 探针直径（原文只给半径时 ×2） | mm | `probe_diameter_value` + `probe_diameter_unit`（或 `probe_radius_value` + `probe_radius_unit`） |
| `probe_area_mm2` | 平头圆柱名义面积 A=πd²/4 | mm² | 程序派生，仅平头圆柱且有有效正直径 |
| `contact_force_N` | 接触/预加载力（不是峰值初粘力） | N | `contact_force_value` + `contact_force_unit`（别名见 `src/probe.js`） |
| `contact_pressure_kPa` | 接触/预加载压力（不是峰值初粘应力） | kPa | `contact_pressure_value` + `contact_pressure_unit` |
| `contact_time_s` | 接触/停留时间 | s | `contact_time_value` + `contact_time_unit` |
| `separation_speed_mm_s` | 探针分离/回撤速度 | mm/s | `separation_speed_value` + `separation_speed_unit` |
| `test_temperature_C` | 探针测试温度 | °C | `probe_condition` 内温度键，或观测顶层 `test_temperature_C` 回退 |
| `contact_force_source` / `contact_pressure_source` | 数值来源 | `reported`（原文报告）、`derived_flat_probe`（程序按名义面积派生）或空 | 程序填写 |
| `probe_condition_quote` / `probe_condition_page` | 条件证据句与页码 | 文本 / 整数页 | `evidence_quote` / `page` 等别名 |
| `probe_condition_verified` | 条件证据句是否在该文档文本层匹配到 | 布尔值 | 程序核验后填写；未匹配时观测 `quality_flag` 追加 `probe_condition_unverified` |

**单位换算与派生规则**

- 直径：mm、cm、m、µm、nm、in、mil、ft → mm；半径先换算为 mm 再 ×2 得到直径，仅用于探针尺寸。面积：mm²。力：N、mN、kN、gf、kgf、lbf、ozf、dyn → N。压力：Pa、kPa、MPa、GPa、bar、psi、N/m²、N/mm²、kgf/cm²、gf/mm²、atm、mmHg 等 → kPa。时间：ms、s、min、h、d → s。分离速度：mm/s、mm/min、cm/s、m/s、µm/s、in/min、ft/min 等 → mm/s。温度：°C、K、°F → °C。完整映射见 `src/probe.js`。
- **仅当 `probe_shape=flat_cylindrical` 且直径为正数**时，才计算名义接触面积 `A=πd²/4`。若原文只报告接触力，程序按 `contact_pressure_kPa = contact_force_N / A × 1000` 补算压力；若只报告接触压力，按 `contact_force_N = contact_pressure_kPa × A / 1000` 补算力，来源列标为 `derived_flat_probe`。原文同时给出两者时保留报告值，不用派生值覆盖。
- 球形、环形、矩形平面、`other` 或未知形状只做单位换算，**不做任何几何派生**。也不会利用未知/不一致的接触面积把 `probe_tack_N` 换算为 `probe_tack`，反之亦然；两者仍是独立属性/回测子类。
- 直径必须 > 0；接触力、接触压力、接触时间、分离速度为 0 是合法条件（例如零预载），负值或无法识别的单位不会换算，原因写入条件记录的 `notes`，对应字段留空。未报告的条件留空，不套用常见默认值。
- 每条观测的条件对象是“该次测试”的一组条件；原文明确给温度时优先于观测顶层 `test_temperature_C`，顶层温度只作回退。若图中随横轴变化的量是接触时间/速度/温度且没有逐点明确报告，不把变化量写死为该点条件，而保留在图内 `condition`/`x_label` 中。
- 只有在条件证据句能于该文档文本中匹配时 `probe_condition_verified` 才为 true；程序先查声称页，再查全文并把页码纠正到实际命中页。该标记只说明“文本匹配”，不代表模型对条件语义的归属一定正确，仍应人工抽查。
- 去重键包含探针条件：同一样品、同一峰值但探针直径/接触时间等条件不同的观测会分别保留；完全相同的重复项仍只保留一条。条件不同不能直接合并为同一组数据。

**提示词与读图**：正文/表格抽取使用 `probe_condition` 嵌套对象（未报告写 `null`，部分已知则只填已知项）；读图估值允许在图级、系列级写条件并由各点继承，点级显式条件覆盖默认值，程序仍按同一规则归一化与核验。提示词把峰值初粘与接触压力明确区分，避免把仪器载荷误记成性能值。

**输出与兼容**

- `probe_conditions.csv`（或批次 JSON 的 `probeConditions` 数组）与 `observations` 通过 `observation_id` **一对一**关联，并带 `sample_id`、`sample_label`、`doi`、`property`；仅有条件的探针观测才有一行。
- `PSA_<batch>.xlsx` 新增专用工作表「探针测试条件」；`PSA_<batch>.sqlite` 新增 `probe_conditions` 表及 `sample_id` / `property` 索引，可直接 JOIN `observations`。`extraction_report.md` 给出探针观测数、结构化条件数及条件证据核验数。
- 旧批次的 `result.json` 不含结构化条件时仍可 `psa_export`：生成只有表头的 `probe_conditions.csv`，并在 Excel 保留空的「探针测试条件」工作表。`psa_schema` 列出上述规范列、单位、形状枚举与协变量规则。
- `src/probe.js`、`src/formulation.js`、`src/conditions.js`、`src/context.js` 等已纳入缓存源码指纹；当前 `BUILD_MARK` 为 `timestamped-extraction-folders-v1`（历史批次保留各自的旧构建标记）。修改抽取源码后需在插件管理中禁用/启用一次重载。
- 局限：条件是模型从原文“明确写出”的内容中抽取，散落在多页、只给仪器型号或只给探头照片而未写参数时可能遗漏；单位/数值换算确定，但条件的语义归属（属于哪条峰值、哪组测试）需结合证据人工核对。

## 统一测试条件（v0.7.0 新增）

性能主值（`value_standard`、`unit_standard`）与测试条件分开存储。新抽取中每条观测在 `result.json` 里都可带一个规范化的 `test_condition` 对象（探针观测则为 `probe_condition`），导出时统一展开为 **`test_conditions.csv` / Excel「测试条件」/ SQLite `test_conditions`，一行一条观测**。条件只是解释性能差异的协变量：**不写入主值、不替换主值、不参与回测，也不自动判断两条观测“条件等价”**。

| `test_type` | 对应性能属性 | 专用条件列（规范单位） |
| --- | --- | --- |
| `probe_tack` | `probe_tack`、`probe_tack_N` | 探针列：`probe_material`、`probe_shape`、`probe_diameter_mm`、`probe_area_mm2`、`contact_force_N`、`contact_pressure_kPa`、`contact_time_s`、`separation_speed_mm_s` 及来源/证据列（与 `probe_conditions.csv` 同一词表） |
| `loop_tack` | `loop_tack` | `loop_tack_specimen_width_mm`（环形试样宽度）、`loop_tack_contact_area_mm2`、`loop_tack_contact_time_s`、`loop_tack_separation_speed_mm_s`（mm/s） |
| `peel` | `peel_180`、`peel_90` | `peel_angle_deg`（180/90，缺省时可由属性名回退）、`peel_speed_mm_s`（mm/s）、`peel_dwell_time_s`（贴合停留时间，s）、`peel_specimen_width_mm` |
| `static_shear` | `holding_time`、`holding_displacement` | `static_shear_load_N`（N）、`static_shear_load_source`、`lap_joint_width_mm`、`lap_joint_length_mm`、`lap_joint_area_mm2`、`lap_joint_area_source`、`static_shear_dwell_time_s`、`static_shear_test_duration_s`（s） |
| `rolling_ball` | `rolling_ball_tack`、`rolling_ball_number` | `rolling_ball_diameter_mm`（钢球直径，mm）、`rolling_ball_mass_g`（钢球质量，g）、`rolling_ball_incline_angle_deg`（斜面/倾斜轨道的倾角，度，(0, 90]）、`rolling_ball_runup_distance_mm`（滚动起点前助跑/释放距离，mm；必须为正） |

通用列（所有类型）：`batch_id, observation_id, sample_id, sample_label, doi, property, test_type, test_method, test_temperature_C, relative_humidity_pct` 以及审计列 `condition_evidence_quote, condition_evidence_page, condition_evidence_verified, notes`。完整列见 `src/conditions.js` 的 `TEST_CONDITION_COLUMNS` 或 `psa_schema`。

- **单位换算**：温度 → °C（K、°F 可换算）；速度 → mm/s；时间 → s；长度/宽度 → mm；面积 → mm²；湿度 → %；剥离角度 → 度；静态载荷 → N。原文以砝码质量 kg/g/mg 报告静态载荷时按 kgf/gf 换算并标 `static_shear_load_source=reported_mass_as_load`。数值 0 对速度、时间、载荷等合法；负值或未知单位留空并把原因写入 `notes`，**未报告的条件留空，不套默认值**。
- **有限派生**：① 探针沿用既有规则（仅平头圆柱由直径派生面积，接触力/压力可互相补算，标 `derived_flat_probe`）；② 静态剪切若原文只给搭接宽度和长度，且没有直接给面积，程序派生 `lap_joint_area_mm2 = width × length` 并标 `lap_joint_area_source=derived_width_x_length`。不推算其他缺失条件（如黏度/分子量/环境未报告项），也不从静态载荷反推压力。
- **证据核验**：`condition_evidence_quote` 必须能在该文献文本层中匹配；先查声称页，再查全文并把 `condition_evidence_page` 修正到命中页，命中则 `condition_evidence_verified=true`。未命中只表示“非逐字证据/无法核验”，不代表条件必错，建模前应抽查。探针条件的 `evidence_quote/page` 同时映射到统一宽表；旧 `probe_condition_verified` 标记也映射到 `condition_evidence_verified`。
- **正文与读图**：正文/表格提示词为 loop_tack、peel、static_shear、rolling_ball 输出 `test_condition` 嵌套对象（`*_value` 与 `*_unit` 成对；未报告为 `null`；探针仍用 `probe_condition`）；读图估值支持图级/系列级默认条件与点级覆盖，输出仍先归一化再核验。
- **滚球条件不是主值**：标准测试的钢球直径（如 12.7 mm＝1/2 英寸）、质量、斜面和助跑距离只有在原文明确报告时才写入上述专用列；程序**不会按球号猜球径、不套标准条件默认值、不从滚动距离反推最大球号**。温度/湿度沿用通用列。
- **旧批次兼容**：`psa_export` 会从旧 `probeConditions` / `probe_condition` 及 `observations` 中的原始条件重新派生 `testConditions`，**不回写旧批次的 `result.json` 主值**；旧批没有逐观测结构化测试条件时，对应宽表行的条件列留空、`condition_evidence_verified=false`，不会猜测补值。旧 `probe_conditions.csv` 保留为探针专用投影表，内容与旧版本语义一致；统一宽表中探针行也带同样条件。`test_conditions` 不纳入回测匹配条件。

### 滚球初粘：两类读数与条件协变量（v0.10.0）

滚球初粘（滚球法 / rolling-ball tack）同时存在「距离型」和「最大球号型」两种常见报告方式，不能混为一个数值列：

- **`rolling_ball_tack`（滚球距离）**：钢球从规定助跑/释放位置滚上近乎水平的胶面，测量其停止前滚动的距离，标准单位 `mm`。该值越大通常初粘越小，但它是**反向几何读数**：程序保留原测值方向，不取倒数、不翻转为「初粘强度」。负距离不成立；cm/m/µm/in 按长度换算。
- **`rolling_ball_number`（最大球号）**：逐级换用不同直径的钢球，记录能被胶面粘住的最大标准球号，标准单位 `dimensionless`（无单位有序等级，整数）。`No. 8`、`8号`、`#8` 等原文写法归一为 `8`，保留等级语义，不能把球号当连续量做加减乘除，也不能把 8 号换成球径 mm 混入距离列。它是正向指标（球号越大通常初粘越强）。
- **独立范围**：两项都属于「初粘力」组、可单独启用/禁用；只启用一项时另一项不会从正文、表格、读图或标签补建。首次运行触发新版本源码指纹，不复用 v0.9 旧缓存结果；已有批次、ML 数据集与历史金标准不改写。
- **条件协变量**：统一测试条件表新增 `test_type=rolling_ball`，专用列 `rolling_ball_diameter_mm`、`rolling_ball_mass_g`、`rolling_ball_incline_angle_deg`、`rolling_ball_runup_distance_mm`，每条观测仍按 `observation_id` 对应一行；若原文只报告倾斜滚球装置（如 30° 斜面），倾角作为装置条件保留，不把几何滚动距离误标成斜面距离。`rolling_ball_rolling_distance_*` 这类含糊键不会被当作助跑距离；只识别明确的 run-up/run-up distance/release distance 表述。
- **回测兼容**：legacy `tack_ball` 归并入 `rolling_ball_number`；旧金标准若以「号」或无单位存储可与 `dimensionless` 球号匹配，距离与球号仍为不同指标（`mm` 单位相同也不互换）。滚球观测的测试条件不参与回测命中判定。

## 结构化工艺步骤与配方上下文（v0.7.1 新增）

v0.7.1 把样品自由文本字段 `process` / `formulation` 中可结构化的信息进一步抽成两张**样品级长表**：`process_steps`（工艺步骤）与 `formulation_context`（配方状态/上下文）。它们分别描述“怎么做的”与“配方本身的状态或特性”，和记录性能测试条件的 `test_conditions` 是三套独立信息；**不修改性能主值、不参与回测、不替代原有自由文本字段**，缺失项留空而不是推断。

### 工艺步骤 `process_steps`

- 每行一个按实际先后顺序排列的步骤，`step_index` 从 1 开始，合并重复步骤后重新连续编号。
- `step_type` 受控词表：`polymerization`（聚合/共聚/合成）、`mixing`（混合/搅拌）、`neutralization`（中和）、`emulsification`（乳化）、`coating`（涂布/流延）、`drying`（干燥）、`curing`（固化/交联）、`aging`（熟化/养护）、`post_treatment`（纯化/过滤/脱气等后处理）、`other`、`unknown`。模型给出同义中英文时归一到最接近的类型。
- `operation` 为简短动作描述，`atmosphere` 为原文明确的气氛（N₂、空气、真空等）。
- 数值列及其规范单位：`temperature_C`（°C）、`time_s`（s）、`heating_rate_C_min`（°C/min）、`pressure_kPa`（kPa）、`relative_humidity_pct`（%）、`uv_dose_mJ_cm2`（mJ/cm²）、`uv_wavelength_nm`（nm）、`coating_speed_m_min`（m/min）、`coating_thickness_um`（µm）。抽取提示词要求模型在输出前换算为这些单位；未报告或不能可靠换算的列留空并可在 `notes` 保留原文表述，不套默认值。

### 配方上下文 `formulation_context`

- 每行一个明确的配方状态/特性，`property` 受控词表：`solids_content`、`viscosity`、`ph`、`appearance`、`density`、`mixing_ratio`、`neutralization_degree`、`molecular_weight`、`acid_value`、`hydroxyl_value`、`glass_transition_temperature_C`、`other`。
- 每行同时保留原文 `value_text` 与（原文给出单一明确数值且单位可换算时的）规范数值 `value_numeric` + `unit`；`basis` 记录计量/测量基准（如 dry basis、25 °C）。规范单位：固含量 `wt%`、黏度 `mPa·s`、密度 `g/cm3`、中和度 `%`、分子量 `g/mol`、酸值/羟值 `mg KOH/g`、Tg `°C`；pH、外观、混配比无单位。
- 程序对明确单值做单位换算：黏度 cP/Pa·s/poise → mPa·s；密度 kg/m3、g/L 等 → g/cm3；分子量 Da/kDa/kg/mol → g/mol；Tg 的 K → °C；固含量 `%`/`wt.%`/`g/100g` 等价写法 → wt%；中和度 `%`/percent → %。注意 `acid_value`/`hydroxyl_value` 原文单位若为 `mg/g` 与 `mg KOH/g` 量纲并不直接等同，程序不会硬换算，会保留文本并留空数值/给出 `notes`。
- 范围、不等式、非单一数值、未知或不可换算单位不强行产生 `value_numeric`（保持空、以 `value_text` 为准并在 `notes` 说明）。`other` 的属性原名写入 `notes`；文本型属性（外观、混配比）只保留文本值。

### 证据、合并与导出

- 正文提示词要求 `process_steps`、`formulation_context` 每条都带 `evidence`（逐字原文）与 `page`；程序映射为 `evidence_quote` / `evidence_page`，并调用统一证据核验：先查声称页、再查全文，命中则把页码修正到命中页并标 `evidence_verified=true`。未命中只表示“非逐字证据/无法核验”，不代表数值必错；没有原文证据的步骤/条目模型不应输出。
- 合并规则：工艺步骤按 `step_type + 规范化 operation + 全部数值列 + 规范化 atmosphere` 去重；配方上下文按 `property + 规范化 value_text + unit + 规范化 basis` 去重；合并时只补齐缺失的空字段/证据/核验标记，不做平均、不跨条目猜测单位。空对象/空条目被丢弃。
- `result.json` 新增顶层 `processSteps`、`formulationContext` 数组（每条带 `batch_id`、`sample_id`，分别按样品内顺序编 `step_index` / `context_index`）；`samples` 行新增 `process_step_count`、`formulation_context_count`；`docs/<doc>.json` 的样品对象内保留嵌套的 `process_steps` 与 `formulation_context`；批次 `stats` 含 `processSteps`、`formulationContext` 计数。
- 批次输出新增 `process_steps.csv`、`formulation_context.csv`；Excel 工作簿扩展到 **9 个工作表**（新增「工艺步骤」「配方上下文」，字段行同步带 `process_steps.csv` / `formulation_context.csv` 以便定位），SQLite 新增 `process_steps`、`formulation_context` 两张表，Markdown 报告增加两节清单。老批次通过 `psa_export` 重导时旧批次没有这两类数据，新表只有表头、计数为 0，不伪造内容、不改写旧 `result.json` 主值。

## 跨批次机器学习数据集（v0.7.0 新增，v0.7.1 扩展至 schema 1.1，v0.11.0 至 schema 1.2）

`psa_dataset`（或 CLI）把 `outputDir` 下多个已完成批次聚合成一个可复现的 ML 数据集，默认写到 `<outputDir>/ml_dataset/`，不改写任何批次或金标准。

**纳入与去重**

- 只纳入当前 9 个核心指标且 `value_standard` 为有限数值、`unit_standard` 非空的观测（保持标准单位，不再二次换算）；样品必须按批次内 `sample_id/sample_uid` 成功关联。
- **同一文献只保留最新成功抽取版本**（先按 `finishedAt`/`createdAt`/文件 mtime，再按 `batchId`），避免同一实验的旧值与新值泄漏到训练/验证/测试；被替换批次列在 `manifest.superseded_documents`。文献身份优先用规范化 DOI，支撑信息（SI）加文件名区分，无 DOI 时用文件内容哈希等回退；`documents.csv` 的 `identity_method` 记录依据。
- 默认保留 `data_level=figure_read` 的图估观测（`is_estimated=true`，并保留 `quality_flag`/`evidence_verified` 供分层或敏感性分析）；仅排除明确标记为模型预测的观测（`is_estimated=true` 且 `quality_flag` 命中 `model_pred`/`model-pred`/`model_predict` 等）。传 `includeEstimated=true` 可把这些模型预测行也纳入；**没有自动剔除所有低质量或未核验行**，请在建模时按列筛选。
- 其他排除原因计入 `manifest.excluded`：`missing_value`（含找不到关联样品的观测）、`non_numeric_value`、`missing_unit`、`unknown_property`、`model_predicted`、`duplicate_observation`。完全重复的观测（同一文献/样品/属性/数值/单位/条件等）只保留一条。条件缺失留空，不当作 0。

**稳定 ID（跨批次、跨重跑稳定，不依赖批次名或运行时间）**

| 列 | 前缀 | 由什么决定 |
| --- | --- | --- |
| `doc_uid` | `doc_…` | 文献身份（规范化 DOI；SI 加文件标识；回退文件内容哈希），与批次 ID/时间无关 |
| `group_id` | `grp_…` | 防泄漏分组的成员文献集合（见下）；同一组重跑/改批次 ID 不变；文献合并关系改变时组 ID 随之改变 |
| `sample_uid` | `smp_…` | `doc_uid` + 规范化样品标签；同一批内标签重复时再用配方/工艺签名消歧 |
| `obs_uid` | `obs_…` | `doc_uid` + `sample_uid` + 属性 + 数值 + 单位 + 归一化条件键 + 基材 + 测试方法 + 数据层级；同值但温度/基材不同仍保留为不同观测 |
| `component_uid` | `cmp_…` | `sample_uid` + 组分序号 + 组分内容 |
| `step_uid` | `pst_…` | `sample_uid` + 步骤序号 + 步骤内容（v0.7.1） |
| `context_uid` | `fctx_…` | `sample_uid` + 条目序号 + 配方上下文内容（v0.7.1） |

ID 是 20 位十六进制内容哈希（SHA-256 截断）。它保证的是“相同身份与内容 → 相同 ID”，不是对未来的全局注册表；若修正了标签、配方、工艺步骤或规范条件，相应样本/组分/观测/步骤/上下文的 ID 可能变化，应把 ID 与 `plugin_version`、`source_batch_id` 一起存档。

**分组与防泄漏切分**

- 分组先以文献为单位；不同文献若抽取到**同一结构化配方签名**（至少 2 个有名称的组分，且至少一个含用量数值或用量文本；按 `name/amount_value/amount_text/unit/basis` 规范化排序后一致；旧批次若带历史 `role` 也只读取这些原料字段，`role` 不参与指纹），则它们属于同一个配方关联组。分组取这些关联的**连通分量**（A 与 B 同配方、B 与 C 同配方则 A/B/C 同组），同一文献的所有样品与观测也在同组。仅有同样的数值性能不会分组；旧批次没有结构化组分时不参与配方关联（各自成组）。
- 切分在**整组**上按属性分层（组的主要属性 = 组内观测最多的属性）、按 seed 哈希排序，再按观测数加权贪心分配到 `train/val/test`（默认 `0.8/0.1/0.1`，`seed=42`），不拆组、不拆文献。组数足够时保证三个 split 非空；组数太少无法同时满足时会在 `warnings` 中明确告警，不会为凑比例破坏分组。只做确定性防泄漏切分，不保证各属性/配方完全均衡，也不消除数据本身的偏倚。

**输出（`ml_dataset/`）**

- `dataset.csv`：全部纳入观测的建模宽表。列包含 `obs_uid, doc_uid, sample_uid, group_id, split, property, unit, value, is_estimated`，统一条件特征列（`test_type, test_method, test_temperature_C, relative_humidity_pct, peel_*, loop_tack_*, static_shear_*, lap_joint_*, probe_*, contact_*`），以及 `substrate, quality_flag, evidence_verified, source_observation_id, source_batch_id, plugin_version(抽取该观测的插件版本), sample_label, sample_label_original, link_status, doi, year, title, source_page`。
- `train.csv`、`val.csv`、`test.csv`：按 `dataset.csv` 的 `split` 导出的相同列子集，三者互斥且并集等于全量。
- `samples.csv`：纳入数据集的样品表（`sample_uid, doc_uid, group_id, split` + 配方/工艺/组分 JSON、`process_step_count`、`formulation_context_count` 等）；`components.csv`：**仅供跨批次建模的组分特征长表**（`component_uid, sample_uid, …`，每行一个组分，schema 1.2 含派生归一化列 `normalized_fraction, normalization_type, normalization_group, normalization_status, normalization_note`；组分 UID 仍由原始组分内容生成）。它属于下游 ML 特征表，一行对应一个 `component_uid` 便于连接和建模，不与批次抽取宽表一一对应；自 v0.12.0 起该特征表同样不再含 `role` 列。`documents.csv`：文献清单（`doc_uid, group_id, split, doi, selected_batch_id, plugin_version, other_batch_ids, identity_method, recipe_fp, …`）。
- `process_steps.csv`（v0.7.1）：结构化工艺步骤长表，每行一步，列含 `step_uid, sample_uid, doc_uid, group_id, split, step_index, step_type, operation`、九个规范数值列、`atmosphere, evidence_quote, evidence_page, evidence_verified, notes, source_batch_id, source_sample_id`。与观测/组分一样带所属文献的 `group_id`、`split`，同组特征不跨切分泄漏。
- `formulation_context.csv`（v0.7.1）：结构化配方上下文长表，每行一个属性，列含 `context_uid, sample_uid, doc_uid, group_id, split, context_index, property, value_text, value_numeric, unit, basis, evidence_quote, evidence_page, evidence_verified, notes, source_batch_id, source_sample_id`。与观测/样品通过 `sample_uid` 关联，是样品级协变量而非测试条件；空 `value_numeric` 不当作 0。
- `splits.csv`：每个组的 split 归属及文献/样品/观测计数（`group_id, split, documents, samples, observations, primary_property, doc_uids, sample_uids`）；`schema.json`：列定义、版本（v0.7.1 为 schema `1.1`，v0.11.0 起为 `1.2`，新增组分归一化派生列及统计）、单位（`feature_units.process_steps` / `feature_units.formulation_context`）、关联键（`join_keys`）与切分规则；`manifest.json`：来源批次、统计（含归一化 complete/partial 组计数）、排除/告警/被替换文献；`dataset_report.md`：可读报告。

**用法**：`psa_dataset({ outputDir?, outDir?, batchIds?, seed?, trainRatio?, valRatio?, testRatio?, includeEstimated? })`（默认等待完成）；或 CLI：`node src/dataset.js --outputDir <批次根目录> [--outDir <数据集目录>] [--batches id1,id2] [--seed 42] [--trainRatio 0.8 --valRatio 0.1 --testRatio 0.1] [--includeEstimated]`。构建前可先 `psa_status` 确认批次均为 `done`；未完成、失败或 `result.json` 损坏的批次不会被当作有效版本（具体跳过原因见返回的 `warnings`/`superseded`）。

## 证据与一致性审计（v0.9.0 新增）

审计借鉴了层层追问、按来源 ID 回查原始记录并在交付前做结构门控的思路，落地为对 PSA 抽取结果的可重复、确定性复核。它不调用模型，也不改变任何主观测值或其他抽取字段。

**三份产物**

- `evidence_ledger.csv`：每条主张一行，覆盖 `observations`（`OBS:<observation_id>`）、探针条件 `probeConditions`（`PROBE:`）、统一测试条件 `testConditions`（`TEST:`）、工艺步骤 `processSteps`（`STEP:<sample_id>:<step_index>`）和配方上下文 `formulationContext`（`CTX:<sample_id>:<context_index>`）。列为 `claim_id, claim_type, entity_id, sample_id, sample_label, doi, property_or_field, stored_page, audited_page, stored_verified, quote_present, evidence_quote, match_level, match_confidence, numeric_check, numeric_detail, consistency_check, status, severity, issues`。其中 `status` 为 `pass` / `warn` / `fail`；`issues` 为分号分隔的问题代码（可能带页码等参数），无问题为空。
- `audit_report.json`：完整机器可读报告，含 `schemaVersion`、`batchId`、`generatedAt`、`basis`、随附页文本的文档数、`limitations`、`summary`（`gate`、错误/告警数、各状态与各类型主张统计、数值检查汇总、问题码计数）和 `findings`；重审计时写回 `result.json.audit` 的是不含逐条 ledger 的紧凑摘要。
- `audit_report.md`：给人读的简明报告，说明审计依据、门控结论、问题清单和局限。

**重新核对页文本时检查什么**

- **引文重新定位**：用 `util.verifyEvidence` 在声称页或全文重新匹配。精确匹配要求规范化后整句命中（`confidence=1`）；模型给出的弱匹配/半句只保留为 `partial_*`，不会被升级为精确匹配。页码缺失、页码错位但全文命中、全文都未命中分别记录；存储的 `evidence_verified` 与重查不一致也单列为问题。
- **数字字面检查**：对观测 `value_original` / `value_standard`、探针与统一条件数值、工艺数值、配方上下文 `value_numeric` 检查数字是否出现在引文的数值 token 中（规范化千分位、逗号小数点、百分号、科学计数法、`×10ⁿ`、单位前缀等；匹配取目标绝对值，允许 `max(1e-9, 2% × max(|目标|, |命中值|))` 的近似容差，因此 `10` 不会误命中 `100`，但接近报告精度的数可命中）。它只证明引文里有相容的数字，**不证明该数字就是声称的属性、条件或步骤**。换算后的规范值、图纸估读、原文只给范围而模型填了中值等可能找不到，按设计记为告警或跳过，不直接判错；全部命中、部分命中、全部未命中分别记为 `numeric_check=supported_literal` / `partial_literal` / `literal_not_found`，细节写入 `numeric_detail`。
- **派生量与读图**：`figure_read` 观测的数值字面检查记为 `not_applicable_figure_read`；由程序标记为 `derived_*` 的探针接触力/压力、搭接面积、质量载荷换算等不做字面要求；单位换算/派生量通常不在引文中逐字出现。

**结构与一致性检查**

- 编号与引用完整性：重复样品/观测编号、孤立观测（指向不存在样品）、探针条件/统一条件指向不存在或错误类型观测、组分/工艺步骤/配方上下文指向不存在样品、重复条件行、重复工艺步骤或上下文复合键等。
- 统一条件表存在时，每条观测必须有且仅有一条 `testConditions` 行，且 `test_type` / `property` 与观测属性一致；探针条件只能挂在 `probe_tack` / `probe_tack_N` 观测上。
- 样品声明的 `component_count` 必须与其 `components_json` 及展开后的配方组分条目数一致（`components.csv` 为每配方一行，`counts.components` 仍统计展开后的组分条目数、`counts.formulationRows` 统计配方行数）；`process_step_count`、`formulation_context_count` 必须与对应长表的实际行数一致；条件数值的正负/正值域检查。
- 几何关系：平头圆柱探针 `probe_area_mm2` 应与 `πd²/4` 相符（相对误差 5% 内），已知接触力、面积、压力时应满足 `contact_pressure_kPa ≈ contact_force_N / probe_area_mm2 × 1000`；静态剪切搭接面积应与宽×长一致；形状为非平头圆柱却用平头几何推导力/压力、标记派生却缺输入均为错误。

**门控与依据**

- `gate=pass`：无错误、无告警；`pass_with_warnings`：存在需要抽检的告警（如换算/派生数值未字面出现、弱引文等）；`review_required`：存在台账 `fail` 或批次级错误（如引文全文未命中、编号/引用/计数错误、几何不一致）。
- `basis=page_text_rechecked`：所有文档都有可用页文本重新核对；`mixed_page_text_and_stored_flags`：部分文档提供页文本；`stored_flags_only`：没有页文本，只检查结构并保留/复查存储标记，台账 `match_level=not_rechecked`，**不宣称重新核对了原文**。旧批次在没有页文本时不会伪造 `evidence_verified=true`，也不会编造新的通过结论。
- 审计不是正确性认证：文献本身写错、模型把正确的数字安到错误属性/条件上而引文仍包含该数字、单位换算公式选错等，确定性字面/结构检查都未必能发现；仍需人工抽检或实验判断。

**工具与兼容**

- `psa_audit({ batch?, outputDir? })`：对已完成批次做审计。若 `result.json` 中记录的本地 PDF 仍可读，重新提取页文本并刷新三份审计产物；PDF 不可用但批次已有完整审计文件时保留原有页文本审计结果；既无 PDF 也无历史完整审计时降级为 `stored_flags_only`，输出说明中明确提示。
- `psa_extract` 在新批次导出阶段自动审计；`psa_export` 重新导出时如有页文本则重审，否则按上述规则降级或保留已有完整审计。审计不写回 Zotero、金标准、现有 ML 数据集，也不进入回测匹配或模型特征。

## 安装

前提：已安装支持插件的 DeepSeek Harness，且 profile 中有 `pdfjs-dist`（通常随 DSH 或 `@zhtx2026/dsh-pdf` 等插件提供）；Node.js >= 22。

1. 克隆本仓库：
   ```bash
   git clone https://github.com/XY3283550595/psa-lit-extractor.git
   ```
2. 在 DSH 中把它作为本地 bundle 安装（插件管理 / `plugin_manager install_bundle`，目标为克隆下来的目录），然后在 **设置 → 插件** 中确认 `psa-lit-extractor` 已启用。
3. 建议安装后禁用/启用一次插件以加载配置；此后修改源码同样需要重载一次（HMR 不监听本地插件目录）。

## 配置

在 **设置 → 插件 → psa-lit-extractor** 中配置（也可用环境变量覆盖部分项）：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `apiKey` | 空 | DeepSeek API Key（`sk-` 开头）。留空时 `llmBackend=auto` 改用当前对话模型。也可用环境变量 `DEEPSEEK_API_KEY`。 |
| `llmBackend` | `auto` | `auto`=有 Key 直连 API，否则用当前对话模型；`api`=强制直连；`harness`=强制用当前对话模型。 |
| `apiBase` / `model` | `https://api.deepseek.com` / `deepseek-chat` | OpenAI 兼容接口地址与模型名。 |
| `zoteroDataDir` | `~/Zotero` | Zotero 数据目录（含 `zotero.sqlite` 与 `storage/`），只读打开。 |
| `pdfDir` | `~/Downloads` | 自动发现时的 PDF 目录（递归扫描，最多 6 层）。 |
| `outputDir` | `~/psa_extract_out` | 抽取结果根目录。 |
| `groundTruthDir` | 空 | 回测用金标准目录（含 `PSA_全量整合_样品配方主表.csv`、`PSA_全量整合_性能观测主表.csv`）。 |
| `enabledMetrics` | 全部 9 项 | 允许抽取的性能指标子集（字符串数组，保存时按目录顺序规范化）。建议在「压敏胶抓取指标」卡片中勾选；直接编辑配置数组效果相同。 |
| `enabledFormulationAspects` | `["components","process_steps","formulation_context"]` | 允许抽取的配方条件子集（v0.8.2）：`components` 配方组分、`process_steps` 工艺步骤、`formulation_context` 配方性质；可全部关闭（`[]`，只抽性能）。建议在卡片中勾选；直接编辑数组效果相同。 |
| `reviewEnabled` | `true` | v0.13.0「抽取后自动复核」开关：新抽取完成后自动把本批次写入 `<outputDir>/psa_evidence.sqlite` 并汇总原文锚点复核结果；`false` 跳过自动建库/复核（批次记为 disabled），仍可手动 `psa_evidence`。仅对之后的新抽取生效，可在卡片或普通配置中修改。 |
| `chunkChars` / `sampleChunkChars` | 7000 / 60000 | 观测/样品抽取的文本块字符上限。 |
| `concurrency` / `docConcurrency` | 3 / 2 | 单篇内并发请求数 / 同时抽取的文献篇数（总在途请求约为两者乘积，遇限流请调小）。 |
| `cache` | `true` | 抽取结果缓存：同一 PDF、同一模型/后端与同一组解析参数再次抽取时直接复用，不再调用模型；`false` 强制重抽。缓存位于 `<outputDir>/.psa_cache/`。 |
| `figureBatch` | `true` | 同一页上的多张数据图合并为一次读图请求；`false` 恢复每图一次请求。 |
| `skipBackMatter` | `true` | 分块前跳过参考文献/致谢等文末内容（只影响分块，证据核验仍用全文）。 |
| `maxOutputTokens` / `timeoutMs` / `retries` | 8000 / 180000 / 2 | 单次输出 token 上限、超时、失败重试次数。 |

本机专属路径可以写到插件目录下的 `local.defaults.json`（已被 `.gitignore` 忽略，不会提交），避免在界面里逐项填写；格式见 `local.defaults.example.json`：

```json
{
  "zoteroDataDir": "D:/Zotero",
  "pdfDir": "D:/下载",
  "outputDir": "D:/psa_extract_out",
  "groundTruthDir": "D:/gold_standard"
}
```

## 工具

| 工具 | 作用 |
| --- | --- |
| `psa_library` | 查看可用的 Zotero 库、PDF 目录与金标准库现状 |
| `psa_extract` | 抽取一批文献到独立批次。`paths` 支持 PDF 文件或文件夹；`dirs` 支持要递归扫描的文件夹；或 `source=auto|zotero|pdf_dir` 自动发现，可按 `doi`/`tag`/`limit` 过滤。可选 `docConcurrency`（文献并发）、`cache`（是否用缓存）、`figures`（是否读图）。只抽取设置页/配置中 `enabledMetrics` 启用的性能指标（缺省全部 9 项），以及 `enabledFormulationAspects` 启用的配方条件（缺省全部 3 项，空数组表示只抽性能）；均使用启动时的配置快照。`wait=false` 后台运行 |
| `psa_status` | 查看批次进度/结果；`batch=latest` 看最近批次；只传 `outputDir` 时列出批次；同时显示当前配置中启用的性能指标与配方条件（新结果含当次配方条件范围，旧批次显示「未记录」） |
| `psa_backtest` | 按金标准 DOI + 指标族 + 单位 + 剥离角/基材 + 探针测试类型 + 数值容差（默认 2%/0.01）一对一贪心匹配，输出命中率、未命中清单与报告 |
| `psa_export` | 从 `result.json` 重新生成 CSV / Excel / JSON / SQLite / 报告；重新生成证据台账与审计报告（有页文本时重核，否则保留已有完整审计或显式降级） |
| `psa_audit` | v0.9.0：对已有批次运行证据与一致性审计，刷新 `evidence_ledger.csv` / `audit_report.json` / `audit_report.md`，返回门控结论 `pass` / `pass_with_warnings` / `review_required`、数值检查统计与说明；只做词法/结构审计，不改抽取值 |
| `psa_evidence` | v0.13.0 本地可复核证据库（独立 `<outputDir>/psa_evidence.sqlite`）：`action=status|overview|get|find|search|verify|index|render|clear_cache`。可查看库状态/总览/批次列表、按 `batchId+observationId` 查观测原文窗口与匹配上下文、按 DOI/标题/属性/单位筛证据、FTS5 全文检索页文本并高亮片段、复核单批次或全库的锚点质量与需人工回看清单、索引已完成批次（可 `force`）、按证据或观测渲染整页/图区域 PNG、清理本库登记的派生渲染缓存。默认不修改原 PDF、批次或观测值 |
| `psa_dataset` | 跨批次构建机器学习数据集：`outputDir`（默认插件输出根目录）、`outDir`（默认 `<outputDir>/ml_dataset`）、`batchIds`、`seed=42`、`trainRatio=0.8`/`valRatio=0.1`/`testRatio=0.1`、`includeEstimated=false`；返回计数、`split` 分布、排除统计、告警与来源。也可用 `node src/dataset.js` CLI |
| `psa_schema` | 查看字段说明、9 个核心指标本体及其统一单位、当前启用性能指标（`enabledMetrics`）与配方条件（`enabledFormulationAspects`：目录/默认/当前/存储位置/路由/生效语义）、`reviewEnabled` 当前/默认值与 HTTP 接口、匹配规则、统一测试条件列/枚举、工艺步骤列/受控类型/单位、配方上下文列/受控属性/单位、证据审计 schema/门控/台账列/边界、本地证据库表/锚点/渲染 schema 与 `psa_evidence` 动作、以及 ML 数据集结构 |

典型流程：`psa_library` → `psa_extract`（长任务加 `wait=false`，再 `psa_status` 轮询；新批次自动带证据审计，开启自动复核时还会写入本地证据库）→ 回看原文/筛选待人工复核项用 `psa_evidence`，疑似数值或结构问题时用 `psa_audit` → 需要时 `psa_backtest`；需要建模时在至少一个批次完成后调用 `psa_dataset`。

### 直接用本地下载好的 PDF（不需要 Zotero）

- 单个/多个 PDF：`psa_extract({ paths: ["D:/paper.pdf", "D:/下载/另一篇.pdf"] })`
- 整个文件夹（递归扫描子目录，最多 6 层）：`psa_extract({ dirs: ["C:/Users/me/Downloads"] })`，或直接把文件夹放进 `paths`
- 只要传了 `paths` 或 `dirs`，就不再扫描 Zotero / `pdfDir`；DOI、年份、标题由 PDF 文本层（前两页）自动识别，识别不到 DOI 时用文件名当标识。也可配合 `tag`/`doi` 关键词与 `limit` 过滤（例如 `dirs:["D:/下载"], tag:"26751", limit:1`）。
- 扫描件/无文字层 PDF 会标记为 `skipped`。

## 输出（每次抽取一个时间目录 `psa_extract_out/<YYYYMMDD-HHMMSS>/`）

自 v0.11.1 起，每次 `psa_extract` 在输出根目录下原子新建 `YYYYMMDD-HHMMSS/`（本地抽取开始时间）；若该秒目录已存在则依次使用 `-2`、`-3`……，不复用、不覆盖旧目录。CSV、Excel、SQLite、`result.json`、报告、审计文件及 `docs/` 全部位于本次时间目录中。`batchId` 逻辑上仍是批次标识（默认由同一个开始时间生成 `NB-YYYYMMDD-HHMMSS`，也可自定义），因此 Excel/SQLite 文件名仍为 `PSA_<batchId>.xlsx` / `PSA_<batchId>.sqlite`。`psa_status(batch)`、`psa_export(batch)`、`psa_audit(batch)`、`psa_backtest(batch)` 与 `psa_dataset(batches)` 可传逻辑 `batchId`、时间目录名或绝对目录；同一 `batchId` 有多次运行时分按最新目录，需精确复现时请传目录名或绝对路径。旧版直接以 `batchId` 命名的批次目录继续可读，不迁移、不改写。

- `samples.csv`（样品配方/工艺；含 `aliases`、`component_count`、`components_json`）
- `components.csv`（v0.12.0 起结构化配方宽表：**一行一个配方**，固定列 `batch_id, sample_id, sample_label, component_count` + 动态原料列 `ingredient:<原料名>` + 末尾 `components_json` 明细；明细内每条组分含归一化字段 `normalized_fraction/normalization_type/normalization_group/normalization_status/normalization_note`，不输出 `role`；没有配方组分的批次只有表头）
- `process_steps.csv`（v0.7.1 结构化工艺步骤长表：一行一步，含受控类型、九个数值列、气氛与证据核验；老批次只有表头）
- `formulation_context.csv`（v0.7.1 结构化配方上下文长表：一行一个属性，含原文值、规范数值/单位、基准与证据核验；老批次只有表头）
- `observations.csv`（9 项核心性能观测）
- `test_conditions.csv`（统一测试条件宽表，一行一条观测；含证据与核验；老批次无结构化条件时对应列留空）
- `probe_conditions.csv`（探针初粘测试条件协变量/探针专用视图，老批次只有表头）
- `documents.csv`（文献明细；新增 `plugin_version` 列，记录该文献最初抽取时的插件版本）
- `PSA_<batch>.xlsx`（九个工作表：样品配方 / 配方组分 / 工艺步骤 / 配方上下文 / 性能观测 / 测试条件 / 探针测试条件 / 文献清单 / 说明）
- `PSA_<batch>.sqlite`（表 `samples` / `components` / `process_steps` / `formulation_context` / `observations` / `test_conditions` / `probe_conditions` / `documents`）
- `result.json`（完整结果，含 `components`、`processSteps`、`formulationContext`、`testConditions`、`probeConditions`、`audit` 摘要、统计与错误记录）、`extraction_report.md`（v0.9.0 起概览含审计结论与台账统计）、`progress.json`、`docs/<doc>.json`
- `evidence_ledger.csv`、`audit_report.json`、`audit_report.md`（v0.9.0：逐条证据台账与一致性/审计报告；有页文本时重新核对，无页文本时明确降级；不新增 Excel 工作表或 SQLite 表，Excel「说明」工作表会记录审计结论、依据、范围与处理建议）
- 回测后：`backtest_report.json` / `.md`、`backtest_matches.csv`

字段沿用《样品配方主表》《性能观测主表》主键与数值列，并扩展 `evidence`、`page`、`unit_original`、`value_original`、`conversion_formula`、`si_status`、`data_level`、`sample_role` 等溯源列。`PSA_<batch>.json` 为早期批次命名，当前机器结果以 `result.json` 为准。

## 版本标注（v0.6.1 新增）

插件版本号唯一来源是 `package.json`（当前 `0.11.1`；`BUILD_MARK=timestamped-extraction-folders-v1`）。每次抽取完成后：

| 位置 | 字段 | 含义 |
| --- | --- | --- |
| `result.json` 顶层 | `pluginVersion`、`buildMark` | 生成该批次时所用的插件版本号与构建标记 |
| `progress.json`、`psa_extract` 返回值、`psa_status` | `pluginVersion`（状态输出另含 `buildMark`） | 本次运行的插件版本（失败批次也会写入） |
| `extraction_report.md` 头部、Excel「说明」工作表 | 插件版本、构建标记 | 便于脱离 JSON 直接人工查阅 |
| `documents.csv`、SQLite `documents` 表、`docs/<doc>.json` | `plugin_version` / `pluginVersion` | 该文献**最初抽取**时的插件版本 |
| Excel「文献清单」工作表 | `plugin_version` 列 | 同 `documents.csv` |

- **缓存语义**：命中已有缓存时，批次级版本是本次运行版本，文献级 `plugin_version` 保留缓存生成时的版本，不把旧抽取冒充成新版本；`fromCache` 仍标明是否来自缓存。
- **旧批次兼容**：用 `psa_export` 重导旧批次时，`documents.csv` / SQLite / `docs` 中无版本记录的 `plugin_version` 留空，报告与 Excel「说明」显示“未记录（旧批次）”；不会给旧数据补写当前版本号。历史批次中已有的版本号保持原值。
- 升级插件版本号后需在插件管理中禁用/启用一次以重新加载模块；版本号不参与缓存键（`extract.js` 的源码指纹参与缓存键，因此本次升级后首次抽取会重建缓存）。

## 工作方式

1. 发现文献：显式 `paths` / `dirs` 本地输入；否则 Zotero（读 `zotero.sqlite` 的条目、DOI、年份、`storage/<key>/*.pdf` 附件，只读打开数据库）→ 回退扫描 `pdfDir`。
2. 解析 PDF（pdf.js 文本层；无文字层扫描件标为 `skipped`）。
3. Pass A 抽样品/配方/工艺与结构化组分（长文按页分块，跨块合并同一标签的组分）；Pass B 抽性能观测（按页分块，约 7000 字符）。分块前默认跳过参考文献、致谢等文末内容（`skipBackMatter`）。模型输出被 max-tokens 截断或 JSON 非法时，自动把该块对半拆分重试（最多 6 层；单页大表按行拆并自动带上表头）。被截断的半截 JSON 不会被静默当作完整结果。
   - 每个观测分块都会附带一段**全文线索**（从全文检索的剥离强度单位、基材、持黏失效时间、位移、剥离角度与环形初粘试样宽度句子），解决“表格里没写单位/基材/试样宽度、Methods 里才写 N/25 mm、PE sheet 或 20 mm wide”的跨页信息缺失。
   - 表格未标单位（或只写 N）的剥离强度，若全文出现 `N/25 mm` / `N.25 mm-1` 写法，则按 N/25 mm 推断并换算为 N/mm（×0.04），在 notes 标注推断依据；无法推断时标准值留空。
   - 读图估值同样只保留 9 项核心指标（环形初粘、滚球初粘距离/最大球号、180° 剥离、90° 剥离、探针初粘应力/力、持黏失效时间/位移），其他指标的数据图整图跳过。读图得到的滚球距离或球号仍是机器估值，保留 `is_estimated=true`、`data_level=figure`；分级球号按有序整数保存，不按连续曲线插值。
4. 读图估值（默认启用，可 `figures=false` 关闭）：识别带图注的 Figure，按页面矢量/位图区块裁剪出图区（含坐标轴、刻度、图例与图注），高分辨率渲染后交给视觉模型逐系列、逐点读值；同一页的多张图默认合并为一次请求（`figureBatch`），按顺序标注“第 k 张 = Figure X”。按坐标轴标注处理 `×10⁻ᵏ` 类倍率，刻度数字缺失时不猜值；生成 `is_estimated=1` 的观测。
   - 视觉读数之后做**像素数字化校准**（`src/digitize.js`）：检测灰色水平网格线并依据模型给出的 `y_min/y_max/y_step` 标定数值轴，按色相聚类彩色标记、按 x 位置取点，与模型读数偏差过大的点不覆盖；灰度/矢量折线图或无法可靠识别时保留模型读数。
   - 系列名折叠进样品（`sample_label` 为系列名，filler 等条件写入 `condition`），TGA/热重等曲线不作为性能数据点。
5. 归一化：新抽取只输出 9 项核心指标，旧/超范围属性丢弃并归并常见旧名（旧 `tack_ball` 归并为 `rolling_ball_number`；`rolling_ball_distance` 等归并为 `rolling_ball_tack`）；单位换算成统一单位（N/25mm、N/mm、min、mm、Pa、N，以及滚球最大球号的无单位 `dimensionless`）、记录换算公式；滚球距离只接受非负数值并保留「越大初粘越小」的原方向，分级球号解析为有序整数；证据句回查原文并给出匹配位置与页码；同一样品去重。回测时同量纲单位（如 min ↔ h）会先换算再比较数值。
6. 样品关联：对每个观测先做确定性 `exact`/`alias` 匹配，剩余描述性标签成批调用模型对齐（`llm_matched`），仍无法确认保留为 `auto_created`；随后核验证据并去重，生成短编号 `F/U/O`。
7. 探针条件归一化：仅对 `probe_tack` / `probe_tack_N` 读取 `probe_condition`，换算为规范单位、按平头圆柱名义面积派生接触力/压力、核验条件证据；按 `observation_id` 附到对应观测并生成 `probe_conditions` 子表（详见上文）。
8. 写独立批次文件（不改 Zotero、不改现有数据库/金标准）。

## 回测验证（10 篇金标准论文重抽）

在作者本机用金标准库中已有抽取结果的 10 篇论文重抽并回测（每篇取最优批次），**非图估值命中 643/671 = 95.83%，证据回查 643/643 = 100%**：

| DOI | 金标准(非图估) | 命中 | 证据 |
| --- | --- | --- | --- |
| 10.1002/app.26751 | 80 | 80 (100%) | 80/80 |
| 10.1002/macp.200400177 | 51 | 43 (84.3%) | 43/43 |
| 10.1007/s10973-021-11048-y | 65 | 65 (100%) | 65/65 |
| 10.1016/j.ijadhadh.2018.11.002 | 143 | 132 (92.3%) | 132/132 |
| 10.1039/c9ra10514j | 66 | 66 (100%) | 66/66 |
| 10.1155/2014/526369 | 30 | 30 (100%) | 30/30 |
| 10.3390/ma16072879 | 15 | 13 (86.7%) | 13/13 |
| 10.1002/pen.26585 | 95 | 94 (98.9%) | 94/94 |
| 10.3390/polym13162627 | 66 | 66 (100%) | 66/66 |
| 10.3390/polym16172404 | 60 | 54 (90%) | 54/54 |
| **合计** | **671** | **643 (95.83%)** | **643/643** |

- 口径：这 10 篇金标准共 753 条观测，其中 82 条为 `is_estimated=1` 的读图估值（Poh 50 条、ma 32 条）。上表 671 条为剔除此 82 条的口径（当时读图功能尚未启用）；读图功能启用后的两篇图估论文见下，合并口径为 **724/753 = 96.15%**。

### 读图估值专项验证（2026-12-23，批次 `FIG-FIX4`）

对含图估行的 ma16072879 与 Poh2014 两篇重抽（252 观测 / 26 样品），金标准 127 条命中 124 = **97.6%**：

| 口径 | 金标准 | 命中 | 命中率 |
| --- | ---: | ---: | ---: |
| 图像估值（Poh 50 + ma 32） | 82 | 81 | 98.8% |
| 表格级 | 15 | 13 | 86.7% |
| 正文明确数值（Poh） | 30 | 30 | 100% |
| 合计 | 127 | 124 | 97.6% |

- 证据回查 252/252 = 100%，样品级命中 25/25。未命中 3 条均为金标准中同值行的“一对一匹配冲突”（ma 表 3 的 162-1…162-4 与 Q2-7358 有重名值，且 162-1 与 Q2 基体值相同），不是读图数值错误。
- 10 篇合并口径（图估 82 条计入）：其余 8 篇 600/626 + ma 44/47 + Poh 80/80 = **724/753 = 96.15%**。
- 金标准库本身不随仓库提供（作者本地数据），上表为作者本机复现结果；复现需自备金标准 CSV：`psa_extract` → `psa_status` → `psa_backtest`。
- 已知剩余失分：macp 8 条（Table 1 脚注续行列对齐错位）、ijadhadh 11 条（部分单体含量未作为观测输出）、ma 2 条（金标准同一数值以两个属性名重复记录，一对一匹配只能中一条）、polym1617 6 条（凝胶按测定方法归类不稳定）、pen 1 条（正文 Base-case Tg）。

## 效率优化（2026-12-24，v0.3.0）

三项小成本优化：**文献级并发**（`docConcurrency`，默认 2）、**结果缓存**（`cache`，默认开）、**减少模型调用**（同页多图合并为一次读图请求 + 分块前跳过参考文献/致谢）。对 ma16072879 + Poh2014 两篇实测：

| 批次 | 说明 | 总耗时 | 模型调用 | 图估点 | 回测 |
| --- | --- | ---: | ---: | ---: | ---: |
| `FIG-FIX4` | v0.2.0 基线（逐篇、逐图调用） | 90.4 s | 31 | 128 | 124/127 |
| `OPT-FIX1` | 试验 `chunkChars=10000` + 新优化 | 85.3 s | 21 | 128 | 124/127 |
| `OPT-FIX2` | 最终默认（`chunkChars=7000` + 新优化） | 123.1 s | 27 | 128 | 124/127 |
| `OPT-FIX3` | 与 OPT-FIX2 完全相同参数再跑一遍 | **1.9 s** | **0** | 128（缓存） | 与 OPT-FIX2 一致 |

- 结果缓存命中时整批 27 样品 / 258 观测直接复用，证据核验仍为 100%，输出与冷跑完全一致。缓存键 = PDF 字节 + 模型/后端 + 解析参数 + 抽取源码指纹（改动 prompts/ontology/figures 等会自动失效）。
- 图估阶段的模型调用由 13 次（5+8）降到 7 次（3+4）；Poh 的 4 次读图调用耗时 11–12 s（基线 8 次 7.9 s），ma 为 3 次。每篇跳过 2–3 页参考文献（约 6–7k 字符）。
- `chunkChars=10000` 实测在表格密集的文献上更容易触发 max-tokens 截断拆分（`OPT-FIX1` 中 ma 观测第 4 块连续拆分），因此默认仍保持 7000。
- 总耗时受模型服务端延迟影响较大（`OPT-FIX2` 撞上慢响应，调用更少但墙钟更长）；确定性的收益是调用次数、图估阶段调用数和缓存命中后的近零耗时。
- 清空缓存：删除 `<outputDir>/.psa_cache/`，或单次传 `cache=false`。

## 本地可复核证据库与自动复核（v0.13.0）

证据库是独立于抽取批次的本地 SQLite 文件 `<outputDir>/psa_evidence.sqlite`。它面向“回看原文、核查引文位置”，不是实验有效性或语义真值判断，也不替代批次的 `psa_audit`。

### 自动复核（`reviewEnabled`）

- 新抽取完成并写出批次文件后，如果启动时 `reviewEnabled===true`（默认），自动调用证据索引：以原 PDF 字节读取文本层（同次抽取可复用已读页文本，不另起模型调用），把观测证据引文定位到页内原文区间并汇总锚点类型；结果摘要写入批次 `result.json.review` 与 `progress.json.result.review`，`psa_status` 与 `psa_extract` 返回均可见。
- 状态：`done`（全部文档建库并汇总）、`done_with_warnings`（部分文档缺失/解析失败等，详见 `warnings`）、`skipped`（批次未完成或无可索引内容）、`error`（自动复核异常）、`disabled`（开关关闭）。自动复核失败不会回滚或改变已保存的抽取结果，可稍后 `psa_evidence action=index/verify` 重试。
- `reviewEnabled===false`（仅严格布尔 `false`，字符串等非法值按关闭处理并记录在 `config.reviewEnabled`）时跳过自动写库，不会创建证据库；批次保留 `review.status="disabled"`，抽取主值、导出、审计与 `psa_dataset` 完全一致。手动 `psa_evidence` 始终可用；对已关闭复核的批次手动建库不会回写该批次的 `result.json`。
- 开关可在侧栏「压敏胶指标」面板或插件详情页卡片中保存；仅对之后的新抽取生效。已抽取批次的观测值、`evidence_verified`、回测/金标准、历史证据库行都不会因开关改变；缓存命中时只看当前抽取流程是否启用复核，不会改写旧批次。

### 表结构（schema version 1，FTS5）

| 表 | 内容 |
| --- | --- |
| `documents` | 本地 PDF 文档身份：`doc_id`（PDF 字节 SHA-256）、`file_path`、大小、标题/DOI/年份、页数、抽取器版本、`text_sha256`、状态 `indexed/no_text_layer/missing_pdf/hash_changed/error`、索引时间。PDF 缺失或内容变化不会冒充原文档，保留可审计状态。 |
| `pages` | 每篇文档每页的原始文本、页宽高（当前 PDF 文本层未给尺寸时可空）和抽取版本；`pages_fts` 为 FTS5 全文索引（外部内容同步）。 |
| `evidence` | 内容寻址证据锚点：`doc_id`、页码、`kind`（observation/probe/condition/process_step/context 等）、原文归一化引文、`start_off/end_off`（针对**原始页文本**的半开区间）、匹配类型、置信度、出现次数与 `locator_json`（含归一化映射/邻页修正等定位信息）。相同证据共享一行。 |
| `observations` | 每个批次观测的快照：观测/批次/样品/文档 ID、属性、规范化值与单位、页码、锚点 `evidence_id`、原批次 `source_verified`，可按 `batch_id+observation_id` 回查。 |
| `renders` | 派生证据图像缓存登记：内容寻址 `render_id`、证据、`view`（page/crop）、`scale`、padding、bbox、渲染器版本、PNG 路径/SHA-256/宽高与渲染时间；只有实际渲染才写入。 |
| `batches` / `batch_docs` | 已索引批次的结果哈希、目录、插件版本、模型、索引时间，以及批次内文档键到 `doc_id` 的映射。批次重索引仅替换本批次快照，不破坏其它批次或共享页文本。 |

### 锚点类型与边界

- `exact`：归一化引文在页文本中完整命中（含大小写/空白/连字符等规范化）；`partial`：长引文仅前半或后半命中；`prefix`：短引文仅前缀命中；`not_found`：页文本中未命中；`page_only`：仅有页码而无引文或无可定位引文；`no_anchor`：未提供有效证据/页码。
- 引文在声称页未命中时，会在同文档相邻页重查并把定位页修正为实际命中页（记录 `page_adjusted_from`）；仅在提供原始页文本或可读取 PDF 时进行。`partial/prefix/not_found/page_only/no_anchor` 以及与原批次 `evidence_verified` 不一致的项目代表需要人工回看原文，**不等于数值错误**；精确匹配也只证明词串出现在该页，不证明其语义归属、实验有效性或数值正确。
- 扫描件/无文本层 PDF 会标记 `no_text_layer`，不做 OCR；原 PDF 或缓存页文本不可用时不会编造文本或锚点；旧批次引用证据页文本缺失时保留结构/页码并标记找不到，需人工回看。
- `clear_cache` 只删除 `renders` 登记且位于本库 `<outputDir>/evidence_views/` 下的派生 PNG，不动原 PDF、页文本、锚点、观测或批次文件。

### 渲染与工具

- `psa_evidence action=render`（或 `renderEvidence`）按 `evidenceId` 或 `batchId+observationId` 渲染整页 PNG（`view=page`）或按 `bbox_norm` 裁剪图/表区域（`view=crop`，仅 figure/table 等且 bbox 合法）；`view=auto` 对带合法 bbox 的图/表裁剪、其余整页。渲染前校验当前 PDF 字节哈希与登记文档身份一致，变化则拒绝；文件只写入 `<outputDir>/evidence_views/`，按 `render_id` 复用缓存，渲染器/尺度/bbox 纳入哈希。
- `psa_evidence` 常用动作：`status`（库是否存在、文件位置、当前开关、表计数、批次）、`overview`、`batches`、`get`（观测原文窗口/高亮）、`find`（按 DOI/标题/属性/单位/批次）、`search`（FTS5 全文检索页文本）、`verify`（单批次或全库锚点统计/待复核列表）、`index`（增量索引已完成批次，可 `force` 重建；默认扫描 `outputDir` 下所有已完成批次）、`render`、`clear_cache`。索引只读批次和 PDF，不会回写抽取结果或触发重新调用模型。

已知限制：证据库与自动复核只对提供了引文/页码的观测做定位与统计；旧批次缺少页文本、PDF 缺失/改动、无文本层或特殊字体编码可能造成 `not_found`/`page_only`/`no_text_layer`，需人工查看原 PDF。自动复核与 `psa_evidence` 不评估实验质量、不验证科学真值，也不改变任何抽取观测值。

## 已知限制

- 不识别图片型扫描件 / 不做 OCR；中文文献与专利仅尽力支持。
- 读图估值依赖视觉模型：带彩色标记的折线图有像素校准，灰度/黑白矢量图（如 Poh2014）依赖视觉读数；误差棒尚未自动恢复；柱状图、散点图、多面板图的自动识别仍在扩展。
- 表格无单位且全文无任何 `N/25 mm`、`N/m` 等写法时，剥离强度标准值留空待人工核对。
- 模型属性偶尔超出本体（记为 `other:*`，保留原值不换算）。
- PDF 文本抽取依赖 DSH profile 中的 `pdfjs-dist`。
- 探针测试条件依赖原文/图注明确报告；模型抽到的条件证据只验证文本是否命中，不保证条件的语义归属无误，用于建模前请人工核对 `probe_condition_verified` 与 `notes`。
- 统一测试条件同理：数值/单位换算与证据逐字核验是确定性的，但“哪个条件属于哪条观测”依赖模型语义与证据质量；未报告/无效/未知单位留空，不会自动补默认值，建模时可把缺失作为显式缺失处理。
- 结构化工艺步骤与配方上下文同样依赖模型的语义抽取：工艺数值列要求模型按提示词先换算到规范单位，`formulation_context` 的程序级换算只覆盖明确单值与已识别单位；范围、不等式、不可换算或未报告项保留文本/留空，不保证所有步骤都被识别或排序完全正确。证据标记只核验原文是否逐字匹配，建模前请抽查 `evidence_verified`、`notes` 与原始证据；这两张表是样品级协变量/过程特征，不是测试条件，也不改变性能主值。
- ML 切分只基于文献身份与共享结构化配方的连通分量做防泄漏，不保证各属性、基材、实验室或配方分布自动均衡，也不消除数据本身的偏倚与批次效应；旧批次缺少结构化组分或规范化 DOI 时分组能力会下降，应查看 `documents.csv` 的 `identity_method`、`recipe_fp` 与 `manifest.warnings`。
- 证据审计是确定性的词法/结构检查，不是语义真值或实验有效性判断。数字字面出现只说明引文包含该数，不说明它属于所声称的性能、条件或步骤；单位换算值、派生量和图估读数可能不在引文中逐字出现，只记告警或跳过。旧批次/缺失 PDF 且无完整审计时只能复查存储标记与结构（`stored_flags_only`/`not_rechecked`），不能当作重新核对原文。

## 开发

- 纯 ESM，来源 `index.js` + `src/*.js`（`config` / `extract` / `llm` / `pdf` / `zotero` / `ontology` / `prompts` / `figures` / `digitize` / `cache` / `probe` / `conditions` / `formulation` / `formulation_context` / `formulation_scope` / `audit` / `evidence_db` / `evidence_review` / `render_evidence` / `backtest` / `export` / `dataset` / `xlsx` / `util`），插件本身无 npm 依赖。证据库使用 Node 内置 `node:sqlite`（需 Node ≥22 且带 SQLite/FTS5 支持）；渲染依赖 DSH profile 中的 `pdfjs-dist` 与 `@napi-rs/canvas`（按需使用）。
- 语法检查：`node --check index.js` 与 `node --check src/*.js`。
- 测试入口：`npm test`（依次运行 `test/probe.test.mjs`、`test/formulation.test.mjs`、`test/formulation_normalization.test.mjs`、`test/version.test.mjs`、`test/conditions.test.mjs`、`test/context.test.mjs`、`test/dataset.test.mjs`、`test/formulation_scope.test.mjs`、`test/frontend.test.mjs`、`test/audit.test.mjs`、`test/rolling_ball.test.mjs`、`test/run_dir.test.mjs`、`test/evidence.test.mjs`；当前共 13 个测试文件、84 项）。
- 证据库与复核开关测试：`node test/evidence.test.mjs`（6 项：独立 SQLite/FTS5/外键/CHECK/schema 版本守卫；原页文本偏移与归一化映射、exact/partial/prefix/not_found/page_only/no_anchor；内容寻址证据与渲染 ID 稳定性与输入覆盖；增量批次索引、邻页修正、共享锚点、按 DOI/属性过滤、复核统计与 PDF 哈希健康缓存；`reviewEnabled` 开/关端到端抽取，验证新抽取自动入库、复核摘要持久化、关闭不建库且抽取值/evidence_verified 不变、严格布尔与后续手动索引命中缓存；真实页/bbox 裁剪 PNG 缓存、bbox/哈希守卫、缓存清理安全性）。`test/frontend.test.mjs` 额外覆盖 `GET` 暴露 `review`、`POST` 单独或合并保存 `reviewEnabled`、严格布尔校验不触达编辑器、前端开关/保存/恢复与待保存状态。
- 证据审计测试：`node test/audit.test.mjs`（覆盖：引文精确/错页/弱匹配/未命中的区分与存储标记冲突；数字字面检查与 2% 相对容差、不含图估/派生值；台账/门控与 `psa_audit` 降级行为；引用/计数/正数与探针、搭接几何错误；篡改引文进入 `review_required`；导出文件登记与旧批次兼容）。
- 配方条件范围测试：`node test/formulation_scope.test.mjs`（5 项：三项目录与规范化校验/关闭项清空字段保留标签与观测关联；提示词按范围裁剪且全开时逐字不变；GET/POST 两套范围独立校验与合并保存并保留其它配置；缓存键区分每个范围并规范化等价顺序；E2E 关闭的配方条件不进提示词/结果/导出且不复用另一范围缓存）。
- 前端与范围测试：`node test/frontend.test.mjs`（覆盖：9 项核心指标（含滚球距离/最大球号）与 3 项配方条件的两套范围校验/规范化；提示词按启用范围裁剪且全开时保持原提示词；GET 返回两套目录与当前范围；POST 可分别或同时保存两套范围，经 configEditor 合并并保留其它配置；非法输入不触达编辑器；回环/跨站防护、方法/体积限制、编辑器缺失与保存失败；`client.js` 通过 `window.__ModuleLoader__` 同时注册到 `plugins.bundle.config` 与 `sidebar.footer.action`，侧栏入口带对话框语义、紧凑卡片与关闭回焦逻辑，保存同时提交两套范围且包清单声明 `./client`；宿主通过 `webServer` 注册精确匹配的指标路由并随插件作用域释放）。
- 统一条件测试：`node test/conditions.test.mjs`（7 项：属性族映射；剥离/环形初粘/静态剪切单位换算与派生；无效值审计；跨页证据核验；1:1 投影旧批次兼容；CSV/XLSX 输出）。
- 滚球初粘测试：`node test/rolling_ball.test.mjs`（8 项：两指标注册及独立开关；滚动距离 cm/m/in/mm/µm 换算、非负校验与球号/直径不混；最大球号 No.8/8号/#8 等解析、正等级与单位校验；滚球条件四列换算/范围检查/证据核验与含糊助跑键；legacy `tack_ball` 回测兼容及距离/球号不可混配；正文/图估归一化与范围隔离；假模型端到端导出/审计/ML 数据集，核实 `test_conditions.csv`/Excel/SQLite 条件字段、`is_estimated`、稳定 UID 与关联）。
- 结构化工艺/配方上下文测试：`node test/context.test.mjs`（5 项：工艺步骤类型归一、数值、去重合并与空项丢弃；配方上下文单位换算与不可换算/范围保留文本；跨页证据核验；`assignIds` 生成 `processSteps`/`formulationContext` 行与计数；CSV/XLSX/SQLite/报告导出及旧批次空表兼容）。
- 机器学习数据集测试：`node test/dataset.test.mjs`（3 项：稳定列/稳定内容哈希 ID/重复构建；跨批次只取最新成功文献且旧值不泄漏、排除统计与图估默认保留/预测排除；按共享配方整组切分且改批次名/时间戳后 ID 与 split 不变；并覆盖 v0.7.1 工艺步骤/配方上下文长表的稳定 `step_uid`/`context_uid`、继承 `group_id`/`split`、CSV 与 schema 1.1）。
- 配方与关联测试：`node test/formulation.test.mjs`（纯函数：组分单位/用量解析、去重合并、一配方一行宽表、动态 `ingredient:` 列与 `components_json` 明细、不输出 role、别名候选与唯一匹配、短编号、四类关联状态、导出与旧批次兼容；另含假模型端到端：描述性标签对齐到已有样品并写入 alias/link_status，并验证批次/文献版本及缓存命中保留最初抽取版本）。
- 配方组分归一化测试：`node test/formulation_normalization.test.mjs`（8 项：complete 口径/原始字段保留/不改输入/幂等；不同质量体积摩尔族的组内换算；partial 多单位族分别归一与 basis 分组不混；wt%/mol%/vol%/%/ratio/phr/phm/parts 各自独立；缺量阻塞本组、负值、零合计、单组分、eq/空单位不归一且不补造缺失值；`assignIds` 写入一配方一行宽表、内嵌派生字段、`components_json` 与计数；旧批次经 `psa_export` 派生到宽表 CSV/Excel/SQLite/JSON 与报告；`psa_dataset` schema 1.2 旧批次在内存派生而原文件逐字节不变、UID 与 split 与带存储字段的新批次一致）。
- 抽取时间目录测试：`node test/run_dir.test.mjs`（3 项：本地时间目录命名、同秒冲突追加 `-2` 与 `docs/` 建目录；`psa_extract` 每次新建目录且相同逻辑 `batchId` 不复用旧目录、`psa_status` 能按逻辑 ID 定位；逻辑 ID、时间目录名、绝对路径、`latest` 与旧版 `<batchId>/` 目录解析，及 `psa_status`/`psa_export` 文件名与路径、`psa_dataset` 批次筛选回归）。
- 探针条件测试：`node test/probe.test.mjs`，覆盖单位/形状、平头圆柱派生与报告值优先、负值/缺值审计、温度回退、证据核验、去重、正文与读图归一化、ID 关联及 CSV/SQLite/XLSX/旧批次兼容导出；并用内置的最小 PDF 与假模型完成一次冷抽取、条件关联/核验、CSV 回读及缓存命中重导出的端到端回归。
- 版本标注测试：`node test/version.test.mjs`，覆盖版本号单一来源、批次版本与文献原始版本分离、CSV/JSON/报告/XLSX/SQLite 落盘，以及旧批次重导时不伪造版本号。
- 修改后在插件管理中禁用/启用一次以重载。
- 回测 CLI：`node src/backtest.js <batchDir|latest> <groundTruthDir> [--all] [--rel 0.02]`（可用环境变量 `PSA_GROUND_TRUTH_DIR`、`PSA_OUTPUT_DIR`）。

## 许可

MIT（见 [LICENSE](LICENSE)）。
