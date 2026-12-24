# psa-lit-extractor

DeepSeek Harness（DSH）插件：从压敏胶（PSA）文献 PDF 中抽取**样品配方/工艺**与**性能数值观测**，每个数值附原文证据句与页码，输出独立的批次表（CSV / Excel / JSON / SQLite），并可按已有金标准库回测命中率。不修改 Zotero、现有数据库或金标准文件。

- 支持英文期刊正文与支撑信息（SI）文本型 PDF；扫描件/图片型 PDF 标记为 `skipped`（v1 不做 OCR）。
- 直接读取**本地已下载的 PDF**：单个文件、多个文件，或整个文件夹（递归扫描）。
- 也可从本机 **Zotero 库**（`zotero.sqlite` + `storage/` 附件）发现文献。
- 单元格级溯源：`page`、`evidence`（原文证据句）、`unit_original`、`conversion_formula`、`evidence_verified` 等。
- 指标归一化：名称映射到 60 项压敏胶指标本体，单位换算为规范单位并记录换算公式。
- 模型调用：内置 DeepSeek API（OpenAI 兼容），带重试；输出被截断或 JSON 非法时自动把文本块对半拆分重试；无 API Key 时可改用当前对话模型（`llmBackend=auto`）。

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
| `psa_extract` | 抽取一批文献到独立批次。`paths` 支持 PDF 文件或文件夹；`dirs` 支持要递归扫描的文件夹；或 `source=auto|zotero|pdf_dir` 自动发现，可按 `doi`/`tag`/`limit` 过滤。可选 `docConcurrency`（文献并发）、`cache`（是否用缓存）、`figures`（是否读图）。`wait=false` 后台运行 |
| `psa_status` | 查看批次进度/结果；`batch=latest` 看最近批次；只传 `outputDir` 时列出批次 |
| `psa_backtest` | 按金标准 DOI + 指标族 + 单位 + 剥离角/基材 + 探针测试类型 + 数值容差（默认 2%/0.01）一对一贪心匹配，输出命中率、未命中清单与报告 |
| `psa_export` | 从 `result.json` 重新生成 CSV / Excel / JSON / SQLite / 报告 |
| `psa_schema` | 查看字段说明、60 个指标本体及其规范单位、匹配规则 |

典型流程：`psa_library` → `psa_extract`（长任务加 `wait=false`，再 `psa_status` 轮询）→ 需要时 `psa_backtest`。

### 直接用本地下载好的 PDF（不需要 Zotero）

- 单个/多个 PDF：`psa_extract({ paths: ["D:/paper.pdf", "D:/下载/另一篇.pdf"] })`
- 整个文件夹（递归扫描子目录，最多 6 层）：`psa_extract({ dirs: ["C:/Users/me/Downloads"] })`，或直接把文件夹放进 `paths`
- 只要传了 `paths` 或 `dirs`，就不再扫描 Zotero / `pdfDir`；DOI、年份、标题由 PDF 文本层（前两页）自动识别，识别不到 DOI 时用文件名当标识。也可配合 `tag`/`doi` 关键词与 `limit` 过滤（例如 `dirs:["D:/下载"], tag:"26751", limit:1`）。
- 扫描件/无文字层 PDF 会标记为 `skipped`。

## 输出（每个批次一个目录 `psa_extract_out/<batchId>/`）

- `PSA_<batch>_样品配方主表.csv`
- `PSA_<batch>_性能观测主表.csv`
- `PSA_<batch>_文献清单.csv`
- `PSA_<batch>.xlsx`（三个工作表）
- `PSA_<batch>.json` / `PSA_<batch>.sqlite`（表 `samples` / `observations` / `documents`）
- `result.json`（完整结果，含错题记录）、`report.md`、`docs/<doc>.json`
- 回测后：`backtest_report.json` / `.md`、`backtest_matches.csv`

字段沿用《样品配方主表》《性能观测主表》主键与数值列，并扩展 `evidence`、`page`、`unit_original`、`value_original`、`conversion_formula`、`si_status`、`data_level`、`sample_role` 等溯源列。

## 工作方式

1. 发现文献：显式 `paths` / `dirs` 本地输入；否则 Zotero（读 `zotero.sqlite` 的条目、DOI、年份、`storage/<key>/*.pdf` 附件，只读打开数据库）→ 回退扫描 `pdfDir`。
2. 解析 PDF（pdf.js 文本层；无文字层扫描件标为 `skipped`）。
3. Pass A 抽样品/配方/工艺（长文按页分块）；Pass B 抽性能观测（按页分块，约 7000 字符）。分块前默认跳过参考文献、致谢等文末内容（`skipBackMatter`）。模型输出被 max-tokens 截断或 JSON 非法时，自动把该块对半拆分重试（最多 6 层；单页大表按行拆并自动带上表头）。被截断的半截 JSON 不会被静默当作完整结果。
   - 每个观测分块都会附带一段**全文线索**（从全文检索的剥离强度单位、基材、接触角、Tg、持粘与剥离角度句子），解决“表格里没写单位/基材、Methods 里才写 N/25 mm 或 PE sheet”的跨页信息缺失。
   - 表格未标单位（或只写 N）的剥离强度，若全文出现 `N/25 mm` / `N.25 mm-1` 写法，则按 N/25 mm 推断并换算为 N/m（×40），在 notes 标注推断依据；无法推断时标准值留空。
   - 不锈钢基材接触角同时保留 `contact_SS_deg`（substrate=不锈钢）与通用 `contact_deg` 两条记录（notes 标注派生）。
4. 读图估值（默认启用，可 `figures=false` 关闭）：识别带图注的 Figure，按页面矢量/位图区块裁剪出图区（含坐标轴、刻度、图例与图注），高分辨率渲染后交给视觉模型逐系列、逐点读值；同一页的多张图默认合并为一次请求（`figureBatch`），按顺序标注“第 k 张 = Figure X”。按坐标轴标注处理 `×10⁻ᵏ` 类倍率，刻度数字缺失时不猜值；生成 `is_estimated=1` 的观测。
   - 视觉读数之后做**像素数字化校准**（`src/digitize.js`）：检测灰色水平网格线并依据模型给出的 `y_min/y_max/y_step` 标定数值轴，按色相聚类彩色标记、按 x 位置取点，与模型读数偏差过大的点不覆盖；灰度/矢量折线图或无法可靠识别时保留模型读数。
   - 系列名折叠进样品（`sample_label` 为系列名，filler 等条件写入 `condition`），TGA/热重等曲线不作为性能数据点。
5. 归一化：指标名映射到 60 项本体、单位换算成规范单位、记录换算公式；证据句回查原文并给出匹配位置与页码；同一样品去重。回测时同量纲单位（如 min ↔ h）会先换算再比较数值。
6. 写独立批次文件（不改 Zotero、不改现有数据库/金标准）。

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

## 已知限制

- 不识别图片型扫描件 / 不做 OCR；中文文献与专利仅尽力支持。
- 读图估值依赖视觉模型：带彩色标记的折线图有像素校准，灰度/黑白矢量图（如 Poh2014）依赖视觉读数；误差棒尚未自动恢复；柱状图、散点图、多面板图的自动识别仍在扩展。
- 表格无单位且全文无任何 `N/25 mm`、`N/m` 等写法时，剥离强度标准值留空待人工核对。
- 模型属性偶尔超出本体（记为 `other:*`，保留原值不换算）。
- PDF 文本抽取依赖 DSH profile 中的 `pdfjs-dist`。

## 开发

- 纯 ESM，来源 `index.js` + `src/*.js`（`config` / `extract` / `llm` / `pdf` / `zotero` / `ontology` / `prompts` / `figures` / `digitize` / `cache` / `backtest` / `export` / `xlsx` / `util`），插件本身无 npm 依赖。
- 语法检查：`node --check index.js` 与 `node --check src/*.js`。
- 修改后在插件管理中禁用/启用一次以重载。
- 回测 CLI：`node src/backtest.js <batchDir|latest> <groundTruthDir> [--all] [--rel 0.02]`（可用环境变量 `PSA_GROUND_TRUTH_DIR`、`PSA_OUTPUT_DIR`）。

## 许可

MIT（见 [LICENSE](LICENSE)）。
