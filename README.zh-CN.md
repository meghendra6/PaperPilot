# Paper Pilot for Zotero 7-11

> Languages: [English](./README.md) | [한국어](./README.ko.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md)

**Paper Pilot 可将 Zotero 7-11 PDF 阅读器变成 AI 驱动的论文工作台。**

Paper Pilot 是一个面向 Zotero 7-11 PDF 阅读器的 AI 阅读工作台。它直接在 Zotero 中提供按论文作用域组织的聊天面板、结构化论文工具、由代理主导并验证出版状态的先行研究发现，以及基于本地 CLI 的 AI 执行能力。

![Zotero 7-11](https://img.shields.io/badge/Zotero-7--11-cc2936) ![Node 22.18+](https://img.shields.io/badge/Node-22.18%2B-339933) ![Java 11+](https://img.shields.io/badge/Java-11%2B-007396) ![License](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue) ![Engines](https://img.shields.io/badge/Engines-Codex%20CLI%20%7C%20Claude%20Code%20%7C%20Antigravity%20CLI-6f42c1)

## Research Studio

项目的 **Open Studio** 窗口（Research Studio）提供本地原格式文档、DOCX 编辑器、Markdown/源码、
数据表和可执行笔记本。项目助手记录所选文件的版本，并逐项审核修改建议。
可选择 Codex CLI、Claude Code、Antigravity CLI 或本地回环模型端点。网络推理需要明确
执行，API 密钥仅保留在打开的窗口中。笔记本需要在设置中指定安装了
`jupyter-client` 和 `ipykernel` 的 Python 环境；R 还需要 `IRkernel`。
代码仅在点击 Run 后以本地账户权限运行。

上述功能已在源码中实现。验证范围按构建、模型和格式区分；浏览器检查不能
替代原生 Zotero 或 Word 往返验证。参见[完整范围与验证约定](./docs/research-studio-spec.md)
及[运行时检查清单](./docs/manual-qa.md)。

本地 PDF 构建使用已安装的 Tectonic（`.tex`）、Typst（`.typ`）或 MyST 加 Typst（Markdown），可在设置中指定路径。缺失的包或模板可能需要下载。本地项目包包含每个文档的当前版本、96 MiB 限额内尽可能多的近期版本历史、会话和历史研究快照；恢复到新项目后须明确重新关联 Zotero 来源。Zotero 附件原件和运行环境另行管理。DOCX 支持 Word 引用字段及显式 CSL 刷新；在 Word 中刷新时使用 Word 的格式引擎。云协作与同步暂缓实现。

Studio 还提供 Word 脚注、尾注、目录和题注字段、应用前修改 AI 建议、笔记本输出来源检查及项目链接视图。重命名会原子更新支持的字面路径，不推测代码动态生成的路径。输出检查显示来源单元、输出或捕获输入的变化。Zotero 参考文献可通过 Research Workspace 打开当前已验证的支持段落。

打开 DOCX 或已保存的期刊模板，选择 **Assistant → Draft paper**，选择来源文件并输入主题、文章类型和期刊要求后发送。连接的模型会提交可审阅的草稿；应用后以标题、章节和正文样式追加段落并保存新版本，保留原有内容。缺失证据和引用会保留明确的占位符；通过 References 添加动态引用字段。参见[论文草稿指南](./docs/academic-drafting.md)。 论文默认使用学术英语，不受请求或来源语言影响；对话和解释使用用户的语言。只有明确要求时才改用其他论文语言。

**New document** 按用途分组格式，提供 Blank、内置及已保存模板，并预览文件名。助手始终显示 provider 和模型选择器，可从 History 恢复对话，并在输入框上方增删上下文文件标签。

## 聊天工作流

在空白对话中，点击 **Paper overview** 可直接在阅读器面板中查看 AI 生成的论文概览。点击 **Reading map** 浏览原文，或从 **Tools** 打开工作台、相关论文和历史会话。 在地图中选择 **Trace argument**，可让 AI 解释研究问题、方法、证据和局限之间的关系。

- **针对选段提问。** 输入框上方的预览会随 PDF 选区更新。点击 **Pin** 为下一次提问固定当前选段，点击 **Whole PDF** 改为针对全文提问，点击 **Follow** 恢复跟随选区。等待回答时仍可起草下一个问题或使用 **/ Actions** 生成提问草稿。
- **在对话中深入阅读。** 展开最新回答下的 **Follow up**，选择 **Simpler** 获取通俗解释、**Example** 查看分步示例、**Evidence** 核对论文依据与局限，或用 **Quiz me** 获取一道应用题。选择后会立即发送追问，沿用原问题的前 320 个字符和原选段，保留草稿与新选区。直接在对话中作答即可。
- **对话选项。** 点击 **Study** 旁的 **⋯** 可调整回答长度、查看上下文信息、打开 **Search**，有可继续的对话时还可选择 **Resume**。收起菜单后仍会显示选段和警告。
- **回到上次提问的位置。** 点击问题上的页码返回原文。**Search** 可以在这篇论文的当前或已保存对话中查找消息和选段。**Resume** 可打开最近一次提问时记录的页面和已有回答。**Summarize chat** 能整理关键概念和待解决的问题，仅保存提问时不可用。空白对话中的 **Resume reading** 可重新打开最近保存的对话。
- **核对依据。** 点击引文按钮时，插件会先在 PDF 中重新匹配引文。匹配成功只能确认位置，请结合上下文核实 AI 的解读。**Retry** 沿用原 PDF 和执行设置。通过消息的 **More** 还可以编辑问题、从回答分支、固定上下文或向项目发送比较问题。

### 整理当前 PDF 的术语和问题

- **Study → Map** 列出从原文中提取的章节、图表标题和带编号的公式。展开条目可跳转到原文或请求解释。文本提取可能遗漏部分条目，扫描件尤其如此。
- 在 **Explain it yourself** 中用自己的话说明研究问题、作者的推理、具体证据和结论的适用条件。可用 **Hint** 获取提示，有 **Check the paper** 时可对照原文。展开选中的段落或地图条目可练习相应的问题。例如，针对公式可说明含义和符号、重现一步推导，再检验一个特殊情况。
- 用 **Review answers** 修改答案，或用 **Copy notes** 复制笔记。草稿不会自动保存。点击 **Check with AI** 才会将已作答的部分发送到当前论文的对话中，沿用常规对话历史设置。
- 在图、表、算法或公式下点击 **Mentions**，可查看正文中明确引用该编号的段落，最多 12 处。本地检索只覆盖提取的文本，可能有遗漏。可识别 `Eq. (3)`，会跳过单独出现的 `(3)`。
- 在 **More → Add to glossary** 中编辑术语或符号、在本文中的含义和张量形状（选填）。保存前请确认关联的原文。同一符号有不同含义时可分别保存，在 **Study → Glossary** 中查阅。
- 在 **Glossary → Practice** 中先回想筛选出的术语含义，再点 **Reveal** 核对保存的释义与原文。选择 **Got it** 或 **Again**，最后用 **Retry missed** 只复习未掌握的条目。练习在本地进行，不保存成绩。
- 点击 **More → Review later**，确认要回顾的问题后保存。在 **Study → Review** 中可查看原文或仍可用的关联回答，重新提问，将问题标为已解决或删除。

选择 **Save prompts and responses** 后，术语和待回顾问题会按可识别的 PDF 版本保存在本机。它们与对话历史分开存储，请在 **Study** 中单独删除。选择其他历史设置或无法识别 PDF 版本时，这些条目会在 Zotero 重启后消失。

### 用图理解论文

试着问“画出核宽度变化时权重的分布，让我能自己调整宽度”。AI 可以在公式和引文之间自由组合曲线、图形、文字和图层，还能添加滑块或逐步展示过程。输入 `/draw` 后按 Enter 即可编辑提问。拖动三维张量或聚焦 **Rotate** 并按左右方向键即可旋转。

点击 **Expand** 放大图形后，仍可操作 PDF。拖动标题可移动图窗，用 **Pen** 添加的标记会在关闭图窗后消失。在聊天回答的 **More → Save to note** 中，可选择将当前视图作为静态 PNG 与图形说明一起保存。**Copy** 会保留绘图指令文本。重新打开完整历史记录时，图形会恢复到初始设置。

请对照论文核实 AI 示意图和示例数值。查看器会阻止脚本和外部资源。若图片无法显示，可展开查看源文本或要求重新绘制。

### 项目和对话历史

项目收件箱可保存尚无 PDF 的发现候选。请明确关联已有条目和具体 PDF，再分别管理筛选、阅读进度和理解程度。无需重新选择文献库条目，也可从项目已保存成员继续工作。

草稿仅保存在内存中。历史设置也适用于对话元数据。仅保存提问时，后续上下文中不包含 AI 摘要和固定的回答。CLI 单独管理其历史记录。可用的引擎取决于已安装的 CLI 和账户。执行失败时，插件会报告错误，不会自动切换引擎。参见[架构](./docs/architecture.md#chat-request-identity-and-continuity)、[评估](./docs/chat-context-evaluation.md)及[运行时检查表](./docs/manual-qa.md)。

## 快速概览

- 直接在 Zotero Reader 中使用 AI 聊天
- 可选择 **Codex CLI**、**Claude Code** 或 **Antigravity CLI**
- 面向 brief、compare、contributions、limitations、follow-ups 的结构化论文工作台
- 通过 **OpenDataLoader PDF** 提取结构化 PDF 工作区
- 使用 Codex CLI 网页搜索发现先行研究，依据官方出版证据分为三个结果分区
- **Critical Read** — 读者先判断的七步批判性阅读流程与最终报告
- 支持 auto-highlight 与可持久化的论文级会话历史
- **Paper Mastery** — 多轮苏格拉底式理解度检查，并生成 Markdown 学习报告
- [手动 QA 文档](./docs/manual-qa.md)记录了自动化测试和 Zotero 7 至 11 中的重点验证。完整的版本与引擎组合仍需手动测试。

## 集成式 Research Workspace

Research Workspace 已内置于 Paper Pilot，并复用同一套本地引擎选择、论文提取和运行生命周期。无论选择零篇、一篇还是多篇条目，持久的非模态项目窗口都可继续使用，并提供筛选、claim–evidence ledger、比较、审计、mastery、引用工作流、引用/参考文献健康检查、矛盾/缺口审阅、项目级导出、本地 Living Review 变更收件箱以及五种可编辑的项目模板。项目模板 preset 只突出推荐 capability，不会自动运行分析或隐藏其他 capability；导出会保留不可变的模板快照和当前 assumptions。Citation & Reference Health 根据当前保存的引用、方法学和可复现性 artifact、本地 Zotero 更正/撤稿元数据信号以及可选的有界草稿摘录生成本地检查清单，并且不会生成汇总 truth score。Living Review 只检查 Zotero 附件与批注元数据，不读取正文，也不调用模型或网络服务。安全的 Zotero collection/tag 同步只会在完整 preview 和与该 preview 绑定的 approval token 之后，向现有 collection 和现有 tag 执行单向添加；它会在 transaction 前写入独立的 revisioned receipt，并在 Zotero transaction 不可用时 fail closed。Undo 只移除 receipt 所拥有的添加，不会创建或删除 Zotero item、collection 或 tag，也不会写入 bibliographic field、PDF、note、attachment 或 annotation。可从 **Tools → Open Research Workspace…**、库条目右键菜单或 Workbench 中的 **Research Workspace** 按钮打开。分析运行期间离开项目或关闭窗口时，会在取消前先确认。部分失败的运行会列出失败的论文并提供 **Resume**，已归档的项目可以打开和恢复。只需安装一个 Paper Pilot XPI；不再提供 companion 插件或 Research Monitor。

在活动或已归档项目卡片或 **Settings** 中选择 **Delete project…**，可永久删除项目及其 Studio 文档、版本、对话、分析结果、项目管理的导出文件和确认归属的运行及临时文件。删除会等待进行中的操作和进程停止；取消关闭有未保存更改的 Studio 窗口也会中止删除。清理失败后可从项目列表重试。Zotero 原始条目和附件、单独保存的文件及共享缓存会保留。旧版本未记录项目归属的平铺导出文件和临时工作目录无法安全识别，因此会保留。

### 快速开始

1. 在 Zotero 库中选择最多 12 篇带 PDF 的论文，右键选择 **Open Research Workspace…**。
2. 在 **Selected in Zotero** 中选择 **Create project with N papers**，或把论文加入现有项目。Paper Pilot 此时在本机读取 PDF，尚不运行模型。
3. 项目在 **Analyze** 标签页打开，分析工具已准备就绪。可以比较论文、生成 Evidence Matrix、综合回答问题或审计单篇论文。每个结果都保存在 **Results** 中。
4. **Papers** 包含阅读进度和筛选，**Checks** 包含矛盾、引用健康与 Living Review 检查，**Settings** 包含项目信息、导出和 Zotero 同步。
5. 选择 **Open Studio**，在 Research Studio 中撰写项目成果：草稿、来自项目 Zotero 论文的引用、笔记本和项目助手。

## 截图与演示

[Studio 截图](./docs/research-studio-spec.md#studio-navigation)展示了 2026-10-24 在 Chrome 中使用合成项目检查的助手和 New document 对话框。原生 Zotero 的视觉和键盘检查仍需单独进行。新增或更新截图请遵循[截图指南](./docs/images/README.md)。

## 当前状态

Paper Pilot 仍在积极开发中。

已经具备的部分：

- 核心逻辑已有自动化测试覆盖
- 可以生成 Zotero 插件的生产构建产物
- 阅读器面板中的聊天、论文工具、推荐与高亮工作流已经存在

在被视为完全可用于生产之前，仍需要：

- 在真实 Zotero 7-11 运行环境中完成端到端手动 QA
- 在更多真实用户环境中验证安装与运行情况

当前运行时检查清单见 [`docs/manual-qa.md`](./docs/manual-qa.md)。

## 插件可以做什么

### 1. 阅读器内 AI 聊天

- 在 Zotero 阅读器/条目面板中添加 AI 面板
- 将对话限定在当前论文范围内
- 支持按论文切换 Codex CLI、Claude Code 和 Antigravity CLI
- 根据历史设置，追问时使用同一 PDF 版本的近期提问、固定内容和对话摘要
- 支持通过 **Past sessions** 重新打开、重命名、删除，或清空当前论文的已保存会话
- **New session** 会保留当前会话，并为同一篇论文开启一个空白新草稿；如果当前历史设置不会保留 Critical Read 或 Paper Mastery 的进度，会先请求确认

### 2. 阅读器中的论文上下文操作

在 PDF 中选中文字后可直接使用 **Explain**、**Translate** 和 **Ask AI**。展开 **⋯** 可使用 **Summarize**、**Trace concept**（查找最早能定位的定义和主要用法）、**Show evidence**（查找支持或限制论点的证据）和 **Find prior work**。

**Explain** 先简要说明术语、句子、段落、公式或实验结果的含义及其在论文中的作用。展开解释下方的 **Follow up**，选择 **Simpler**、**Example**、**Math**、**Evidence**、**Draw**、**Trace concept** 或 **Quiz me**，即可针对原选段追问，并保留草稿和新选区。**Math** 会请 AI 讲解公式背后的直觉、符号、已知维度、中间步骤及用途，并区分示例数值与论文报告的结果。右键点击文字批注可提问、总结或解释。

在 PDF 中选择单词或短语，点击 **Naver Dictionary**，即可在 Zotero 的独立词典窗口中查看匹配的词头、音标、最多三个释义及词典来源。词形变化可能显示对应的原形词头。词典窗口打开时可继续阅读 PDF；查询其他词语会更新同一窗口。按 **Esc** 或 **Close dictionary** 可关闭。只有点击 **More on Naver** 才会打开外部浏览器。此功能需要联网，只发送选中的查询文字，不运行 AI，也不在 Paper Pilot 历史记录中保存结果。按钮适用于不超过 80 个字符且不超过 8 个单词的选区。此功能使用 Naver 内部搜索响应，可能受格式变化影响；错误和无匹配状态会在弹窗内显示，错误时可重试。

要解释图、表或公式，请点击 PDF 工具栏的 **Explain figure, table, or equation**，然后框选区域。Zotero 仅为这次操作切换到 **Select Area**，随后恢复原工具。再次点击按钮或按 **Esc** 可取消，两分钟后也会自动退出。已有的区域批注可通过侧栏卡片上的 **Explain** 或右键菜单打开解释。区域批注会保留在 Zotero 中，直到你将其删除。

PDF 旁的独立窗口会显示解释，其中可包含排版后的公式和示意图。各要点会标注为 **Visible**（从图像读取）、**Paper**（来自论文正文）或 **Inference**（推断）。如果 **Paper** 要点的引文与本地 PDF 匹配，可点击页码核对上下文。无法确认位置时不显示链接。

点击 **Step by step**、**Example** 或 **Draw** 可起草追问，编辑后点击 **Ask** 或按 Enter 发送。追问参考首次解释和最多三轮最近的问答。点击 **Regenerate**、选择新区域或关闭窗口会清除窗口中的追问。点击 **Stop** 或关闭窗口会请求停止运行。

插件使用当前论文的引擎，以只读分析模式运行。Codex CLI 以附件形式接收图像，Claude Code 打开工作区中的副本。插件也会请求 Antigravity CLI 读取副本，但尚未验证其实际图像读取能力。若 Zotero 没有缓存图像，窗口会说明解释仅依据图注和页面文字。首次解释缓存在当前会话中，区域问答不会加入聊天记录或笔记。如果开启了历史记录并关闭了工作区自动清理，工作区文件中可能保留这些问答。CLI 的记录保留设置单独生效。

### 3. 论文工作台工具

阅读器面板中包含针对当前论文的结构化工作流：

- **Research brief**
- **Compare**
- **Contributions**
- **Limitations**
- **Follow-ups**
- **Save latest to note**
- **Save for collection**
- **Clear cards**

这些工作流的目标是生成适合阅读器面板展示的紧凑结构化结果，而不是冗长的通用聊天回复。

### 4. 代理主导的验证型先行研究发现

点击 **Find verified prior work**，只在需要时填写研究问题。发现功能需要开启 **Allow web search when needed** 的 Codex CLI；其他配置下入口保持禁用并显示原因。当前代理会自行推断主要领域、相邻领域、顶级会议和查询组合，用户无需选择会议。结果分为以下分区：

- **Verified main-conference papers** — 以论文级官方来源高置信确认属于领先会议 main track 的论文
- **Other peer-reviewed work** — 期刊、workshop、Findings、其他 track，或 main-track 状态未确定的已发表工作
- **Frontier / novelty radar** — 用于快速检查最新趋势或想法重合的近期 preprint 与 submission
- **Publication not verified** — 学术索引中有记录、但代理声称的发表情况无法确认的论文。只有存在此类论文时才显示。会议或期刊名称会标明仅为声称，且不会保存到 Zotero

搜索采用标准化学术来源和可复现的工作区工件，但会议判断是开放式的，并非固定 allowlist。ACL、EMNLP、CVPR、NeurIPS、ICLR、ISCA、MICRO、HPCA、ASPLOS、USENIX 系列以及其他领域的适当会议，都可以由代理根据证据选择。你可以打开官方证据和公开评审、请求 review insight、连同证据元数据加入 collection，或将完整结果保存为 Zotero note。

### Critical Read

**Critical Read** 依次引导七步阅读：浏览摘要/图/表，找出核心研究问题，调查先行研究，评估方法，仅根据结果形成独立结论，与作者结论对照，并考虑替代解释。独立判断步骤要求读者先输入；修改早期步骤会使依赖的后续步骤和报告失效。最终报告区分读者观察、论文主张、代理推断和外部发现证据。第 3 步的先行研究检索需要启用网络搜索的 Codex CLI。没有该条件时仍可继续，报告会注明未检索先行研究。

### 5. 自动高亮工作流

插件包含 auto-highlight 流程，用于从当前论文中提取高置信度关键段落，并将其返回到阅读器工作流中。

### 6. Paper Mastery（理解度检查）

阅读器面板中包含 **Paper Mastery** 工作流，用于对当前论文进行多轮苏格拉底式理解度检查：

- AI 每次生成一个聚焦论文核心贡献、方法论或关键假设的开放式问题。
- 用户以自由文本作答，AI 会对每个答案进行评估，并记录对应主题是否被理解。按 Ctrl+Enter（macOS 上为 Cmd+Enter）提交。尚未提交的答案在面板重绘后仍会保留。
- 评分后，在准备下一个问题期间，你的答案、反馈以及未掌握主题的解释会保留在屏幕上。准备好后点击 **Next question** 继续。
- 后续问题可通过不同条件或案例复查容易混淆的概念。生成报告时，系统会要求 AI 区分已纠正的误解、仍未解决的问题和未再次检验的内容。
- 会话结束时，系统会生成一份 Markdown 学习报告，包含强项、需加强之处、关键误解以及推荐重读的内容。

Mastery prompt 要求问题和评估采用严格 JSON。用户回答和历史轮次作为不可信的 JSON 来源数据传入。解析器检查字段、长度和范围，识别字符串与转义，并能恢复带代码围栏的 JSON 响应。

### 7. 面向 CLI 引擎的本地工作区工件

无论使用哪种 CLI，提问时 Paper Pilot 都会为当前论文创建工作区，供 CLI 在回答前读取论文上下文。

所有引擎都会写入的工件：

- `paper.md`
- `paper.json`
- `paper.txt`
- `selection.json`
- `conversation-context.md`（聊天运行）
- `metadata.json`
- `annotations.json`

所有引擎都会额外写入 `CONTEXT_INDEX.md`（文件阅读顺序索引）。发现任务还会准备 `discovery-request.json`、`discovery-plan.json`、`discovery-candidates.json` 与 `discovery-evidence.json`；Codex CLI 另建 `figures/` 目录。

`paper.md` 是结构化 Markdown 视图，`paper.json` 携带结构化 PDF 元素与抽取元数据，`paper.txt` 作为兼容/纯文本回退保留。当 Java 可用时，`paper.md` 和 `paper.json` 由内置的 OpenDataLoader 运行时生成；若结构化抽取不可用，Paper Pilot 会回退到 Zotero `attachmentText` 并在 `metadata.json` 中记录此情况。

这样所选 CLI 就能基于当前论文、选中文本和最近对话历史来回答问题。

## 功能总览

| 领域       | 当前支持                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------- |
| 阅读器聊天 | Zotero Reader 内按论文组织的 AI 聊天                                                           |
| 引擎       | Codex CLI、Claude Code、Antigravity CLI                                                        |
| 论文工作台 | Research brief、compare、contributions、limitations、follow-ups                                |
| 发现       | 代理推断领域/会议，以官方证据验证并分成三个结果分区                                            |
| 批判性阅读 | 读者优先的七个步骤、依赖失效处理与区分来源的最终报告                                           |
| 保存       | 将最新结果保存到 note，将 workbench artifact 保存到 collection                                 |
| 上下文约束 | workspace artifact、基于 OpenDataLoader 的结构化 PDF 上下文、retrieval context、最近对话连续性 |
| 高亮       | 面向关键段落的 auto-highlight 工作流                                                           |
| 理解度检查 | Paper Mastery 多轮理解度检查与 Markdown 学习报告                                               |

## 引擎模式

阅读器、Research Workspace 和 Research Studio 均支持这三种 CLI。实际可用的模型取决于已安装的 CLI 和账号权限。Paper Pilot 的网页搜索和验证型先行研究发现仅支持 Codex CLI。

| 模式              | 适用场景             | 当前优势                                                     |
| ----------------- | -------------------- | ------------------------------------------------------------ |
| `Codex CLI`       | 面向工作区的论文分析 | 本地工作区工件、可恢复执行、模型/沙箱/批准控制、可选网页搜索 |
| `Claude Code`     | 面向工作区的论文问答 | 本地工作区工件、模型/effort/权限模式控制、论文级上下文连续性 |
| `Antigravity CLI` | 面向工作区的论文问答 | 在沙箱中运行 `agy`，部分模型的 ID 包含推理强度               |

### Codex CLI 模式

- 可执行文件发现与校验
- 登录/状态检查
- 工作区可写性检查
- 默认使用 [GPT-6.3 Astra](https://learn.chatgpt.com/docs/models)（`gpt-6.3-astra`），推理强度默认为 `medium`。该模型可选 `persistent`，可能大幅增加 token 用量。仍可选择 GPT-6.2 Sol 和 Astra、GPT-6.1 Terra 和 Sol、GPT-6 与 GPT-5.6，推理强度选项因模型而异。
- sandbox 与 approval 设置
- 可选网页搜索开关
- 与当前论文关联的可恢复追问运行

### Claude Code 模式

Claude Code 使用本地 `claude` CLI 的 print 模式，读取与阅读器聊天和工作台相同的论文工作区。

- 可配置的可执行文件路径
- 默认别名为 `sonnet`，已安装的 CLI 也会解析 `opus`、`haiku` 和 `fable`。固定 ID 包括 `claude-opus-5-6`、`claude-opus-5-5`、`claude-sonnet-5-5`、`claude-haiku-5-5` 和 `claude-fable-5-2`。[Opus 5.6](https://code.claude.com/docs/en/model-config) 需要 Claude Code 2.1.354 或更高版本，Fable 5.2 需要 2.1.321 或更高版本。仍可选择 `claude-fable-5-1`、`claude-opus-5` 和 `claude-sonnet-5`。
- 在设置中手动输入的其他模型 ID（例如 `claude-opus-5-5[1m]` 或 Bedrock/Vertex 模型 ID）会原样传给 CLI；`Opus 5.5`、`claude-opus-5.5` 等手动输入的名称会规范化为 `claude-opus-5-5`，并保留 `[1m]` 等上下文后缀
- 可选的 effort 级别（`low`、`medium`、`high`、`xhigh`、`max`；设置中的 **Claude Code default** 与模型选择器旁的 **default effort** 沿用 Claude Code CLI 默认值），可在设置中或模型选择器旁设置；在引擎弹出面板中保存模型和 effort 后，弹出面板会关闭；仅当已安装 CLI 的 `--help` 列出 `--effort` 时才会传入
- 可配置的 permission mode（仅用于聊天运行）
- 论文级追问上下文连续性
- 面向当前论文的 retrieval/context 组装

### Antigravity CLI 模式

1. 安装 [Antigravity CLI](https://antigravity.google/docs/cli/reference/)。在终端用 `agy login` 登录（CLI 1.5.28 及以上），再运行 `agy models` 查看账号可用的模型 ID。
2. 在 Paper Pilot 中选择 **Antigravity CLI**，按需指定 `agy` 可执行文件路径。默认模型为 `gemini-4-neon-high`。请使用完整 ID，保留其中的推理强度后缀。此模式没有单独的强度选择器。
3. **Antigravity allowed models** 留空时使用内置列表，也可输入以逗号分隔的 ID。内置选项包括 Gemini 4 Neon、Carbon 和 Hydrogen，Orchestrator（Neon、Carbon 和 Argon），以及 Claude Opus 5.5 和 Sonnet 5.5。

已移除的 Gemini CLI 是独立的旧引擎。旧默认值 `gemini_cli` 仍会迁移到 Codex CLI。要使用 `agy`，请手动选择 Antigravity CLI。

## Paper Pilot 如何约束 AI 输出

部分阅读器面板工作流期望的是结构化输出，而不是自由聊天文本。

当前的 prompt surface 包括：

- **Research brief**
- **Agent-led verified research discovery**
- **Public review insight**
- **Critical Read**
- **Paper tools**
- **Paper compare**
- **Auto-highlight**
- **Paper Mastery（理解度检查）**
- **Workspace/chat prompt assembly**

在这些 surface 中，Paper Pilot 会提示模型优先使用当前论文工作区中的全文内容。
元数据和摘要只作为定向或回退上下文；如果只能基于摘要回答并影响信心，输出应
明确说明这一限制。Prompt 还要求区分论文直接主张、面向读者的解释，以及外部/
网页发现；可用时标出章节、页码、图或表。

精确的输出形状与约束可见 [`docs/prompt-contracts.md`](./docs/prompt-contracts.md)。

## 环境要求

- **Zotero 7、8、9、10 或 11**。Paper Pilot 从 1.0.6 版开始支持 Zotero 11。
- 开发用 **Node.js 22.18+**
- 用于依赖与构建的 **npm**
- **Java 11+** 用于 OpenDataLoader 结构化 PDF 提取；使用附件文本回退时可选
- 阅读器和 Research Workspace AI 至少需要一个已认证的本地 CLI：
  - **Codex CLI**
  - **Claude Code**
  - **Antigravity CLI**

阅读器和 Research Workspace AI 需要已认证的本地 CLI。Studio 编辑无需 CLI，Studio AI 也可使用兼容的回环模型。Java 用于结构化提取；不可用时回退到附件文本。

## 开发快速开始

安装依赖：

```bash
npm install
```

运行测试：

```bash
npm test
```

构建插件：

```bash
npm run build
```

OpenDataLoader 打包说明：

- `npm run build` 会在打包 xpi 之前，将 OpenDataLoader JAR 复制到 `addon/chrome/content/vendor/opendataloader/`
- 构建产物会包含该 JAR，但运行时仍需要本地 Java 运行环境来执行

`npm start`、`npm run build` 与 `npm run release` 通过 [`scripts/prepare-opendataloader.mjs`](./scripts/prepare-opendataloader.mjs) 自动把 OpenDataLoader 运行时 JAR 内置到插件中。

本地 CLI 运行需要带有 `/bin/zsh` 和标准进程工具的 Unix 环境，不支持原生 Windows。
运行 `bash scripts/doctor.sh .` 可检查登录 shell 中的 CLI 路径、版本和可确认的认证状态。
第二个参数可指定 Zotero 配置目录，以比较缓存提取运行时与内置版本。
Research Workspace 会记录运行时固定的 CLI 模型、推理级别和响应语言。源文件变化会使结果过期；恢复任务只复用源指纹、上下文投影和执行设置均
一致的单元。Codex 允许模型列表同时限制选择器和实际运行的模型。留空时使用内置列表，也可手动添加包含版本和系列名的新 GPT 模型 ID。上一版的完整默认列表会自动更新，自定义列表和已选的受支持固定模型会保留。

## 创建 GitHub 发布

发布流程以标签为准。请始终让包版本与标签保持一致：

1. 在 `main` 上把 `package.json` 和 `package-lock.json` 更新到目标发布版本。
2. 将这次版本更新合并到 `main`。
3. 创建并推送匹配的标签，例如 `git tag "v<version>" && git push origin "v<version>"`。
4. Release 工作流现在会在发布前运行 `scripts/check-release-tag-version.mjs`。如果 ref 名称与 `v${package.json.version}` 不完全一致，会立即失败。

如果使用 `workflow_dispatch`，也必须从匹配的发布标签 ref 运行。分支 ref 会被同一个校验拒绝。

## 构建输出

构建成功后，会在 `build/` 中生成 Zotero 插件包。

常见输出包括：

- `build/paper-pilot.xpi`
- `build/update.json`
- `build/update-beta.json`

## 在 Zotero 中安装

1. 运行 `npm run build` 构建项目。
2. 打开 Zotero。
3. 按照 Zotero 的插件安装流程安装生成的 `.xpi`。
4. 如有需要，重启 Zotero。
5. 打开一个 PDF 附件，确认 **Paper Pilot** 阅读器面板已出现。
6. 对当前论文进行一次提问，确认最新的 workspace 中同时生成了 `paper.md`、`paper.json` 与 `paper.txt`。
7. 查看 `metadata.json`：Java 可用时 `extractionMethod` 应为 `opendataloader-pdf`，使用回退时应为 `zotero-attachment-text`。

## 首次运行检查清单

安装 `.xpi` 后，可按以下最短路径验证插件是否正常工作：

1. 登录所选 CLI，并按需在 Zotero 设置中指定可执行文件路径。
2. 在 Zotero Reader 中打开一个 PDF 附件。
3. 打开 **Paper Pilot** 面板。
4. 选择 **Codex CLI**、**Claude Code** 或 **Antigravity CLI**。
5. 针对当前论文提出一个问题。
6. 试用一个结构化工作台操作，例如 **Research brief** 或 **Compare**。

## 配置说明

当前设置界面包含以下分区：

- **General**
- **Claude Code**
- **Codex CLI**
- **Antigravity CLI**
- **Workspace**（三种引擎共用的 workspace root 与 auto-clean）
- **Retrieval**（chunk size、overlap 和 top-k 位于默认折叠的 **Advanced retrieval** 分组）
- **Privacy**（一个 **Session history** 选项：**Save prompts and responses**、**Save prompts only** 或 **Do not save session history**）
- **Research Studio** (本地编译器路径与 Python 内核环境)

当前需要注意的点：

- Paper Pilot 的界面始终使用英文，包括 Critical Read 和 Claim Ledger 的控件，不受 Zotero 显示语言影响。
- 响应语言会被规范化为 **English**、**Korean** 或 **Chinese**
- 韩语回答默认使用自然的韩语句子，同时保留论文或问题中的英语专业术语；需要术语的韩语译法时，可以明确要求。
- 响应语言适用于新回答、生成的内容和 Critical Read 报告。已保存的正文保留原文。Studio 学术稿件默认使用英语，除非另有明确要求。
- 运行时代码已经读取了许多与引擎、retrieval、workspace、privacy 相关的设置
- 结构化 PDF 抽取使用内置的 OpenDataLoader JAR；Java 或运行时抽取不可用时会回退到 Zotero `attachmentText`
- 所有设置路径在真实运行环境中的 QA 仍是剩余工作的一部分

## 典型使用流程

1. 在 Zotero Reader 中打开 PDF。
2. 打开 **Paper Pilot** 面板。
3. 选择 **Codex CLI**、**Claude Code** 或 **Antigravity CLI**。
4. 针对论文提问。
5. 如有需要，可通过选中文本或批注操作生成下一条 prompt。
6. 使用工作台按钮生成 brief、compare、contributions、follow-ups 等结构化结果。
7. 在需要时将有价值的结果保存到 note 或 collection-linked artifact 中。

## 项目结构

```text
addon/      Zotero 插件清单、语言资源、设置界面、静态资源
src/        阅读器 UI、引擎集成、上下文、工具与工作流的 TypeScript 源码
test/       针对 prompt 构造、解析、存储与工作流逻辑的 Node 回归测试
docs/       手动 QA 清单、prompt contract 与补充产品文档
scripts/    构建/发布 CLI、OpenDataLoader 准备、发布标签检查与环境诊断
build/      生成的插件构建产物
```

关键源码区域：

- `src/modules/readerPane.ts` — 主阅读器面板 UI 与工作流连接
- `src/modules/codex/` — Codex CLI 执行、状态、解析与命令构建
- `src/modules/claude/` — Claude Code 执行流程
- `src/modules/agy/` — Antigravity CLI 执行、模型选项与 stream-json 输入输出处理
- `src/modules/context/` — 论文上下文收集与工作区工件生成
- `src/modules/researchWorkspace/` — 项目来源、证据、多论文分析及持久化
- `src/modules/studio/` — 项目文档、助手、笔记本、编译器、参考文献及项目包
- `src/modules/autoHighlight/` — 高亮提取工作流
- `src/modules/paperTools.ts` — 结构化 contribution/limitation/follow-up prompt
- `src/modules/researchBrief.ts` — 面向单篇论文的紧凑 brief 生成
- `src/modules/discovery/` — 代理主导的搜索计划、provider 检索、证据验证、解析与排序
- `src/modules/relatedRecommendations.ts` — 验证型发现工作流与 Zotero collection 集成
- `src/modules/criticalRead/` — 读者优先的七步分析与报告工作流
- `src/modules/paperCompare.ts` — 有边界的多论文比较流程

## 验证

当前仓库已经包含对以下核心逻辑的自动化验证：

- 引擎模式选择
- Codex 命令构建与 shell 行为
- 工作区工件生成
- research brief 解析
- paper tool 解析
- related-paper recommendation 解析
- compare 与 artifact 保存流程
- auto-highlight 解析/匹配
- discovery、Critical Read、会话持久化与 Research Workspace 合约

本地验证使用的核心命令：

```bash
npm test
npm run build
```

但在 Zotero 内部的真实运行时验证仍然必需。请使用 [`docs/manual-qa.md`](./docs/manual-qa.md)。

## 已知限制

- 项目目前尚未宣称完全达到生产可用状态。
- [运行时记录](./docs/manual-qa.md)涵盖 Zotero 7 至 11 的启动和设置检查，以及 Zotero 11 的多窗口、文献库标签页和阅读器操作。Zotero 11 测试使用了本地模拟 CLI。

## 路线图

基于当前仓库状态，近期优先事项包括：

- 按照 [`docs/manual-qa.md`](./docs/manual-qa.md) 完成真实 Zotero 运行时 QA
- 在 [`docs/images/`](./docs/images/README.md) 下补充截图与简短演示资产
- 在更多真实安装/运行环境中扩大验证范围
- 持续让文档与阅读器面板工作流保持一致

## 参与贡献

欢迎贡献。

关于环境准备、工作方式与文档约定，请参见 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。

## 许可证

本项目采用 **AGPL-3.0-or-later** 许可证。

## 其他文档

- [`docs/images/README.md`](./docs/images/README.md)
- [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- [`docs/manual-qa.md`](./docs/manual-qa.md)
- [`docs/architecture.md`](./docs/architecture.md)
- [`docs/prompt-contracts.md`](./docs/prompt-contracts.md)
- [`docs/research-studio-spec.md`](./docs/research-studio-spec.md)
- [`docs/academic-drafting.md`](./docs/academic-drafting.md)
- [`docs/chat-context-evaluation.md`](./docs/chat-context-evaluation.md)
