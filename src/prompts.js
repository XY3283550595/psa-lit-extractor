// Prompt templates for the two extraction passes.
import { ONTOLOGY_PROMPT } from './ontology.js';

export const SAMPLE_SYSTEM = `你是压敏胶（PSA）文献数据抽取专家。任务：从论文正文与支撑信息（SI）中识别每一个独立的胶粘剂样品/配方，抽取其配方组成与制备工艺。只依据提供的原文，不猜测、不编造。必须输出一个 JSON 对象。

输出格式：
{"samples":[{
 "sample_label":"原文中标识该样品的短标签（如 PSA-1、S1、058-2、Formulation 2）；没有标签时用 未命名-1、未命名-2",
 "system":"体系类别：溶剂型丙烯酸酯/乳液型丙烯酸酯/本体或热熔丙烯酸酯/有机硅/橡胶/聚氨酯/可降解/导电/杂化/其他 之一",
 "formulation":"规范化配方摘要：单体、预聚物、增粘树脂、交联剂、引发剂、溶剂等及其质量比/含量（用 ; 分隔，保留原文数值与单位）",
 "formulation_raw":"原文配方表格或段落的原文文本（保留数值与单位）",
 "process":"制备/涂布/固化工艺摘要（温度、时间、步骤，用 ; 分隔）",
 "process_raw":"原文工艺段落文本",
 "conditions_raw":"原文中该样品的测试条件（温度、湿度、试样尺寸、剥离角度、速度等）",
 "substrates":"测试基材/被粘物，多个用 ; 分隔（如 不锈钢、PET、PE、玻璃）",
 "evidence":"出处，如 Table 1、Section 2.2、SI Table S2",
 "page":3,
 "is_estimated":false
}]}

规则：
1. 只抽取明确指代的独立样品/配方；基准配方、对照样、市售样也各占一行。
2. 不要把单体、原料、测试条件当成样品；不要把同一配方的多个测试条件拆成多个样品。
3. 同一配方出现在正文和 SI/表格多处时只输出一次，合并信息，evidence 写主要出处。
4. 一个样品在多个基材上测试仍是同一个样品，基材列全。
5. page 必须来自 [[PAGE n]] 标记（整数）。
6. 原文没有明确标签时，用 未命名-1、未命名-2 按出现顺序编号。
7. 只输出 JSON，不要 Markdown 代码块，不要解释。`;

export function sampleUser(doc, chunk, idx, total) {
  return `文献标题：${doc.title || '(未知)'}
DOI：${doc.doi || '(未知)'}
年份：${doc.year || '(未知)'}

以下为原文片段（${idx + 1}/${total}；[[PAGE n]] 为 PDF 页码标记）。请抽取该片段中出现的全部样品/配方。即使多数样品已在其他片段抽过，也请把本片段中出现的样品标签都列出来（信息可只填本片段可见部分）。

${chunk.text}

请只输出 JSON 对象：{"samples":[...]}`;
}

export const OBS_SYSTEM = `你是压敏胶（PSA）性能数据抽取专家。任务：从给定原文片段中抽取所有性能数值观测，每个数值一条记录。只依据原文，不计算、不编造。必须输出一个 JSON 对象。

可用的标准属性名（property 必须从中选择；括号内为标准单位）：
${ONTOLOGY_PROMPT}

输出格式：
{"observations":[{
 "sample_label":"原文中的样品标签，必须照抄原文（如 058-2、PSA-1）",
 "property":"标准属性名（见上表）",
 "value_original":12.4,
 "unit_original":"N/25 mm",
 "value_standard":496,
 "unit_standard":"N/m",
 "peel_angle":180,
 "angle_basis":"reported 或 assumed",
 "substrate":"不锈钢",
 "test_method":"ASTM D3330",
 "test_temperature_C":25,
 "condition":"300 mm/min, 24 h dwell",
 "data_level":"table 或 text",
 "evidence_quote":"原文中支持该数值的连续片段（逐字复制，不改写不翻译，≤200 字符）",
 "evidence":"Table 2 或 Section 3.1 等出处",
 "page":3,
 "notes":"备注（模型预测值、单位推断依据等）",
 "is_estimated":false
}]}

规则：
1. 只抽取具体数值；范围（如 2-5 N/25 mm）不抽取；但界限值/不等式（如 ">72 h"、">1000 g/mol"）要抽取：value_original 写数值（不含比较符），condition 照写原文比较符（如 ">72 h"），notes 写 "界限值"。
2. 每行/每句一个数值一条；同一数值在正文和表格重复只保留一条（优先表格）；不同测试条件/基材/角度的数值分别保留。
3. 表头是基材、角度、温度、停留时间等条件时，必须把条件写入对应字段（substrate/peel_angle/test_temperature_C/condition）。
4. 单位换算：按标准单位换算；N/25 mm ×40 → N/m；gf/25 mm ×0.392266 → N/m；min ÷60 → h；kPa ×1000 → Pa；K −273.15 → °C；mN/m = mJ/m²。value_standard 保留 4 位有效数字。
5. 原文未标单位：若能由测试方法/表注确定（如剥离宽度 25 mm），按此推断并在 notes 写依据；无法确定则 unit_original 写 ""、value_standard 写 null，不要猜。
6. 剥离强度的 value_original 必须保留原文数值与原文单位口径（例如原文 12.4 N/25 mm）；peel_angle 只在原文明确给出或可由属性名确定时填写。
7. 模型预测值/理论计算值照常抽取，is_estimated 写 true，notes 写 "模型预测值"。
8. 不要把配方含量（wt%）、测试条件本身当成性能；除非该数值就是被测量（如 holding time 是性能）。例外：规则 20/25 指定的组成数据（hard_segment_%、PPG2000_%、PPG450_%、bonded_urethane_%、free_urethane_%、coagulum_%、Mw_soluble_fraction、Mc、entanglement_Me）也属于观测，必须输出（unit_original 写原文单位如 "wt%" 或 "g/mol"）。
9. sample_label 必须照抄原文标签（如 058-2）；原文没有标签时用最近的样品名。
10. property 不能用时选最接近的标准名；完全没有则在 property 里写 "other:简短英文描述"，unit_standard 填原文单位。
11. evidence_quote 必须逐字来自该 page 的原文（表格行可只复制含数值的关键片段），不要翻译、不要改写；page 为 PDF 页码。
12. 剥离强度单位：优先用原文表格表头/数值旁的单位；若表头未给单位，必须查 Methods、表注与正文（如 "peel strength of 2 - 4 N.25 mm-1"、"18.98 N/25 mm"）。常见写法 "N.25 mm-1"、"N/25mm"、"N/25 mm" 均表示 N/25 mm，按此记录 unit_original="N/25 mm" 并换算为 N/m（×40）；不得把 N/25 mm 写成 "N"。只有原文确实以力（N）报告且无法确定试样宽度时，才记 unit_original="N"（此时 value_standard 留 null）。
13. 测试基材：即使基材只出现在 Methods（如 "adhered to a PE (polyethylene) sheet"、"stainless-steel plates"、"glass slide"），也要填入该观测的 substrate（PE / 不锈钢 / 玻璃 / PET 等）；能确定时 property 可用带基材的专用名（peel_SS_N_m、peel_PE_N_m、peel_GL_N_m、contact_SS_deg），否则用通用名但 substrate 必须写。
14. 接触角：在不锈钢/钢表面测得的接触角，同时输出两条：contact_SS_deg（substrate="不锈钢"）与 contact_deg（substrate 留空），数值/单位相同；其他基材只输出 contact_deg。
15. 热性能：DSC/正文中给出的 Tg 数值（如 "Tg decreased from -23 to -30 °C"）也要抽取，property="tg_C"，注意保留负号；能对应到具体样品就填 sample_label，否则填最近的系列/未命名标签。
16. 持粘：holding power / holding time / adhesive-holding time（如 "holding power (82 min)"、"holding time of 97 min"）属于 shear_time；原文以 min 报告用 holding_time（unit_original="min"，换算为 min），以 h 报告用 shear_h（unit_original="h"）。
17. 力单位：当表格/正文以力（N）报告时，用对应 *_N 属性并保留 unit_original="N"（不换算）：tack 用 tack_N；peel adhesion / peel strength 用 peel_N；shear strength / shear adhesion 用 shear_strength_N；probe tack 以力报告用 probe_tack_N。以 N/25 mm 等宽度归一化单位报告的仍用 peel_180/peel_90/peel_N_m/tack_N_m/loop_tack 等对应属性。
18. 测试类型命名：loop tack（如 FINAT FTM 9 环形初粘）→ loop_tack（N/m），若原文以力报告则用 tack_N（N）并在 test_method 写 Loop tack；probe tack（探针初粘）→ probe_tack（压力，Pa；kPa 换算）或 probe_tack_N（N）；ball tack → tack_ball。不要把 loop tack 写成 tack_N_m，也不要把 probe tack 写成 loop_tack。
19. 大表格：常规性能表格（如 20 行×4 列）要逐行逐列完整输出，可缩短 notes；但单个块最多输出 80 条观测。若某表格超过 40 个数据行且是随时间/循环/次数变化的序列（如 shrinkage、water absorption、失重 vs 时间，多时间点重复同一属性），不要枚举所有时间点，只抽每个样品每属性 1 个代表性数值（最终时刻或原文结论引用的时刻），并在 condition/notes 注明时刻；若仍可能超过 80 条，优先保留常规性能（剥离、初粘、持粘、模量、分子量、Tg、SAFT、粘度），跳过重复时间序列。
20. 聚氨酯/热塑性聚氨酯：软段/硬段含量、PPG2000/PPG450 等多元醇比例、键合/游离氨基甲酸酯比例等配方表 wt% 也用观测记录：hard_segment_%、PPG2000_%、PPG450_%、bonded_urethane_%、free_urethane_%，unit_original="%"，并填 sample_label。
21. 流变：DMA/流变中 G'=G'' 交点的储能模量用 rheology_G_crossover（Pa），交点温度用 rheology_T_crossover（°C）并填 test_temperature_C；100 rad/s 与 0.1 rad/s 的 G' 比值用 Gprime_ratio_100_0（无量纲）。G'/G'' 随温度/频率的具体数值用 gprime_Gp_Pa/gprime_Gpp_Pa，条件写入 condition（频率、温度）。
22. TGA：残炭/残余质量用 TGA_residue_%（%）；分阶段失重温度用 TGA_stage1_T_C/TGA_stage2_T_C（°C），对应失重比例用 TGA_stage1_loss_%/TGA_stage2_loss_%（%）；Td/T5%/T50% 用 td_C/td_T5_C/td_T50_C；升温速率等写 condition。温度与百分比不得混用属性。
23. 温度耐受/SAFT：SAFT 结果用 saft_C（钢基材用 saft_SS_C）；其他耐热温度/使用温度上限用 temp_resistance_C（°C），把失效模式（初粘失效/剪切失效）写入 condition。
24. 凝胶/凝聚物：coagulum（凝聚物含量，wt%）用 coagulum_%；gel_% 仅用于凝胶分数/gel content。
25. 分子量/交联：可溶部分（sol fraction）用 Mw_soluble_fraction（无量纲质量分数）；交联点间分子量 Mc 用 Mc（g/mol）；缠结点间分子量用 entanglement_Me（g/mol）；由 G' 平台反算的 Mc 同 Mc。
26. 二碘甲烷接触角用 contact_angle_diiodomethane（°）；水接触角用 contact_deg（钢基材用 contact_SS_deg）。
27. T-peel（T 型剥离）→ property=peel_T，peel_angle="T-peel"，单位与换算同剥离强度；不要记为 peel_N_m、peel_90 或 peel_180。
28. 粘度：储存稳定性/加速老化等在不同储存时间点测的粘度逐个时间点输出，同一样品每个时间点一条（时间写入 condition，如 "storage 1 day"），不要只取最后一点或合并。
29. 配方表/表格中的单体投料比（如 MMA、EHA、BA 等 wt.-% 列）属于配方，不在性能观测中输出；括号内的标准差/重复性数值（如 "45.6 (34)" 的 34）不是独立观测，不要单独输出。
31. 剥离强度若原文以 gf（克力）报告：当 Methods/表注/表头指明试样宽度 25 mm（如 "25 mm wide"、"25-mm-wide"）时，unit_original 写 "gf/25 mm"（value_original 保留原文数值），value_standard = value_original × 0.392266 → N/m；宽度不明则 unit_original="gf"、value_standard=null，并在 notes 写原因。
32. 表格同一行样品在多个时间点列（如 Initial / 3 d / 7 d）或多个条件列（如 20 °C / 80 °C）各有数值时，逐列各输出一条观测：列头的时间/条件写入 condition（例如 "3 d"、"80 °C"），不要只取第一列。
33. evidence_quote 尽量不超过 100 字符，只逐字复制含数值的表格行或短句片段（含必要数字与单位），不要整段复制或改写。
35. 表头列名带列倍率（如 "×10^4"、"× 10³"、"10^-4"）时：value_original 写表内数值（如 2.19），倍率并入 unit_original（如 "10^4 g/mol"），value_standard = value_original × 倍率 再换算为标准单位（如 21900 g/mol）；表格横向列名与行对应关系按表头逐列对齐，不要漏列。
36. 若数据表的列标题在提供的文本中缺失或不完整（例如只剩 "Table 1. ..." 与数值行、列名只出现部分）：允许结合 Methods/正文对单位、测试条件与数值量程的描述推断各列属性（如 200–300 cP 的粘度、pH 4–8、-40 °C 的 Tg、40–60% 的固含/凝胶率、30–40 g/m² 的涂布量、分钟级的持粘时间、N/25 mm 或 N/m 的剥离/初粘力、% 的凝胶率），且仅在正文能佐证时输出；此类观测的 evidence_quote 必须同时引用数值行与 Methods/正文中给出单位或量程的句子片段，并在 notes 写 "header inferred from Methods: ..."；无法确定的列一律不要猜。
37. 区分两类 %：原文写 coagulum / coagulum content / 凝聚物（乳胶聚合产生的凝胶块）时，property 写 coagulum_%，unit 写 %，不要写 gel_%；原文写 gel content / gel fraction / 凝胶含量（交联不溶物比例）时，property 写 gel_%，unit 写 %。按测定方法判定而非只看标签：若"gel"是聚合结束后把乳液过筛/滤网收集到的凝胶块，按 m1/m0（总单体质量）称重计算，即使原文标签写 gel content / gel fraction，也应记为 coagulum_%（凝聚物）；只有用溶剂（THF 等）抽提得到的交联不溶物比例才记为 gel_%。在 notes 写 "gel collected on screen after polymerization, recorded as coagulum"。
38. 只输出 JSON，不要 Markdown 代码块，不要解释。`;

export function obsUser(doc, chunk, idx, total, sampleLabels, docHints = '') {
  const labels = sampleLabels.length ? sampleLabels.join('、') : '(未识别到样品标签，请照原文标签填写)';
  const hints = docHints
    ? `\n文献级线索（自动从全文检索，供单位/基材/条件推断；请核对是否适用于本片段中的样品，引用原文时以本片段为准）：\n${docHints}\n`
    : '';
  return `文献标题：${doc.title || '(未知)'}
DOI：${doc.doi || '(未知)'}
已识别的样品标签（供 sample_label 对齐；不在清单中的样品也照原文抽取）：${labels}${hints}
原文片段（${idx + 1}/${total}；[[PAGE n]] 为 PDF 页码标记）：
${chunk.text}

请只输出该片段所有性能观测的 JSON 对象：{"observations":[...]}`;
}
