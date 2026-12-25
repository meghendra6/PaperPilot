# Paper Pilot for Zotero 7-11

> Languages: [English](./README.md) | [한국어](./README.ko.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md)

**Paper Pilot 可將 Zotero 7-11 PDF 閱讀器變成 AI 驅動的論文工作台。**

Paper Pilot 是一個面向 Zotero 7-11 PDF 閱讀器的 AI 閱讀工作台。它直接在 Zotero 中提供以論文為範圍的聊天面板、結構化論文工具、由代理主導並驗證出版狀態的先行研究探索，以及基於本地 CLI 的 AI 執行能力。

![Zotero 7-11](https://img.shields.io/badge/Zotero-7--11-cc2936) ![Node 22.18+](https://img.shields.io/badge/Node-22.18%2B-339933) ![Java 11+](https://img.shields.io/badge/Java-11%2B-007396) ![License](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue) ![Engines](https://img.shields.io/badge/Engines-Codex%20CLI%20%7C%20Claude%20Code%20%7C%20Antigravity%20CLI-6f42c1)

## Research Studio

專案的 **Open Studio** 視窗（Research Studio）提供本機原格式文件、DOCX 編輯器、Markdown/原始碼、
資料表與可執行筆記本。專案助手記錄所選檔案的版本，並逐項審核修改建議。
可選擇 Codex CLI、Claude Code、Antigravity CLI 或本機回環模型端點。網路推論須明確
執行，API 金鑰只保留在開啟的視窗中。筆記本須在設定中指定已安裝
`jupyter-client` 和 `ipykernel` 的 Python 環境；R 另須 `IRkernel`。
程式碼僅在點擊 Run 後以本機帳戶權限執行。

上述功能已在原始碼中實作。驗證範圍按建置、模型與格式區分；瀏覽器檢查不能
取代原生 Zotero 或 Word 往返驗證。參見[完整範圍與驗證約定](./docs/research-studio-spec.md)
及[執行階段檢查清單](./docs/manual-qa.md)。

本機 PDF 建置使用已安裝的 Tectonic（`.tex`）、Typst（`.typ`）或 MyST 加 Typst（Markdown），可在設定中指定路徑。缺少的套件或範本可能需要下載。本機專案封裝包含每份文件的目前版本、96 MiB 限額內盡可能多的近期版本歷史、對話與歷史研究快照；還原至新專案後須明確重新連結 Zotero 來源。Zotero 附件原件與執行環境另行管理。DOCX 支援 Word 引用欄位及明確的 CSL 更新；在 Word 中更新時使用 Word 的格式引擎。雲端協作及同步暫緩實作。

Studio 也提供 Word 註腳、章節附註、目錄與標號欄位、套用前修改 AI 建議、筆記本輸出來源檢查及專案連結檢視。重新命名會原子更新支援的字面路徑，不推測程式動態產生的路徑。輸出檢查顯示來源儲存格、輸出或擷取輸入的變更。Zotero 參考文獻可透過 Research Workspace 開啟目前已驗證的支持段落。

開啟 DOCX 或已儲存的期刊範本，選擇 **Assistant → Draft paper**，選取來源檔案並輸入主題、文章類型和期刊要求後傳送。連接的模型會提出可審閱的草稿；套用後以標題、章節和正文樣式附加段落並儲存新版本，保留原有內容。缺少證據與引用會保留明確的預留文字；透過 References 加入動態引用欄位。參閱[論文草稿指南](./docs/academic-drafting.md)。 論文預設使用學術英語，不受請求或來源語言影響；對話和說明使用使用者的語言。只有明確要求時才改用其他論文語言。

**New document** 按用途分組格式，提供 Blank、內建與已儲存範本，並預覽檔名。助理始終顯示 provider 與模型選擇器，可從 History 恢復對話，並在輸入框上方增刪脈絡檔案標籤。

## 聊天工作流程

在空白對話中，點選 **Paper overview** 即可直接在閱讀器面板中查看 AI 產生的論文概覽。點選 **Reading map** 瀏覽原文，或從 **Tools** 開啟工作台、相關論文和過去的對話。 在地圖中選擇 **Trace argument**，可請 AI 說明研究問題、方法、證據與限制之間的關係。

- **針對選取的段落提問。** 輸入框上方的預覽會隨 PDF 中選取的內容更新。點選 **Pin** 可為下次提問固定目前的段落，點選 **Whole PDF** 改為針對全文提問，點選 **Follow** 恢復跟隨選取範圍。等待回答時仍可起草下一個問題或使用 **/ Actions** 產生提問草稿。
- **在對話中深入閱讀。** 展開最新回答下的 **Follow up**，選擇 **Simpler** 取得淺白說明、**Example** 查看逐步範例、**Evidence** 核對論文依據與限制，或用 **Quiz me** 取得一道應用題。選擇後會立即送出追問，沿用原問題的前 320 個字元和原段落，保留草稿與新選取的內容。直接在對話中作答即可。
- **對話選項。** 點選 **Study** 旁的 **⋯** 可調整回答長度、查看上下文資訊、開啟 **Search**，有可繼續的對話時還可選擇 **Resume**。收合選單後仍會顯示選取的段落和警告。
- **回到上次提問的位置。** 點選問題上的頁碼可回到原文。**Search** 可在這篇論文的目前對話或已儲存的對話中搜尋訊息與段落。**Resume** 可開啟最近一次提問時記錄的頁面與已有的回答。**Summarize chat** 能整理關鍵概念和待解決的問題，僅儲存提問時無法使用。空白對話中的 **Resume reading** 可重新開啟最近儲存的對話。
- **核對依據。** 點選引文按鈕時，外掛會先在 PDF 中重新比對引文。比對相符只能確認位置，請對照上下文核實 AI 的解讀。**Retry** 沿用原始 PDF 和執行設定。透過訊息的 **More** 還可以編輯問題、從回答分支、固定脈絡或向專案傳送比較問題。

### 整理目前 PDF 的術語和問題

- **Study → Map** 列出從原文擷取的章節、圖表標題及帶編號的公式。展開項目可跳至原文或請 AI 解釋。擷取文字時可能遺漏部分項目，掃描檔尤其如此。
- 在 **Explain it yourself** 中用自己的話說明研究問題、作者的推理、具體證據和結論的適用條件。可用 **Hint** 取得提示，有 **Check the paper** 時可對照原文。展開選取的段落或地圖項目即可練習對應的問題。例如，針對公式可說明意義和符號、重現一步推導，再檢驗一個特殊情況。
- 用 **Review answers** 修改答案，或用 **Copy notes** 複製筆記。草稿不會自動儲存。點選 **Check with AI** 才會把已作答的部分送到目前論文的對話中，沿用一般對話記錄設定。
- 在圖、表、演算法或公式下點選 **Mentions**，可查看內文明確引用該編號的段落，最多 12 處。本機搜尋只涵蓋擷取的文字，可能有遺漏。可辨識 `Eq. (3)`，會略過單獨出現的 `(3)`。
- 在 **More → Add to glossary** 中編輯術語或符號、在本文中的含義和張量形狀（選填）。儲存前請確認連結的原文。同一符號有不同含義時可分別儲存，在 **Study → Glossary** 中查閱。
- 在 **Glossary → Practice** 中先回想篩選出的術語含義，再點 **Reveal** 核對儲存的釋義與原文。選擇 **Got it** 或 **Again**，最後用 **Retry missed** 只複習未掌握的項目。練習在本機進行，不儲存成績。
- 點選 **More → Review later**，確認要回顧的問題後儲存。在 **Study → Review** 中可查看原文或仍可用的相關回答，重新提問，將問題標為已解決或刪除。

選擇 **Save prompts and responses** 後，術語與待回顧的問題會依可辨識的 PDF 版本儲存在本機。它們與對話記錄分開儲存，請在 **Study** 中個別刪除。選擇其他歷史記錄設定或無法辨識 PDF 版本時，這些項目會在 Zotero 重新啟動後消失。

### 用圖理解論文

試著問「畫出核寬度變化時權重的分布，讓我能自己調整寬度」。AI 可以在公式與引文之間自由組合曲線、圖形、文字和圖層，還能加入滑桿或逐步展示過程。輸入 `/draw` 後按 Enter 即可編輯提問。拖曳三維張量或將焦點移至 **Rotate** 並按左右方向鍵即可旋轉。

點選 **Expand** 放大圖形後，仍可操作 PDF。拖曳標題可移動圖形視窗，用 **Pen** 加上的標記會在關閉視窗後消失。在聊天回答的 **More → Save to note** 中，可選擇將目前畫面以靜態 PNG 連同圖形說明一起儲存。**Copy** 會保留繪圖指令文字。重新開啟完整歷史記錄時，圖形會還原到初始設定。

請對照論文核實 AI 示意圖與範例數值。檢視器會阻擋指令碼和外部資源。若圖片無法顯示，可展開查看原始文字或要求重新繪製。

### 專案與對話記錄

專案收件匣可儲存尚無 PDF 的探索候選。請明確連結既有項目與特定 PDF，再分別管理篩選、閱讀進度及理解程度。不必重新選取文獻庫項目，也可從專案已儲存成員繼續工作。

草稿只保留在記憶體中。歷史記錄設定也適用於對話中繼資料。僅儲存提問時，後續脈絡中不包含 AI 摘要及固定的回答。CLI 個別管理其歷史記錄。可用的引擎取決於已安裝的 CLI 和帳戶。執行失敗時，外掛會回報錯誤，不會自動切換引擎。參見[架構](./docs/architecture.md#chat-request-identity-and-continuity)、[評估](./docs/chat-context-evaluation.md)及[執行時檢查表](./docs/manual-qa.md)。

## 快速總覽

- 直接在 Zotero Reader 中使用 AI 聊天
- 可選擇 **Codex CLI**、**Claude Code** 或 **Antigravity CLI**
- 面向 brief、compare、contributions、limitations、follow-ups 的結構化論文工作台
- 透過 **OpenDataLoader PDF** 擷取結構化 PDF 工作區
- 使用 Codex CLI 網頁搜尋探索先行研究，依據官方出版證據分為三個結果分區
- **Critical Read** — 讀者先判斷的七步批判性閱讀流程與最終報告
- 支援 auto-highlight 與可持久化的論文級會話歷史
- **Paper Mastery** — 多輪蘇格拉底式理解度檢查，並產出 Markdown 學習報告
- [手動 QA 文件](./docs/manual-qa.md)記錄了自動化測試與 Zotero 7 至 11 的重點驗證。完整的版本與引擎組合仍需手動測試。

## 整合式 Research Workspace

Research Workspace 已內建於 Paper Pilot，並共用同一套本機引擎選擇、論文擷取與執行生命週期。無論選取零篇、一篇或多篇項目，持久的非模態專案視窗都可繼續使用，並提供篩選、claim–evidence ledger、比較、稽核、mastery、引用工作流程、引用/參考文獻健康檢查、矛盾/缺口審閱、專案級匯出、本機 Living Review 變更收件匣，以及五種可編輯的專案範本。專案範本 preset 只會強調建議的 capability，不會自動執行分析或隱藏其他 capability；匯出會保留不可變的範本快照與目前 assumptions。Citation & Reference Health 會根據目前儲存的引用、方法學與可重現性 artifact、本機 Zotero 更正/撤稿中繼資料訊號，以及可選的有界草稿摘錄建立本機檢查清單，且不會產生彙總 truth score。Living Review 僅檢查 Zotero 附件與註解中繼資料，不讀取正文，也不呼叫模型或網路服務。安全的 Zotero collection/tag 同步只會在完整 preview 與綁定該 preview 的 approval token 之後，向既有 collection 和既有 tag 執行單向新增；它會在 transaction 前寫入獨立的 revisioned receipt，並在 Zotero transaction 不可用時 fail closed。Undo 只移除 receipt 所擁有的新增，不會建立或刪除 Zotero item、collection 或 tag，也不會寫入 bibliographic field、PDF、note、attachment 或 annotation。可從 **Tools → Open Research Workspace…**、資料庫項目右鍵選單或 Workbench 中的 **Research Workspace** 按鈕開啟。分析執行期間離開專案或關閉視窗時，會在取消前先確認。部分失敗的執行會列出失敗的論文並提供 **Resume**，已封存的專案可以開啟與還原。只需安裝一個 Paper Pilot XPI；不再提供 companion 外掛或 Research Monitor。

在使用中或已封存的專案卡片或 **Settings** 中選擇 **Delete project…**，可永久刪除專案及其 Studio 文件、版本、對話、分析結果、專案管理的匯出檔案，以及確認歸屬的執行與暫存檔案。刪除會等待進行中的操作和程序停止；取消關閉尚未儲存變更的 Studio 視窗也會中止刪除。清理失敗後可從專案清單重試。Zotero 原始項目和附件、另存的檔案及共用快取會保留。舊版本未記錄專案歸屬的平面匯出檔案和暫存工作目錄無法安全識別，因此會保留。

### 快速開始

1. 在 Zotero 資料庫中選取最多 12 篇附有 PDF 的論文，按右鍵選擇 **Open Research Workspace…**。
2. 在 **Selected in Zotero** 中選擇 **Create project with N papers**，或把論文加入既有專案。Paper Pilot 此時在本機讀取 PDF，尚不執行模型。
3. 專案在 **Analyze** 分頁開啟，分析工具已準備就緒。可以比較論文、產生 Evidence Matrix、綜合回答問題或稽核單篇論文。每個結果都儲存在 **Results** 中。
4. **Papers** 包含閱讀進度與篩選，**Checks** 包含矛盾、引用健康與 Living Review 檢查，**Settings** 包含專案資訊、匯出與 Zotero 同步。
5. 選擇 **Open Studio**，在 Research Studio 中撰寫專案成果：草稿、來自專案 Zotero 論文的引用、筆記本與專案助理。

## 截圖與示範

[Studio 截圖](./docs/research-studio-spec.md#studio-navigation)展示了 2026-10-24 在 Chrome 中使用合成專案檢查的助理與 New document 對話框。原生 Zotero 的視覺與鍵盤檢查仍須獨立進行。新增或更新截圖請遵循[截圖指南](./docs/images/README.md)。

## 目前狀態

Paper Pilot 仍在積極開發中。

目前已具備：

- 核心邏輯已有自動化測試覆蓋
- 可以產生 Zotero 外掛的正式建置產物
- 閱讀器面板中的聊天、論文工具、推薦與高亮工作流已經存在

在可被視為完全可用於正式環境之前，仍需要：

- 在真實 Zotero 7-11 執行環境中完成端對端手動 QA
- 在更多真實使用者環境中驗證安裝與執行情況

目前的執行時檢查清單請見 [`docs/manual-qa.md`](./docs/manual-qa.md)。

## 外掛可以做什麼

### 1. 閱讀器內 AI 聊天

- 在 Zotero 閱讀器／條目面板中加入 AI 面板
- 將對話限制在目前論文範圍內
- 支援依論文切換 Codex CLI、Claude Code 與 Antigravity CLI
- 依照歷史記錄設定，追問時使用同一 PDF 版本的近期提問、固定內容及對話摘要
- 支援透過 **Past sessions** 重新開啟、重新命名、刪除，或清空目前論文的已儲存會話
- **New session** 會保留目前會話，並為同一篇論文開啟一個空白新草稿；若目前的歷史設定不會保留 Critical Read 或 Paper Mastery 的進度，會先請求確認

### 2. 閱讀器中的論文脈絡操作

在 PDF 中選取文字後可直接使用 **Explain**、**Translate** 與 **Ask AI**。展開 **⋯** 可使用 **Summarize**、**Trace concept**（尋找最早能定位的定義和主要用法）、**Show evidence**（尋找支持或限制論點的證據）與 **Find prior work**。

**Explain** 先簡短說明術語、句子、段落、公式或實驗結果的含義及其在論文中的作用。展開解釋下方的 **Follow up**，選擇 **Simpler**、**Example**、**Math**、**Evidence**、**Draw**、**Trace concept** 或 **Quiz me**，即可針對原段落追問，並保留草稿和新選取的內容。**Math** 會請 AI 講解公式背後的直覺、符號、已知維度、中間步驟及用途，並區分範例數值與論文報告的結果。按右鍵點選文字註解可提問、摘要或解釋。

在 PDF 中選取單字或短語，點擊 **Naver Dictionary**，即可在 Zotero 的獨立詞典視窗中查看匹配的詞頭、音標、最多三個釋義及詞典來源。詞形變化可能顯示對應的原形詞頭。詞典視窗開啟時可繼續閱讀 PDF；查詢其他詞語會更新同一視窗。按 **Esc** 或 **Close dictionary** 可關閉。只有點擊 **More on Naver** 才會開啟外部瀏覽器。此功能需要連線，只傳送選取的查詢文字，不執行 AI，也不在 Paper Pilot 歷史記錄中儲存結果。按鈕適用於不超過 80 個字元且不超過 8 個單字的選取範圍。此功能使用 Naver 內部搜尋回應，可能受格式變化影響；錯誤和無匹配狀態會在彈窗內顯示，錯誤時可重試。

要解釋圖、表或公式，請點選 PDF 工具列的 **Explain figure, table, or equation**，然後框選區域。Zotero 僅為這次操作切換到 **Select Area**，隨後還原原本的工具。再次點選按鈕或按 **Esc** 可取消，兩分鐘後也會自動退出。已有的區域註解可透過側欄卡片上的 **Explain** 或右鍵選單開啟解釋。區域註解會保留在 Zotero 中，直到你將它刪除。

PDF 旁的獨立視窗會顯示解釋，其中可包含排版後的公式與示意圖。各重點會標示為 **Visible**（從影像讀取）、**Paper**（來自論文內文）或 **Inference**（推論）。如果 **Paper** 重點的引文與本機 PDF 相符，可點選頁碼核對上下文。無法確認位置時不顯示連結。

點選 **Step by step**、**Example** 或 **Draw** 可起草追問，編輯後點選 **Ask** 或按 Enter 傳送。追問會參考首次解釋和最多三輪最近的問答。點選 **Regenerate**、選取新區域或關閉視窗會清除視窗內的追問。點選 **Stop** 或關閉視窗會要求停止執行。

外掛使用目前論文的引擎，以唯讀分析模式執行。Codex CLI 以附件形式接收影像，Claude Code 開啟工作區中的副本。外掛也會請 Antigravity CLI 讀取副本，但尚未驗證其實際影像讀取能力。如果 Zotero 沒有快取影像，視窗會說明解釋僅根據圖說與頁面文字。首次解釋暫存在目前的工作階段，區域問答不會加入聊天記錄或筆記。若開啟了歷史記錄並關閉工作區自動清理，工作區檔案中可能保留這些問答。CLI 的記錄保留設定會個別生效。

### 3. 論文工作台工具

閱讀器面板中包含針對目前論文的結構化工作流：

- **Research brief**
- **Compare**
- **Contributions**
- **Limitations**
- **Follow-ups**
- **Save latest to note**
- **Save for collection**
- **Clear cards**

這些工作流的目標是產生適合閱讀器面板顯示的緊湊結構化結果，而不是冗長的一般聊天回覆。

### 4. 代理主導的驗證型先行研究探索

點選 **Find verified prior work**，只在需要時填寫研究問題。探索功能需要開啟 **Allow web search when needed** 的 Codex CLI；其他設定下入口會保持停用並顯示原因。當前代理會自行推斷主要領域、相鄰領域、頂級會議和查詢組合，使用者無需選擇會議。結果分為以下分區：

- **Verified main-conference papers** — 以論文級官方來源高信心確認屬於領先會議 main track 的論文
- **Other peer-reviewed work** — 期刊、workshop、Findings、其他 track，或 main-track 狀態未確定的已發表工作
- **Frontier / novelty radar** — 用於快速檢查最新趨勢或想法重合的近期 preprint 與 submission
- **Publication not verified** — 學術索引中有紀錄、但代理聲稱的發表情況無法確認的論文。只有存在此類論文時才顯示。會議或期刊名稱會標明僅為聲稱，且不會儲存到 Zotero

搜尋採用標準化學術來源和可重現的工作區產物，但會議判斷是開放式的，並非固定 allowlist。ACL、EMNLP、CVPR、NeurIPS、ICLR、ISCA、MICRO、HPCA、ASPLOS、USENIX 系列以及其他領域的適當會議，都可由代理依證據選擇。你可以開啟官方證據和公開評審、請求 review insight、連同證據後設資料加入 collection，或將完整結果儲存為 Zotero note。

### Critical Read

**Critical Read** 依序引導七步閱讀：瀏覽摘要／圖／表、找出核心研究問題、調查先行研究、評估方法、僅根據結果形成獨立結論、與作者結論對照，以及考慮替代解釋。獨立判斷步驟要求讀者先輸入；修改早期步驟會使相依的後續步驟和報告失效。最終報告區分讀者觀察、論文主張、代理推斷和外部探索證據。第 3 步的先行研究檢索需要啟用網路搜尋的 Codex CLI。沒有該條件時仍可繼續，報告會註明未檢索先行研究。

### 5. 自動高亮工作流

外掛包含 auto-highlight 流程，用於從目前論文中擷取高信心的關鍵段落，並將其回饋到閱讀器工作流中。

### 6. Paper Mastery（理解度檢查）

閱讀器面板中包含 **Paper Mastery** 工作流，用於對目前論文進行多輪蘇格拉底式理解度檢查：

- AI 每次產生一個聚焦論文核心貢獻、方法論或關鍵假設的開放式問題。
- 使用者以自由文字回答，AI 會對每個回答進行評估，並記錄對應主題是否已被理解。按 Ctrl+Enter（macOS 上為 Cmd+Enter）送出。尚未送出的回答在面板重繪後仍會保留。
- 評分後，在準備下一個問題期間，你的回答、回饋以及未掌握主題的說明會保留在畫面上。準備好後點擊 **Next question** 繼續。
- 後續問題可透過不同條件或案例複查容易混淆的概念。產生報告時，系統會要求 AI 區分已修正的誤解、仍未解決的問題和未再次檢驗的內容。
- 會話結束時，系統會產生一份 Markdown 學習報告，包含強項、需加強之處、主要誤解以及建議重讀的內容。

Mastery prompt 要求問題與評估採用嚴格 JSON。使用者回答與歷史回合作為不可信的 JSON 來源資料傳入。解析器檢查欄位、長度與範圍，辨識字串與跳脫字元，並能復原帶程式碼圍欄的 JSON 回應。

### 7. 面向 CLI 引擎的本地工作區產物

無論使用哪種 CLI，提問時 Paper Pilot 都會為目前論文建立工作區，供 CLI 在回答前讀取論文脈絡。

所有引擎都會寫入的產物：

- `paper.md`
- `paper.json`
- `paper.txt`
- `selection.json`
- `conversation-context.md`（聊天執行）
- `metadata.json`
- `annotations.json`

所有引擎都會額外寫入 `CONTEXT_INDEX.md`（檔案閱讀順序索引）。探索任務還會準備 `discovery-request.json`、`discovery-plan.json`、`discovery-candidates.json` 與 `discovery-evidence.json`；Codex CLI 另建 `figures/` 目錄。

`paper.md` 是結構化 Markdown 視圖，`paper.json` 記錄結構化 PDF 元素與擷取後設資料，`paper.txt` 作為相容／純文字退路保留。當 Java 可用時，`paper.md` 和 `paper.json` 由內建的 OpenDataLoader 執行時產生；若結構化擷取不可用，Paper Pilot 會退回到 Zotero `attachmentText`，並在 `metadata.json` 中記錄此情況。

這讓所選 CLI 可以根據目前論文、選取內容與最近對話歷史來回答問題。

## 功能總覽

| 領域       | 目前支援                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------- |
| 閱讀器聊天 | Zotero Reader 內以論文為範圍的 AI 聊天                                                       |
| 引擎       | Codex CLI、Claude Code、Antigravity CLI                                                      |
| 論文工作台 | Research brief、compare、contributions、limitations、follow-ups                              |
| 探索       | 代理推斷領域／會議，以官方證據驗證並分成三個結果分區                                         |
| 批判性閱讀 | 讀者優先的七個步驟、相依失效處理與區分來源的最終報告                                         |
| 儲存       | 將最新結果儲存到 note，將 workbench artifact 儲存到 collection                               |
| 脈絡約束   | workspace artifact、基於 OpenDataLoader 的結構化 PDF 脈絡、retrieval context、最近對話連續性 |
| 高亮       | 面向關鍵段落的 auto-highlight 工作流                                                         |
| 理解度檢查 | Paper Mastery 多輪理解度檢查與 Markdown 學習報告                                             |

## 引擎模式

閱讀器、Research Workspace 和 Research Studio 均支援這三種 CLI。實際可用的模型取決於已安裝的 CLI 和帳號權限。Paper Pilot 的網頁搜尋和驗證型先行研究探索僅支援 Codex CLI。

| 模式              | 適用場景             | 目前優勢                                                       |
| ----------------- | -------------------- | -------------------------------------------------------------- |
| `Codex CLI`       | 面向工作區的論文分析 | 本地工作區產物、可恢復執行、模型／沙箱／批准控制、可選網頁搜尋 |
| `Claude Code`     | 面向工作區的論文問答 | 本地工作區產物、模型／effort／權限模式控制、論文級脈絡連續性   |
| `Antigravity CLI` | 面向工作區的論文問答 | 在沙箱中執行 `agy`，部分模型的 ID 包含推理強度                 |

### Codex CLI 模式

- 可執行檔發現與驗證
- 登入／狀態檢查
- 工作區可寫性檢查
- 預設使用 [GPT-6.3 Astra](https://learn.chatgpt.com/docs/models)（`gpt-6.3-astra`），推理強度預設為 `medium`。該模型可選 `persistent`，可能大幅增加 token 用量。仍可選擇 GPT-6.2 Sol 和 Astra、GPT-6.1 Terra 和 Sol、GPT-6 與 GPT-5.6，推理強度選項因模型而異。
- sandbox 與 approval 設定
- 可選網頁搜尋切換
- 與目前論文綁定的可恢復追問執行

### Claude Code 模式

Claude Code 使用本機 `claude` CLI 的 print 模式，讀取與閱讀器聊天和工作台相同的論文工作區。

- 可設定的可執行檔路徑
- 預設別名為 `sonnet`，已安裝的 CLI 也會解析 `opus`、`haiku` 和 `fable`。固定 ID 包括 `claude-opus-5-6`、`claude-opus-5-5`、`claude-sonnet-5-5`、`claude-haiku-5-5` 和 `claude-fable-5-2`。[Opus 5.6](https://code.claude.com/docs/en/model-config) 需要 Claude Code 2.1.354 或更新版本，Fable 5.2 需要 2.1.321 或更新版本。仍可選擇 `claude-fable-5-1`、`claude-opus-5` 和 `claude-sonnet-5`。
- 在設定中手動輸入的其他模型 ID（例如 `claude-opus-5-5[1m]` 或 Bedrock/Vertex 模型 ID）會原樣傳給 CLI；`Opus 5.5`、`claude-opus-5.5` 等手動輸入的名稱會正規化為 `claude-opus-5-5`，並保留 `[1m]` 等脈絡後綴
- 可選的 effort 等級（`low`、`medium`、`high`、`xhigh`、`max`；設定中的 **Claude Code default** 與模型選擇器旁的 **default effort** 沿用 Claude Code CLI 預設值），可在設定中或模型選擇器旁設定；在引擎彈出面板中儲存模型與 effort 後，彈出面板會關閉；僅當已安裝 CLI 的 `--help` 列出 `--effort` 時才會傳入
- 可設定的 permission mode（僅用於聊天執行）
- 論文級追問脈絡連續性
- 面向目前論文的 retrieval/context 組裝

### Antigravity CLI 模式

1. 安裝 [Antigravity CLI](https://antigravity.google/docs/cli/reference/)。在終端機用 `agy login` 登入（CLI 1.5.28 以上），再執行 `agy models` 查看帳號可用的模型 ID。
2. 在 Paper Pilot 中選擇 **Antigravity CLI**，視需要指定 `agy` 執行檔路徑。預設模型為 `gemini-4-neon-high`。請使用完整 ID，保留其中的推理強度後綴。此模式沒有獨立的強度選擇器。
3. **Antigravity allowed models** 留空時使用內建清單，也可輸入以逗號分隔的 ID。內建選項包括 Gemini 4 Neon、Carbon 和 Hydrogen，Orchestrator（Neon、Carbon 和 Argon），以及 Claude Opus 5.5 和 Sonnet 5.5。

已移除的 Gemini CLI 是獨立的舊引擎。舊預設值 `gemini_cli` 仍會移轉至 Codex CLI。若要使用 `agy`，請手動選擇 Antigravity CLI。

## Paper Pilot 如何約束 AI 輸出

部分閱讀器面板工作流需要的是結構化輸出，而不是自由聊天文字。

目前的 prompt surface 包括：

- **Research brief**
- **Agent-led verified research discovery**
- **Public review insight**
- **Critical Read**
- **Paper tools**
- **Paper compare**
- **Auto-highlight**
- **Paper Mastery（理解度檢查）**
- **Workspace/chat prompt assembly**

在這些 surface 中，Paper Pilot 會提示模型優先使用目前論文工作區中的全文內容。
中繼資料與摘要只作為定向或回退脈絡；若只能依摘要回答且影響信心，輸出應明確
說明此限制。Prompt 也要求區分論文直接主張、面向讀者的解讀，以及外部/網頁發
現；可用時標出章節、頁碼、圖或表。

精確的輸出形狀與約束可見 [`docs/prompt-contracts.md`](./docs/prompt-contracts.md)。

## 環境需求

- **Zotero 7、8、9、10 或 11**。Paper Pilot 自 1.0.6 版起支援 Zotero 11。
- 開發用 **Node.js 22.18+**
- 用於依賴與建置的 **npm**
- **Java 11+** 用於 OpenDataLoader 結構化 PDF 擷取；使用附件文字回退時可選
- 閱讀器與 Research Workspace AI 至少需要一個已驗證的本機 CLI：
  - **Codex CLI**
  - **Claude Code**
  - **Antigravity CLI**

閱讀器與 Research Workspace AI 需要已驗證的本機 CLI。Studio 編輯無需 CLI，Studio AI 也可使用相容的回環模型。Java 用於結構化擷取；無法使用時退回附件文字。

## 開發快速開始

安裝依賴：

```bash
npm install
```

執行測試：

```bash
npm test
```

建置外掛：

```bash
npm run build
```

OpenDataLoader 打包說明：

- `npm run build` 會在打包 xpi 之前，將 OpenDataLoader JAR 複製到 `addon/chrome/content/vendor/opendataloader/`
- 建置產物會包含該 JAR，但執行時仍需要本地 Java 執行環境

`npm start`、`npm run build` 與 `npm run release` 會透過 [`scripts/prepare-opendataloader.mjs`](./scripts/prepare-opendataloader.mjs) 自動將 OpenDataLoader 執行時 JAR 內建進外掛。

本機 CLI 執行需要具有 `/bin/zsh` 和標準程序工具的 Unix 環境，不支援原生 Windows。
執行 `bash scripts/doctor.sh .` 可檢查登入 shell 中的 CLI 路徑、版本與可確認的驗證狀態。
第二個參數可指定 Zotero 設定檔目錄，以比較快取擷取執行環境與內建版本。
Research Workspace 會記錄執行時固定的 CLI 模型、推理等級與回應語言。來源變更會使結果過期；恢復工作只重用來源指紋、脈絡投影與執行設定皆
一致的單元。Codex 允許模型清單同時限制選擇器與實際執行的模型。留空時使用內建清單，也可手動新增包含版本與系列名稱的新 GPT 模型 ID。上一版的完整預設清單會自動更新，自訂清單和已選用的受支援固定模型會保留。

## 建立 GitHub 發布

發布流程以標籤為準。請務必讓套件版本與標籤保持一致：

1. 在 `main` 上把 `package.json` 和 `package-lock.json` 更新到目標發布版本。
2. 將這次版本更新合併到 `main`。
3. 建立並推送相符的標籤，例如 `git tag "v<version>" && git push origin "v<version>"`。
4. Release 工作流程現在會在發布前執行 `scripts/check-release-tag-version.mjs`。如果 ref 名稱與 `v${package.json.version}` 不完全一致，會立即失敗。

如果使用 `workflow_dispatch`，也必須從相符的發布標籤 ref 執行。分支 ref 會被同一個檢查拒絕。

## 建置輸出

建置成功後，會在 `build/` 中產生 Zotero 外掛套件。

常見輸出包括：

- `build/paper-pilot.xpi`
- `build/update.json`
- `build/update-beta.json`

## 在 Zotero 中安裝

1. 執行 `npm run build` 建置專案。
2. 開啟 Zotero。
3. 依照 Zotero 的外掛安裝流程安裝產生的 `.xpi`。
4. 如有需要，重新啟動 Zotero。
5. 開啟一個 PDF 附件，確認 **Paper Pilot** 閱讀器面板已出現。
6. 對目前論文提問一次，確認最新的 workspace 內同時產出了 `paper.md`、`paper.json` 與 `paper.txt`。
7. 檢查 `metadata.json`：Java 可用時 `extractionMethod` 應為 `opendataloader-pdf`，使用退路時應為 `zotero-attachment-text`。

## 首次執行檢查清單

安裝 `.xpi` 後，可以用以下最短路徑驗證外掛是否正常工作：

1. 登入所選 CLI，並視需要在 Zotero 設定中指定執行檔路徑。
2. 在 Zotero Reader 中開啟一個 PDF 附件。
3. 開啟 **Paper Pilot** 面板。
4. 選擇 **Codex CLI**、**Claude Code** 或 **Antigravity CLI**。
5. 針對目前論文提出一個問題。
6. 試用一個結構化工作台操作，例如 **Research brief** 或 **Compare**。

## 設定說明

目前設定介面包含以下區塊：

- **General**
- **Claude Code**
- **Codex CLI**
- **Antigravity CLI**
- **Workspace**（三種引擎共用的 workspace root 與 auto-clean）
- **Retrieval**（chunk size、overlap 與 top-k 位於預設摺疊的 **Advanced retrieval** 群組）
- **Privacy**（單一 **Session history** 選項：**Save prompts and responses**、**Save prompts only** 或 **Do not save session history**）
- **Research Studio** (本機編譯器路徑與 Python 核心環境)

目前需要注意：

- Paper Pilot 的介面一律使用英文，包括 Critical Read 和 Claim Ledger 的控制項，不受 Zotero 顯示語言影響。
- 回應語言會被正規化為 **English**、**Korean** 或 **Chinese**
- 韓語回答預設使用自然的韓語句子，同時保留論文或問題中的英語專業術語；需要術語的韓語譯法時，可以明確要求。
- 回應語言適用於新回答、產生的內容和 Critical Read 報告。已儲存的正文保留原文。Studio 學術稿件預設使用英語，除非另有明確要求。
- 執行時程式碼已經讀取了許多與引擎、retrieval、workspace、privacy 相關的設定
- 結構化 PDF 擷取使用內建的 OpenDataLoader JAR；Java 或執行時擷取不可用時會退回到 Zotero `attachmentText`
- 所有設定路徑在真實執行環境中的 QA 仍是剩餘工作的一部分

## 典型使用流程

1. 在 Zotero Reader 中開啟 PDF。
2. 開啟 **Paper Pilot** 面板。
3. 選擇 **Codex CLI**、**Claude Code** 或 **Antigravity CLI**。
4. 針對論文提問。
5. 如有需要，可透過選取文字或註解操作產生下一條 prompt。
6. 使用工作台按鈕產生 brief、compare、contributions、follow-ups 等結構化結果。
7. 在需要時將有價值的結果儲存到 note 或 collection-linked artifact 中。

## 專案結構

```text
addon/      Zotero 外掛清單、語系資源、設定介面、靜態資源
src/        閱讀器 UI、引擎整合、脈絡、工具與工作流的 TypeScript 原始碼
test/       針對 prompt 建構、解析、儲存與工作流邏輯的 Node 回歸測試
docs/       手動 QA 清單、prompt contract 與補充產品文件
scripts/    建置/發布 CLI、OpenDataLoader 準備、發布標籤檢查與環境診斷
build/      產生的外掛建置產物
```

關鍵原始碼區域：

- `src/modules/readerPane.ts` — 主閱讀器面板 UI 與工作流連接
- `src/modules/codex/` — Codex CLI 執行、狀態、解析與命令建構
- `src/modules/claude/` — Claude Code 執行流程
- `src/modules/agy/` — Antigravity CLI 執行、模型選項與 stream-json 輸入輸出處理
- `src/modules/context/` — 論文脈絡收集與工作區產物生成
- `src/modules/researchWorkspace/` — 專案來源、證據、多論文分析與持久化
- `src/modules/studio/` — 專案文件、助理、筆記本、編譯器、參考文獻與專案套件
- `src/modules/autoHighlight/` — 高亮擷取工作流
- `src/modules/paperTools.ts` — 結構化 contribution/limitation/follow-up prompt
- `src/modules/researchBrief.ts` — 面向單篇論文的精簡 brief 生成
- `src/modules/discovery/` — 代理主導的搜尋規劃、provider 擷取、證據驗證、解析與排序
- `src/modules/relatedRecommendations.ts` — 驗證型探索工作流程與 Zotero collection 整合
- `src/modules/criticalRead/` — 讀者優先的七步分析與報告工作流程
- `src/modules/paperCompare.ts` — 有邊界的多論文比較流程

## 驗證

目前倉庫已包含對以下核心邏輯的自動化驗證：

- 引擎模式選擇
- Codex 命令建構與 shell 行為
- 工作區產物生成
- research brief 解析
- paper tool 解析
- related-paper recommendation 解析
- compare 與 artifact 儲存流程
- auto-highlight 解析／匹配
- discovery、Critical Read、會話持久化與 Research Workspace 合約

本地驗證使用的核心命令：

```bash
npm test
npm run build
```

但 Zotero 內部的真實執行時驗證仍然必須完成。請使用 [`docs/manual-qa.md`](./docs/manual-qa.md)。

## 已知限制

- 專案目前尚未宣稱完全達到正式可用狀態。
- [執行紀錄](./docs/manual-qa.md)涵蓋 Zotero 7 至 11 的啟動與設定檢查，以及 Zotero 11 的多視窗、文獻庫分頁與閱讀器操作。Zotero 11 測試使用本機模擬 CLI。

## 路線圖

根據目前倉庫狀態，近期優先事項包括：

- 依照 [`docs/manual-qa.md`](./docs/manual-qa.md) 完成真實 Zotero 執行時 QA
- 在 [`docs/images/`](./docs/images/README.md) 下補充截圖與簡短示範資產
- 在更多真實安裝／執行環境中擴大驗證範圍
- 持續讓文件與閱讀器面板工作流保持一致

## 參與貢獻

歡迎貢獻。

關於環境準備、工作方式與文件約定，請參見 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。

## 授權

本專案採用 **AGPL-3.0-or-later** 授權。

## 其他文件

- [`docs/images/README.md`](./docs/images/README.md)
- [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- [`docs/manual-qa.md`](./docs/manual-qa.md)
- [`docs/architecture.md`](./docs/architecture.md)
- [`docs/prompt-contracts.md`](./docs/prompt-contracts.md)
- [`docs/research-studio-spec.md`](./docs/research-studio-spec.md)
- [`docs/academic-drafting.md`](./docs/academic-drafting.md)
- [`docs/chat-context-evaluation.md`](./docs/chat-context-evaluation.md)
