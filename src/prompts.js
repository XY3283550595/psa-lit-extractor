// Prompt templates for the two extraction passes.
import { ONTOLOGY_PROMPT, ontologyPromptFor } from './ontology.js';
import { normalizeEnabledMetrics, isAllMetrics } from './metrics.js';
import {
  normalizeEnabledFormulationAspects, isAllFormulationAspects,
} from './formulation_scope.js';

export const SAMPLE_SYSTEM = `你是压敏胶（PSA）文献数据抽取专家。任务：从论文正文与支撑信息（SI）中识别每一个独立的胶粘剂样品/配方，抽取其配方组成与制备工艺。只依据提供的原文，不猜测、不编造。必须输出一个 JSON 对象。

输出格式：
{"samples":[{
 "sample_label":"原文中标识该样品的短标签（如 PSA-1、S1、058-2、Formulation 2）；没有标签时用 未命名-1、未命名-2",
 "system":"体系类别：溶剂型丙烯酸酯/乳液型丙烯酸酯/本体或热熔丙烯酸酯/有机硅/橡胶/聚氨酯/可降解/导电/杂化/其他 之一",
 "formulation":"规范化配方摘要：单体、预聚物、增粘树脂、交联剂、引发剂、溶剂等及其质量比/含量（用 ; 分隔，保留原文数值与单位）",
 "components":[{"name":"BA","role":"monomer","amount":"115.06","unit":"g","basis":"","note":""},{"name":"AA","role":"monomer","amount":"4.53","unit":"g","basis":"","note":""},{"name":"AIBN","role":"initiator","amount":"0.5","unit":"wt%","basis":"total monomer","note":""}],
 "process_steps":[{"step_type":"polymerization","operation":"单体与引发剂混合后升温聚合","temperature_C":75,"time_s":14400,"heating_rate_C_min":null,"pressure_kPa":null,"relative_humidity_pct":null,"uv_dose_mJ_cm2":null,"uv_wavelength_nm":null,"coating_speed_m_min":null,"coating_thickness_um":null,"atmosphere":"N2","evidence":"原文中描述该步骤的逐字摘录","page":3,"notes":""}],
 "formulation_context":[{"property":"solids_content","value":"40","unit":"wt%","basis":"total formulation","evidence":"原文中报告该配方状态的逐字摘录","page":3,"notes":""}],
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
7. components 必须是数组（没有明确配方组分时写 []），只抽取原文明确列出的配方组分，不要把测试条件、性能数值、样品名或泛泛的“丙烯酸胶”当成组分，也不要仅把它们写在 formulation 里。每个组分一项，按原文出现顺序。
8. name 用原文最短可识别的化学名/原料代号（如 BA、AA、HDI、XL-353、lignin、PCE），保留原代号；role 只能取 monomer（单体）、polymer（预聚物/聚合物/低聚物/多元醇/基体树脂）、tackifier（增粘树脂）、plasticizer（增塑剂）、crosslinker（交联剂/固化剂）、initiator（引发剂）、catalyst（催化剂）、surfactant（表面活性剂/乳化剂）、solvent（溶剂/水）、additive（填料、增强剂、稳定剂、链转移剂等助剂）、other、unknown 之一。
9. amount 写原文用量表达式：单一明确数值只写数字（如 "115.06"），不要带单位、不要四舍五入或自行换算；范围写原文表达式（如 "2–3"），未报告写 ""。unit 只写用量单位（如 g、wt%、mol%、phr、phm、ratio、parts）；basis 写计量基准（如 total formulation、total monomer、dry polymer），没有明确基准可留空；note 可写加入阶段、作用或范围/比值说明。原文只给组分比例（如 BA:AA = 4:1）时，分别把比例中对应数值写入各组分 amount，unit 写 ratio，basis 写原比例（如 BA:AA）。
10. 同一种原料多次加入或承担不同作用时，按原文分别列出并在 note 区分阶段；配方是乳液/溶液时，明确列出的水、溶剂、乳化剂、引发剂也要列入。仅给商品名/通用名称且无组成时，只列该明确命名的商品/树脂本身，不猜其化学成分。商业胶带或完全未披露配方时 components 写 []。
11. sample_label 用原文中最短、稳定的样品代号（如 A1、PSA-1、058-2）；不要把剂量、温度、工艺或性能描述拼进标签，这些信息写进 conditions_raw 或 process。同一配方多处出现保持同一标签。
12. process_steps 必须是数组（原文没有明确工艺步骤时写 []）。按实际先后顺序列出该样品的聚合/混合/中和/乳化/涂布/干燥/固化/熟化/后处理等关键步骤，一步一个对象；不要把不同温度/时间的多个阶段合并成一步，也不要编造原文未写的步骤。step_type 只能取 polymerization、mixing、neutralization、emulsification、coating、drying、curing、aging、post_treatment、other、unknown 之一。operation 用简短文字写该步在做什么；atmosphere 只写原文明确给出的气氛（如 N2、air、vacuum），未报告留空。
13. process_steps 的数值字段只在该步骤原文明确报告时填写，否则写 null，不套默认值、不由性能/测试条件猜测。单位固定为：temperature_C（°C）、time_s（秒）、heating_rate_C_min（°C/min）、pressure_kPa（kPa）、relative_humidity_pct（%）、uv_dose_mJ_cm2（mJ/cm²）、uv_wavelength_nm（nm）、coating_speed_m_min（m/min）、coating_thickness_um（µm）；原文用其他单位时精确换算后填数值，否则写 null 并可在 notes 保留原文表述。每步必须有 evidence（从所给原文逐字摘录的该步骤证据，不改写、不拼接）和 page（[[PAGE n]] 中的整数页码）；无法给出原文证据就不要输出该步骤。
14. formulation_context 必须是数组（没有明确配方状态/特性时写 []）。只记录该样品原文明确报告的配方状态或特性（如固含量、粘度、pH、外观、密度、混配比、中和度、分子量、酸值、羟值、Tg），不要重复组分用量、工艺步骤或测试条件。property 只能取 solids_content、viscosity、ph、appearance、density、mixing_ratio、neutralization_degree、molecular_weight、acid_value、hydroxyl_value、glass_transition_temperature_C、other 之一；每种状态每个条件一行，value 写原文的简明数值或文字（不写范围猜测的单值），unit 写规范单位：solids_content → wt%、viscosity → mPa·s、density → g/cm3、neutralization_degree → %、molecular_weight → g/mol、acid_value / hydroxyl_value → mg KOH/g、glass_transition_temperature_C → °C；ph、appearance、mixing_ratio 的 unit 留空。原文用其他单位时精确换算为上述规范单位，否则该条不要填数值；basis 写计量/测量条件（如 dry basis、25 °C），没有明确依据可留空；不确定该归入哪个 property 时用 other 并在 notes 说明。每条必须有 evidence（逐字摘录原文）和 page（整数页码）；没有原文证据就不要输出。
15. 只输出 JSON，不要 Markdown 代码块，不要解释。`;

export function sampleUser(doc, chunk, idx, total) {
  return `文献标题：${doc.title || '(未知)'}
DOI：${doc.doi || '(未知)'}
年份：${doc.year || '(未知)'}

以下为原文片段（${idx + 1}/${total}；[[PAGE n]] 为 PDF 页码标记）。请抽取该片段中出现的全部样品/配方。即使多数样品已在其他片段抽过，也请把本片段中出现的样品标签都列出来（信息可只填本片段可见部分）。

${chunk.text}

请只输出 JSON 对象：{"samples":[...]}`;
}

const SAMPLE_BASE_PROMPT = `你是压敏胶（PSA）文献数据抽取专家。任务：从论文正文与支撑信息（SI）中识别每一个独立的胶粘剂样品/配方，只抽取本次启用的字段。只依据提供的原文，不猜测、不编造。必须输出一个 JSON 对象。

【本次启用的抽取范围】
{{SCOPE}}
只输出下面格式中列出的字段；未列出的配方/工艺字段不要输出，即使输出也会被程序清空。关闭配方条件不影响识别样品标签：样品标签、体系类别、测试条件原文、测试基材仍是性能对齐的关键信息，必须尽量完整。

【输出格式】
{"samples":[{
 "sample_label":"原文中标识该样品的短标签（如 PSA-1、S1、Formulation 2）；没有标签时用 未命名-1、未命名-2",
 "system":"体系类别：溶剂型丙烯酸酯/乳液型丙烯酸酯/本体或热熔丙烯酸酯/有机硅/橡胶/聚氨酯/可降解/导电/杂化/其他 之一",
{{FIELDS}}
 "conditions_raw":"原文中该样品的测试条件（温度、湿度、试样尺寸、剥离角度、速度等）",
 "substrates":"测试基材/被粘物，多个用 ; 分隔（如 不锈钢、PET、PE、玻璃）",
 "evidence":"出处，如 Table 1、Section 2.2、SI Table S2",
 "page":3,
 "is_estimated":false
}]}

【共同规则】
1. 只抽取明确指代的独立样品/配方；基准配方、对照样、市售样也各占一行。不要把原料或测试条件当成样品，同一配方的多个测试条件不拆分。
2. 同一配方出现在正文与 SI/表格多处时只输出一次并合并信息；一个样品在多个基材上测试仍是同一个样品。
3. sample_label 用原文最短、稳定的代号（如 A1、PSA-1、058-2），不要把剂量、温度、工艺或性能描述拼进标签；这些信息写入对应的已启用字段或 conditions_raw。没有明确标签时用 未命名-1、未命名-2。
4. page 必须是 [[PAGE n]] 标记中的整数页码；只摘录所给原文，不猜测、不补造。
5. 只输出 JSON，不要 Markdown 代码块，不要解释。`;

const SAMPLE_COMPONENT_PROMPT = `【配方组分（已启用）】
输出字段还必须包含：
 "formulation":"规范化配方摘要：单体、预聚物、增粘树脂、交联剂、引发剂、溶剂等及其质量比/含量（用 ; 分隔，保留原文数值与单位）",
 "components":[{"name":"BA","role":"monomer","amount":"115.06","unit":"g","basis":"","note":""}],
 "formulation_raw":"原文配方表格或段落的原文文本（保留数值与单位）",
规则：
- components 必须是数组，只抽取原文明确列出的配方组分，按原文出现顺序；没有明确组分时写 []，不要把测试条件、性能数值、样品名或泛泛的“丙烯酸胶”当成组分。
- name 用原文最短可识别的化学名/原料代号并保留原代号（如 BA、AA、HDI、XL-353、lignin、PCE）。
- role 只能取 monomer、polymer、tackifier、plasticizer、crosslinker、initiator、catalyst、surfactant、solvent、additive、other、unknown 之一。
- amount 写原文用量表达式：单一明确数值只写数字（如 "115.06"），不带单位、不四舍五入或自行换算；范围写原文表达式（如 "2–3"），未报告写 ""。unit 写用量单位（如 g、wt%、mol%、phr、ratio、parts）；basis 写计量基准（如 total formulation、total monomer、dry polymer），无明确基准留空；note 写加入阶段、作用或范围/比值说明。原文只给比例（如 BA:AA = 4:1）时，分别把对应数值写入 amount，unit 写 ratio，basis 写原比例。
- 同一种原料多次加入或承担不同作用时按原文分别列出，并在 note 区分阶段；乳液/溶液中明确列出的水、溶剂、乳化剂、引发剂也要列入。仅给商品名/通用名且无组成时，只列该明确命名的商品/树脂本身，不猜化学成分；商业胶带或完全未披露配方时 components 写 []。`;

const SAMPLE_PROCESS_PROMPT = `【工艺步骤（已启用）】
输出字段还必须包含：
 "process":"制备/涂布/固化工艺摘要（温度、时间、步骤，用 ; 分隔）",
 "process_steps":[{"step_type":"polymerization","operation":"单体与引发剂混合后升温聚合","temperature_C":75,"time_s":14400,"heating_rate_C_min":null,"pressure_kPa":null,"relative_humidity_pct":null,"uv_dose_mJ_cm2":null,"uv_wavelength_nm":null,"coating_speed_m_min":null,"coating_thickness_um":null,"atmosphere":"N2","evidence":"原文中描述该步骤的逐字摘录","page":3,"notes":""}],
 "process_raw":"原文工艺段落文本",
规则：
- process_steps 必须是数组；没有明确工艺步骤时写 []。按实际先后顺序列出该样品的聚合/混合/中和/乳化/涂布/干燥/固化/熟化/后处理等关键步骤，一步一个对象；不同温度/时间的多个阶段不要合并，也不要编造未写的步骤。
- step_type 只能取 polymerization、mixing、neutralization、emulsification、coating、drying、curing、aging、post_treatment、other、unknown 之一。operation 用简短文字写该步在做什么；atmosphere 只写原文明确给出的气氛，未报告留空。
- 每个数值字段只在该步骤原文明确报告时填写，否则写 null，不套默认值、不由性能或测试条件猜测。固定单位：temperature_C（°C）、time_s（秒）、heating_rate_C_min（°C/min）、pressure_kPa（kPa）、relative_humidity_pct（%）、uv_dose_mJ_cm2（mJ/cm²）、uv_wavelength_nm（nm）、coating_speed_m_min（m/min）、coating_thickness_um（µm）；原文用其他单位时精确换算后填数值，否则写 null。
- 每步必须有 evidence（从所给原文逐字摘录的该步骤证据，不改写、不拼接）和 page（[[PAGE n]] 中的整数页码）；无法给出原文证据就不要输出该步骤。`;

const SAMPLE_CONTEXT_PROMPT = `【配方性质（已启用）】
输出字段还必须包含：
 "formulation_context":[{"property":"solids_content","value":"40","unit":"wt%","basis":"total formulation","evidence":"原文中报告该配方状态的逐字摘录","page":3,"notes":""}],
规则：
- formulation_context 必须是数组；没有明确配方状态/特性时写 []。只记录该样品原文明确报告的配方状态或特性，不要重复组分用量、工艺步骤或测试条件。
- property 只能取 solids_content、viscosity、ph、appearance、density、mixing_ratio、neutralization_degree、molecular_weight、acid_value、hydroxyl_value、glass_transition_temperature_C、other 之一。
- value 写原文的简明数值或文字（不要由范围猜测单值）；unit 写规范单位：solids_content → wt%、viscosity → mPa·s、density → g/cm3、neutralization_degree → %、molecular_weight → g/mol、acid_value / hydroxyl_value → mg KOH/g、glass_transition_temperature_C → °C；ph、appearance、mixing_ratio 的 unit 留空。原文用其他单位时精确换算为上述规范单位，否则该条不要填数值。
- basis 写计量/测量条件（如 dry basis、25 °C），没有明确依据可留空；不确定归入哪个 property 时用 other 并在 notes 说明。
- 每条必须有 evidence（逐字摘录原文）和 page（整数页码）；没有原文证据就不要输出。`;

function scopedSampleSystem(enabled) {
  const list = normalizeEnabledFormulationAspects(enabled);
  const scope = list.length
    ? list.map((name) => `- ${name}`).join('\n')
    : '- 本次未启用任何配方条件：只识别样品与体系，不抽取配方组分、工艺步骤或配方性质。';
  const fields = [];
  if (list.includes('components')) {
    fields.push(' "formulation":"规范化配方摘要（已启用）",', ' "components":[...],', ' "formulation_raw":"原文配方段落或表格文本",');
  }
  if (list.includes('process_steps')) {
    fields.push(' "process":"制备/涂布/固化工艺摘要（已启用）",', ' "process_steps":[...],', ' "process_raw":"原文工艺段落文本",');
  }
  if (list.includes('formulation_context')) fields.push(' "formulation_context":[...],');
  const parts = [SAMPLE_BASE_PROMPT.replace('{{SCOPE}}', scope).replace('{{FIELDS}}', fields.join('\n'))];
  if (list.includes('components')) parts.push(SAMPLE_COMPONENT_PROMPT);
  if (list.includes('process_steps')) parts.push(SAMPLE_PROCESS_PROMPT);
  if (list.includes('formulation_context')) parts.push(SAMPLE_CONTEXT_PROMPT);
  return parts.join('\n\n');
}

// All enabled (or missing/malformed config) -> the original prompt verbatim, preserving
// full extraction behaviour and existing prompt snapshots. Only a strict subset/empty
// selection builds a scoped prompt that omits disabled aspects entirely.
export function sampleSystemFor(enabled = null) {
  if (enabled === null || enabled === undefined || isAllFormulationAspects(enabled)) return SAMPLE_SYSTEM;
  return scopedSampleSystem(normalizeEnabledFormulationAspects(enabled));
}

export function sampleUserForEnabled(doc, chunk, idx, total, enabled = null) {
  if (enabled === null || enabled === undefined || isAllFormulationAspects(enabled)) {
    return sampleUser(doc, chunk, idx, total);
  }
  const list = normalizeEnabledFormulationAspects(enabled);
  const ask = list.length
    ? '请抽取该片段中出现的全部样品，并填写本次已启用的字段。'
    : '请只识别并列出该片段中出现的全部样品标签、体系、测试条件和基材；不要输出配方组分、工艺步骤或配方性质。';
  return `文献标题：${doc.title || '(未知)'}
DOI：${doc.doi || '(未知)'}
年份：${doc.year || '(未知)'}

以下为原文片段（${idx + 1}/${total}；[[PAGE n]] 为 PDF 页码标记）。${ask}即使多数样品已在其他片段抽过，也请把本片段中出现的样品标签都列出来（信息可只填本片段可见部分）。

${chunk.text}

请只输出 JSON 对象：{"samples":[...]}`;
}

// Observation extraction is deliberately focused (2026-12-24): only the core metrics for
// tack (probe tack, loop tack), adhesion (180°/90° peel) and cohesion (failure time and
// displacement within a specified time) are recorded, each in a single unified unit.
export const OBS_SYSTEM = `你是压敏胶（PSA）核心性能数据抽取专家。任务：只从给定原文片段中抽取“初粘力、粘接力、内聚力”三类核心性能的数值观测，每个数值一条记录。只依据原文，不计算、不编造。必须输出一个 JSON 对象。

本插件只记录下列核心指标（property 必须从下表选择；括号内为统一标准单位）：
${ONTOLOGY_PROMPT}

【抽取范围与属性映射】
A. 初粘力：只记录探针初粘（probe_tack / probe_tack_N）、环形初粘（loop_tack）与滚球初粘（滚动距离 rolling_ball_tack / 最大球号 rolling_ball_number）。
 - 探针初粘 probe tack：原文以应力/压强报告峰值（kPa、Pa、N/m² 等）→ probe_tack，标准单位 Pa（kPa ×1000）；原文以峰值力报告（N、mN、gf 等）→ probe_tack_N，标准单位 N。峰值探针初粘力/应力（peak tack force/stress、probe tack strength）归入对应属性；test_method 写 Probe tack。不要把探针初粘写成 loop_tack。
 - 环形初粘 loop tack（含 FINAT FTM 9 等）：一律 loop_tack，标准单位 N/25mm。原文单位 N/25mm、N/25 mm、N/mm、N/cm、N/m、gf/25mm、kgf/cm 等按线力换算为 N/25mm：1 N/25mm = 1 N/25mm；1 N/mm = 25 N/25mm；1 N/cm = 2.5 N/25mm；1 N/m = 0.025 N/25mm；1 gf/25mm = 0.00980665 N/25mm；1 gf/mm = 0.245166 N/25mm。value_original 保留原文数值与原文单位口径，unit_original 写原文单位，value_standard 写换算后的 N/25mm 数值，unit_standard 写 "N/25mm"。原文只给力（N、kN、mN、gf、kgf 等，未按宽度归一）时，必须查全文的试样宽度：若正文/Methods/表注/图注明确给出环形初粘试样宽度 w mm（如 "25-mm-wide loop-tack specimens"、"specimens 20 mm wide"、"cut into 25 mm × 100 mm strips"、"1 in wide"→25.4 mm），即使宽度句在另一页、与数据表相隔很远，也要用实际宽度换算：value_standard = 原文力换算为 N 后的数值 × 25 ÷ w；unit_standard 写 "N/25mm"；unit_original 保留原文单位（如 "N"），value_original 保留原值；同时在该条观测填 "specimen_width_mm": w（毫米数值）、"width_evidence_quote": 逐字复制说明该宽度的连续原文片段（不改写不翻译，来自全文任意页均可）、"width_page": 该宽度句所在 PDF 页码；notes 写实际宽度与换算（如 "width 20 mm: 2.5 N × 25/20 = 3.125 N/25mm"）。例如 20 mm 宽试样报告 2.5 N → value_standard = 3.125 N/25mm；1 in 宽报告 1 lbf → 4.44822 N × 25/25.4 = 4.378 N/25mm。原文只给力 N 且全文确实未给宽度时，才按 25 mm 宽标准环形试样处理：1 N = 1 N/25mm（value_original 保留原值，unit_original 写 "N"，value_standard 同数值，unit_standard 写 "N/25mm"，notes 写 "force reported; treated as N/25mm on 25 mm standard loop width"），specimen_width_mm 留空。宽度必须确实对应环形初粘试样；剥离、探针、拉伸等其他测试的试样宽度不要混用。若原文只给应力单位（kPa、Pa、N/m²）而没有给出接触面积，不要输出为 loop_tack；若原文明确给出接触面积（如 25 mm × 25 mm），可按 力 = 应力 × 面积 换算为 N/25mm，并在 notes 写面积依据。不要把环形初粘写成 tack_N_m 或 tack_N。
 - 滚球初粘 rolling ball tack：原文须明确是让球在水平胶面上滚动的初粘试验（rolling ball tack / rolling ball method / ball tack test，常见 GB/T 4852、ASTM D3121、PSTC-6、JIS Z0237 等；仅写 “ball tack” 时须能从上下文确认是滚球法，探针中的钢球不是滚球初粘）。有两种不同报告口径，必须分开：
   · 滚动距离 → rolling_ball_tack，标准单位 mm：记录球在胶面停止前滚过的距离/位移（常以 cm、mm、in 报告；mm ×1、cm ×10、in ×25.4、µm ×0.001、m ×1000）。value_original 保留原文数值、unit_original 原文单位，value_standard 为 mm 数值、unit_standard "mm"。这是越小初粘越好的反向指标，但 value_standard 保持原数值，不要取倒数、取负或改变方向；在 condition/notes 写清方向与测量起点/终点口径。不要把钢球直径、在到达胶面前的斜面助跑/下滑距离（run-up）、滚动时间或静态剪切位移当作滚动距离；若原文报告的是球粘住/停止所需距离与试验标准，照录。
   · 最大球号 → rolling_ball_number，标准单位 dimensionless（球号是有序等级，不是连续物理量）：仅当原文报告滚球法能粘住的最大球号/球尺寸等级（如 "No. 8 ball"、"#8"、"8号"、"ball tack 8" 且上下文明确是球号）时输出。value_original 写球号数值（如 8，须为数字；不能把 "No. 8" 整个字符串放进去），unit_original 照写原文等级标签（"号"、"No."、"#" 或空），value_standard 同球号数值，unit_standard "dimensionless"。只报告钢球直径/半径（如 "1/2 inch steel ball"）是试验条件，不得推断或换算成球号；只报告距离时用 rolling_ball_tack，不输出 rolling_ball_number。若同一试验分别报告了距离与最大球号，可各自成一条；不要把两者数值互相换算。
   · 滚球条件（球径、质量、斜面倾角、释放点到胶面的助跑距离）不是初粘结果，写入 E 的 test_condition；探针初粘、环形初粘或其他非滚球法的结果不得标成 rolling_ball_*。
B. 粘接力：只记录 180° 剥离强度 peel_180 与 90° 剥离强度 peel_90，标准单位均为 N/mm。
 - 原文必须明确给出 180° 或 90° 的剥离（正文、表头、表注、图注、方法、属性名均可）；角度不明、T 型剥离、其他角度一律不输出。峰值、稳态、平均剥离强度仍归入对应角度的 peel_180 / peel_90（报告方式写入 condition 或 notes；90° 稳态剥离也用 peel_90）。
 - 所有原文单位统一换算为 N/mm：N/mm ×1；N/25mm ×0.04；N/25 mm 同 ×0.04；N/10mm ×0.1；N/cm ×0.1；N/m ÷1000；gf/25mm ×0.000392266；gf/25 mm 同；gf/mm ×0.00980665；kgf/cm ×0.0980665；lbf/in ×0.1751268。例如 12.4 N/25 mm = 0.496 N/mm。value_original 保留原文数值和原文单位口径，unit_original 写原文单位（如 "N/25 mm"），value_standard 写 N/mm 数值，unit_standard 写 "N/mm"。
 - 原文以力 N 报告且无法确定试样宽度时，不要猜宽度、不要输出为剥离强度。
C. 内聚力：只记录失效时间 holding_time（统一 min）与规定时间内的位移 holding_displacement（统一 mm）。
 - 失效时间：holding power / holding time / static shear failure time / shear adhesion failure time / 持粘失效时间 / 剪切失效时间 / 静态剪切破坏时间等数值 → holding_time，标准单位 min。原文单位 min ×1；h ×60；s ÷60；d ×1440。例如 24 h = 1440 min。界限值/不等式（如 ">100 h"、">168 h" 未失效）照常抽取：value_original 写数值（100），unit_original 写原文单位（h），value_standard 按换算（6000），unit_standard 写 "min"，condition 照写原文比较符（">100 h"），notes 写 "界限值"。测试温度写入 test_temperature_C，载荷、搭接面积、基材等写入 condition。SAFT/剪切粘接失效温度（°C）是温度不是失效时间，不输出；剪切强度（Pa）、搭接剪切强度（Pa）不输出。
 - 位移：持粘/静态剪切试验中在“规定时间”（如 24 h、1000 min、7 d）后测得的位移/蠕变位移/滑移距离（displacement、shear displacement、creep displacement、sag distance 等）→ holding_displacement，标准单位 mm；µm ÷1000、cm ×10、m ×1000、in ×25.4、nm ÷1e6。value_original 保留原文数值与单位，unit_standard 写 "mm"。condition 必须写明该规定时间及载荷等条件（如 "displacement after 24 h under 1 kg load"）；若原文没有给出时间点，照实填入已知条件并在 notes 说明未给规定时间。percent strain（% 应变）不是长度，不输出为 displacement（除非原文同时给出胶层厚度可换算，否则不输出）。
 - 只测持粘失效时间而未测位移时，只输出 holding_time；不要用失效时间反推位移，不要编造位移。
D. 探针初粘测试条件（结构化协变量，仅用于 property 为 probe_tack 或 probe_tack_N 的观测；其他属性不要填）：
 - 每条探针观测尽量把该次探针测试的“测试条件”填进嵌套对象 "probe_condition"（放在该观测对象内部）。它描述仪器如何加载/接触/拉开，不是初粘峰值，也不能用 contact_pressure（预加载压力）代替 probe_tack（峰值初粘强度）。找不到任何条件时写 "probe_condition":null；只知道部分条件就只填已知部分，其余留空，绝不套用常见默认值（例如没有写不锈钢、5 mm、1 s、常压就不填）。
 - "probe_material"：探针/压头材质，照原文（可保留英文，如 stainless steel、SUS304、aluminum、glass、PTFE、silica）；未报告写 ""。
 - "probe_shape"：只取 flat_cylindrical（平头圆柱/平端柱形/平冲头）、spherical（球形/球头/半球形）、annular（环形）、rectangular_flat（矩形/方形平面）、other（原文明确为其他形状）、unknown（未报告形状）。仅凭直径不能推断为平头圆柱；原文未说明形状写 unknown。
 - 以下各量用“原文数值 + 原文单位”两个字段，由程序换算，不要自己换算或把峰值粘附应力填进来：
   "probe_diameter_value"（探针直径；原文只给半径时写直径 = 2×半径并在 notes 说明）+ "probe_diameter_unit"（mm、cm、m、µm、in 等）；
   "contact_force_value" + "contact_force_unit"（施加的接触法向力/预紧力/preload/applied load；N、mN、kN、gf、kgf、lbf 等；原文以砝码质量表示接触载荷时写数值并以 gf 或 kgf 为单位）；
   "contact_pressure_value" + "contact_pressure_unit"（施加的接触压力/预加载压力，Pa、kPa、MPa、N/m²、N/mm²、g/cm²、kg/cm²、gf/mm²、psi 等；不要填 peak tack stress）；
   "contact_time_value" + "contact_time_unit"（探针与胶面接触/停留时间，contact time、dwell time；s、ms、min、h 等）；
   "separation_speed_value" + "separation_speed_unit"（探针分离/回撤/拉脱速度，separation/withdrawal/pull-off/probe speed；mm/s、mm/min、µm/s、cm/s、m/s、in/min 等）。只有明确是分离/回撤速度，或原文只报告一个贯穿接触-拉开过程的单一探针速率时才填；只给接近速度且没有分离速度时留空并在 notes 写 "approach speed only"。
 - 条件可能出现在该数据附近、实验方法 Methods 或表注/图注中；evidence_quote 必须是支持这些条件的原文连续片段（逐字复制，不改写不翻译，≤200 字符），page 写该片段所在 PDF 页码（来自 [[PAGE n]]）。若同一片段只支持部分条件，其余条件在 notes 注明依据；没有原文依据的字段不填。证据可能来自任意页，优先引用给出多数条件的连续句。
 - 测试温度写入顶层 "test_temperature_C"（°C），程序会自动带入探针条件子表，不需要在 probe_condition 里重复温度。
 - 数值观测本身仍只在 value_standard 中报告峰值探针初粘（probe_tack 为 Pa；probe_tack_N 为 N）。不要因为报告了直径就把 probe_tack_N 换算成 probe_tack 或反之；程序只派生接触条件。探针条件对象结构：
   "probe_condition":{"probe_material":"stainless steel","probe_shape":"flat_cylindrical","probe_diameter_value":5,"probe_diameter_unit":"mm","contact_force_value":0.5,"contact_force_unit":"N","contact_pressure_value":null,"contact_pressure_unit":"","contact_time_value":1,"contact_time_unit":"s","separation_speed_value":10,"separation_speed_unit":"mm/s","evidence_quote":"逐字原文片段（支持上述条件）","page":2,"notes":""}

E. 非探针性能的结构化测试条件（协变量，仅用于 loop_tack / rolling_ball_tack / rolling_ball_number / peel_180 / peel_90 / holding_time / holding_displacement）：
 - 测试方法/仪器如何运行的条件写入嵌套对象 "test_condition"（放在该观测对象内部）；它描述“怎么测”，不是性能数值本身。找不到任何非探针条件时写 "test_condition":null；只知道部分条件就只填已知项，其余留空，绝不套用默认值（如未写 300 mm/min、1 kg、24 h、25 mm 宽就不填）。探针观测只用 probe_condition，不要填 test_condition。
 - 所有量用“原文数值 + 原文单位”两个字段报告，由程序换算为规范单位；不要自己换算。字段名按测试族区分（专有名词，不同族不共用速度/时间字段）：
   * 通用："relative_humidity_value" + "relative_humidity_unit"（相对湿度，只接受 % 单位）；试验温度继续写在顶层 test_temperature_C（程序自动带入）。
   * 剥离 peel_180 / peel_90："peel_speed_value" + "peel_speed_unit"（剥离速度/试验速度，mm/min、mm/s 等）；"peel_dwell_time_value" + "peel_dwell_time_unit"（贴合后的停留时间 dwell time，s/min/h；不是失效时间）；"peel_specimen_width_value" + "peel_specimen_width_unit"（试样宽度）。剥离角度由属性名确定，不需要填。
   * 环形初粘 loop_tack："loop_tack_specimen_width_value" + "loop_tack_specimen_width_unit"（环形试样宽度）；"loop_tack_contact_area_value" + "loop_tack_contact_area_unit"（接触面积，仅原文明确给出时）；"loop_tack_contact_time_value" + "loop_tack_contact_time_unit"（接触/停留时间）；"loop_tack_separation_speed_value" + "loop_tack_separation_speed_unit"（分离/拉脱速度）。
   * 滚球初粘 rolling_ball_tack / rolling_ball_number："rolling_ball_diameter_value" + "rolling_ball_diameter_unit"（钢球直径，mm/cm/in 等）；"rolling_ball_mass_value" + "rolling_ball_mass_unit"（钢球质量，g/mg/kg 等；仅在报告质量时填，不把直径当质量）；"rolling_ball_incline_angle_value" + "rolling_ball_incline_angle_unit"（斜槽/斜面与水平面的倾角，degree/° 或 rad）；"rolling_ball_runup_distance_value" + "rolling_ball_runup_distance_unit"（释放后到接触胶面前在斜面上滚过的助跑/下滑距离，mm/cm/in 等；不要填胶面上的滚动停止距离，后者是性能值）。原文只写 ASTM D3121 / PSTC-6 标准号而没有写出具体球径/角度时，不要凭标准号补默认数值；可把标准名写入 test_method 或 notes。
   * 内聚力 static shear（holding_time / holding_displacement）："static_shear_load_value" + "static_shear_load_unit"（静态剪切载荷；原文以 N 报告写 N，以砝码质量 kg/g 报告就照写 kg/g，程序按 kgf/gf 换算并标注来源）；"static_shear_lap_width_value"/"static_shear_lap_width_unit"（搭接宽度）；"static_shear_lap_length_value"/"static_shear_lap_length_unit"（搭接长度）；"static_shear_lap_area_value"/"static_shear_lap_area_unit"（原文直接给出的搭接面积；若只给宽和高/长，分别填宽度与长度，由程序派生面积）；"static_shear_dwell_time_value" + "static_shear_dwell_time_unit"（贴合后停留/dwell time）；"static_shear_test_duration_value" + "static_shear_test_duration_unit"（规定的位移观察时间，如 displacement after 24 h；不是失效时间）。
 - 证据："evidence_quote" 为支持这些条件的逐字原文连续片段（不改写不翻译，≤200 字符），"page" 为该片段所在 PDF 页码（来自 [[PAGE n]]）；证据可在 Methods、表注或图注，优先引用给出多数条件的连续句。条件字段只填原文明确报告的内容，不确定的不要猜。
 - test_condition 对象示例（只列该测试族相关的字段；不含的字段可省略或写 null）：
   "test_condition":{"peel_speed_value":300,"peel_speed_unit":"mm/min","peel_dwell_time_value":24,"peel_dwell_time_unit":"h","peel_specimen_width_value":25,"peel_specimen_width_unit":"mm","evidence_quote":"逐字原文片段","page":2,"notes":""}
   "test_condition":{"static_shear_load_value":1,"static_shear_load_unit":"kg","static_shear_lap_width_value":25,"static_shear_lap_width_unit":"mm","static_shear_lap_length_value":25,"static_shear_lap_length_unit":"mm","static_shear_dwell_time_value":20,"static_shear_dwell_time_unit":"min","static_shear_test_duration_value":24,"static_shear_test_duration_unit":"h","evidence_quote":"逐字原文片段","page":2,"notes":""}
   "test_condition":{"rolling_ball_diameter_value":12.7,"rolling_ball_diameter_unit":"mm","rolling_ball_mass_value":8.3,"rolling_ball_mass_unit":"g","rolling_ball_incline_angle_value":30,"rolling_ball_incline_angle_unit":"°","rolling_ball_runup_distance_value":100,"rolling_ball_runup_distance_unit":"mm","evidence_quote":"逐字原文片段","page":2,"notes":""}

输出格式：
{"observations":[{
 "sample_label":"优先逐字使用已识别样品清单中的标签；确属清单外新样品时才照原文抄（如 058-2、PSA-1）",
 "property":"标准属性名（见上表）",
 "value_original":12.4,
 "unit_original":"N/25 mm",
 "value_standard":0.496,
 "unit_standard":"N/mm",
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
 "specimen_width_mm":null,
 "width_evidence_quote":"",
 "width_page":null,
 "notes":"备注（界限值、单位推断依据、模型预测值等）",
 "is_estimated":false,
 "probe_condition":null,
 "test_condition":null
}]}

【通用规则】
1. 只抽取具体数值；范围（如 2–5 N/25mm）不抽取；但界限值/不等式（如 ">100 h"、">72 h"）按 C 条规定抽取。
2. 每行/每句一个数值一条；同一数值在正文和表格重复只保留一条（优先表格）；不同测试条件/基材/角度的数值分别保留。
3. 表头是基材、角度、温度、停留时间、时间点等条件时，必须把条件写入对应字段（substrate/peel_angle/test_temperature_C/condition）。
4. 单位换算：按上述标准单位换算；value_standard 保留 4–6 位有效数字；value_original 必须保留原文数值与原文单位口径；unit_original 写原文单位，unit_standard 写标准单位。
5. 原文未标单位：若能由测试方法/表注确定（如剥离宽度 25 mm、环形试样宽 25 mm）按此推断并在 notes 写依据；无法确定则 unit_original 写 ""、value_standard 写 null，不要猜。
6. peel_angle 只在原文明确给出或可由属性名确定时填写（peel_180 → 180，peel_90 → 90）；angle_basis 写 reported 或 assumed。其他属性 peel_angle 留空。
7. 模型预测值/理论计算值照常抽取，is_estimated 写 true，notes 写 "模型预测值"。
8. 不要把配方含量（wt%）、固含量、含水量、凝胶率、Tg、模量、粘度、分子量、SAFT、接触角、剪切强度等不属于上述三类核心指标的数值当成观测输出。
9. sample_label 优先逐字使用“已识别的样品标签”清单中的一项（保留大小写、连字符与空格）。若表格行名、图例或描述性名称（如“PSA-1 + 0.5 wt% crosslinker”）指的是清单中的某个样品，必须写该清单标签，把剂量/条件写进 condition 或 notes；不要为同一配方新造描述性标签。只有确认该性能对应的样品不在清单中时，才照原文新建标签；原文没有任何标签时用最近的样品名。
10. property 只能从上方指标表选择；超出范围的数值一律不输出，不要写 "other:" 或旧指标名。
11. evidence_quote 必须逐字来自该 page 的原文（表格行可只复制含数值的关键片段），不要翻译、不要改写，尽量不超过 100 字符；page 为 PDF 页码（整数，来自 [[PAGE n]] 标记）。
12. 测试基材：即使基材只出现在 Methods（如 "adhered to a PE (polyethylene) sheet"、"stainless-steel plates"、"glass slide"），也要填入该观测的 substrate（PE / 不锈钢 / 玻璃 / PET 等）。
13. 剥离强度单位线索：优先用原文表格表头/数值旁的单位；若表头未给单位，必须查 Methods、表注与正文（如 "peel strength of 2–4 N.25 mm-1"、"18.98 N/25 mm"）。常见写法 "N.25 mm-1"、"N/25mm"、"N/25 mm" 均表示 N/25 mm，按此记录 unit_original="N/25 mm" 并换算为 N/mm（×0.04）；不得把 N/25 mm 写成 "N"。只有原文确实以力（N）报告且无法确定试样宽度时，才记 unit_original="N"（此时不输出该剥离观测，或 value_standard 留空并在 notes 说明）。
13.1 环形初粘宽度：specimen_width_mm、width_evidence_quote、width_page 只在 loop_tack 且原文以未归一化的力（如 N、mN、gf）报告、并找到明确的环形试样宽度时填写；其余情况分别留 null、""、null（不要删掉字段）。width_evidence_quote 必须逐字来自全文任一处原文（可在本片段，也可在文献级线索/其他页 Methods 中；不支持数值的句子不要勉强引用），并真正写出该宽度数值与单位；width_page 填其页码。原文单位已经是 N/25mm、N/mm、N/m、gf/25mm 等按宽度归一化的线力时，原样换算即可，不要填宽度字段、也不要画蛇添足再乘 25/w。宽度线索可能同时出现在探针、剥离等内容附近，必须确认其描述的是环形初粘（loop tack）的试样宽度，不能确认时留空按标准 25 mm 并备注。
14. 表格同一行样品在多个时间点列（如 Initial / 3 d / 7 d、1 h / 24 h）或多个条件列（如 20 °C / 80 °C、23 °C / 70 °C）各有数值时，逐列各输出一条观测：列头的时间/条件写入 condition（例如 "24 h"、"70 °C"），不要只取第一列。
15. 表格横向列名与行对应关系必须按表头逐列对齐，不要漏列或错列。若表头列名/单位带倍率（如 ×10^4、×10³）：value_original 写表内数值，倍率写入 unit_original（保持原文写法），并在 notes 注明倍率；value_standard 先还原倍率再换算为标准单位（若无法确定倍率含义则不要猜，value_standard 留空并在 notes 说明）。
16. 若数据表的列标题在提供的文本中缺失或不完整（例如只剩 "Table 1. ..." 与数值行、列名只出现部分）：允许结合 Methods/正文对单位、条件与数值量程的描述推断各列是否属于核心指标（如剥离强度、环形初粘、探针初粘、持粘失效时间等），且仅在正文能佐证时输出；此类观测的 evidence_quote 必须同时引用数值行与 Methods/正文中给出单位或量程的句子片段，并在 notes 写 "header inferred from Methods: ..."；无法确定的列一律不要猜。
17. 大表格：常规性能表格要逐行逐列完整输出；但单个文本块最多输出 80 条观测。若某表格超过 40 个数据行且是随时间/循环/次数变化的重复序列，只抽每个样品每属性 1 个代表性数值（最终时刻或原文结论引用的时刻），并在 condition/notes 注明时刻；若仍可能超过 80 条，优先保留 180°/90° 剥离、环形初粘、探针初粘、持粘失效时间与规定时间位移。
18. 只输出 JSON，不要 Markdown 代码块，不要解释。`;

export function obsUser(doc, chunk, idx, total, sampleLabels, docHints = '') {
  const labels = sampleLabels.length ? sampleLabels.join('、') : '(未识别到样品标签，请照原文标签填写)';
  const hints = docHints
    ? `\n文献级线索（自动从全文检索，供单位/基材/条件推断；请核对是否适用于本片段中的样品，引用原文时以本片段为准）：\n${docHints}\n`
    : '';
  return `文献标题：${doc.title || '(未知)'}
DOI：${doc.doi || '(未知)'}
已识别的样品标签（这是配方抽取阶段已建立的样品清单；本片段性能若属于其中任一样品，sample_label 必须逐字复制对应标签；不要用剂量/条件描述替代或另造新标签。只有确认清单外的新样品才照原文新建）：${labels}${hints}
原文片段（${idx + 1}/${total}；[[PAGE n]] 为 PDF 页码标记）：
${chunk.text}

请只输出该片段所有核心性能观测的 JSON 对象：{"observations":[...]}`;
}

// System prompt for the user-selected metric scope. Keeping the full prompt untouched when all
// metrics are enabled preserves historical extraction behavior and makes the default explicit.
// A restricted run swaps the ontology list AND adds a hard scope instruction, because the long
// mapping rules below mention examples of all core metrics.
export function obsSystemFor(enabled = null) {
  const list = normalizeEnabledMetrics(enabled);
  if (isAllMetrics(list)) return OBS_SYSTEM;
  const enabledList = ontologyPromptFor(list);
  const scopeLine = `【本次启用的指标范围（最高优先级）】仅启用以下 ${list.length} 项：${list.join('、')}。停用的指标即使原文报告、即使下文 A–E 的映射规则提到它，也一律不得输出到 observations；只抽取已启用指标。`;
  return OBS_SYSTEM
    .replace(ONTOLOGY_PROMPT, enabledList)
    .replace('本插件只记录下列核心指标（property 必须从下表选择；括号内为统一标准单位）：', '本插件本次只记录下列已启用的核心指标（property 必须从下表选择；括号内为统一标准单位）：')
    .replace('【抽取范围与属性映射】', `${scopeLine}\n\n【抽取范围与属性映射】（仅适用于本次启用的指标）`);
}

// User message for a restricted observation run. `enabled=null` keeps the full-scope wording.
export function obsUserForEnabled(doc, chunk, idx, total, sampleLabels, docHints = '', enabled = null) {
  const base = obsUser(doc, chunk, idx, total, sampleLabels, docHints);
  const list = normalizeEnabledMetrics(enabled);
  if (isAllMetrics(list)) return base;
  const scope = `本次只启用以下性能指标：${list.join('、')}。请只抽取这些指标；未启用的指标即使在本片段出现，也不要输出。`;
  return `${base}\n\n${scope}`;
}

// Reconciliation pass: after deterministic label matching, ask the model to map leftover
// descriptive observation labels (e.g. "PSA-1 + 0.5 wt% crosslinker") onto an existing sample
// only when the provided formulation/process context clearly supports it. Unsure -> null.
export const RECONCILE_SYSTEM = `你是压敏胶配方-性能数据的对齐助手。配方抽取阶段已经得到若干样品；性能抽取阶段有时用描述性文字（含剂量、交联剂含量、工艺条件、图例名）代替样品编号。请根据样品配方/工艺、性能标签与原文上下文，判断每个未匹配的性能标签对应哪一个已有样品。只依据提供的原文信息，不要猜测；无法确认就返回 null，让程序保留为独立的自动补建样品。必须只输出一个 JSON 对象。

输出格式：
{"links":[{"observation_label":"未匹配的性能标签（逐字复制输入的标签）","sample_index":1,"confidence":"high","reason":"简短依据"}]}
无法确认时 sample_index 写 null、confidence 写 "low"。sample_index 是给定样品清单的 1-based 序号，不是样品 ID。`;

export function reconcileUser(doc, samples, unmatched) {
  const sampleLines = samples.map((s, i) => {
    const formulation = String(s.formulation || s.formulation_raw || '').replace(/\s+/g, ' ').slice(0, 260);
    const process = String(s.process || '').replace(/\s+/g, ' ').slice(0, 160);
    const comps = Array.isArray(s.components) && s.components.length
      ? ` | components: ${s.components.slice(0, 10).map((c) => `${c.name}${c.amount_text ? ` ${c.amount_text}` : ''}${c.unit ? ` ${c.unit}` : ''}`).join('; ')}`
      : '';
    return `${i + 1}. [${s.sample_label}] system=${s.system || '未知'} | formulation=${formulation || '(无)'} | process=${process || '(无)'}${comps}`;
  }).join('\n');
  const unmatchedLines = unmatched.map((u, i) => {
    const props = u.observations.slice(0, 8).map((o) => `${o.property}=${o.value_standard ?? o.value_original ?? ''} ${o.unit_standard || ''}`).join('; ');
    const context = u.context ? ` | 原文上下文：“${u.context}”` : '';
    return `${i + 1}. 标签="${u.label}" | 本标签的性能: ${props}${context}`;
  }).join('\n');
  return `文献：${doc.title || '(未知)'}（DOI: ${doc.doi || '未知'}）

已有样品：
${sampleLines}

未匹配的性能标签（待对齐）：
${unmatchedLines}

请逐个判断：如果标签的剂量/组成/工艺与某个已有样品明确对应，返回该样品的 sample_index（高或中置信度）；如果多个样品都可能、信息不足或它可能是清单外的新配方，sample_index 必须写 null。不要强行匹配。只输出 {"links":[...]}，每个输入标签恰好一条。`;
}
