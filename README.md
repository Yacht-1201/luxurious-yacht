# ShieldLab｜防詐組織學習平台

Nailoong Tech Unit（第 48 隊）· 2026 臺大 × 華南金融科技黑客松 · 賽道二 AI for Trust & Safety

在瀏覽器練習核對客戶需求，查看五維能力和逐字證據，讓主管把實際練習缺口轉成待審教材。內建八個原創合成情境，涵蓋正常、風險及資訊不足。教材可編修、退回、核准、發布及再練。A/B 兩案原有附件、處置星等、逐輪重問、並排比較和 PNG 成績卡都保留。

## 安裝及啟動

使用 Node.js 22.9 以上。解壓後，在專案資料夾執行：

```bash
node -v
FORCE_MOCK=1 npm start
```

在同一台電腦開啟 [ShieldLab](http://127.0.0.1:3000)。離線模式免安裝相依套件。預設只監聽本機。若 3000 已使用，執行 `PORT=3100 FORCE_MOCK=1 npm start` 並以 3100 開啟。終端機按 Ctrl+C 即可關閉。

### 選擇 Amazon Bedrock

在有賽事授權的開發環境先執行 `npm ci`，依平台核配的地區及模型設定下列變數。憑證由 AWS SDK 的預設憑證鏈取得，使用團隊授權的工作坊環境或暫時設定。設定範本在 [.env.example](.env.example)。

```bash
export AWS_REGION=us-west-2
export BEDROCK_MODEL_ID=amazon.nova-lite-v1:0
# 選填：啟用額外的評量與草稿推論。會增加模型請求。
# export SHIELDLAB_AI=1
# 如賽事要求每輪嚴格一次請求：
# export BEDROCK_MAX_RETRIES=0
npm start
```

以上區域與模型只是設定示例。設定 `FORCE_MOCK=1` 會強制離線，即使環境已有模型配置。舊 Anthropic 選項維持相容，必要時可用 `ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL` 和 `ANTHROPIC_BASE_URL`。若設了 `BEDROCK_MODEL_ID` 則優先嘗試 Bedrock。額外的教練與草稿 AI 使用 Bedrock。

### 錄影操作

先正常完成一局演練，揭曉後查看「五維證據式評量」；若使用額外模型模式，點擊按鈕產出評量。可開啟人工覆核、更改有證據的分級並儲存理由。前往「組織能力」建立再練習任務，從該任務生成教材。如果要以匿名事件作起點，直接打開「教材工作臺」或從「案例研究」建立延伸教材。儲存編修後填覆核理由並發布，再回到組織能力開啟再練習。詳見 [Demo、Pitch 與評審問答](docs/DEMO.md)。

## 架構

```mermaid
flowchart TD
    R["案例研究"] --> D["待審教材"]
    D --> A["人工核准"]
    A --> S["多輪演練"]
    S --> C["五維評量"]
    C --> O["組織能力"]
    O --> D
    O --> S
    S -.-> B["Bedrock"]
    D -.-> B
    C -.-> B
```

瀏覽器使用原生 JavaScript，Node HTTP 伺服器由 `lib/engine.js` 驅動既有案例解鎖及分支，`lib/coach.js` 計算能力評量，`lib/learning.js` 負責教材、覆核及分組分析。所有狀態由單程序以原子換檔寫入 `var/sessions.json`。可用 `SESSIONS_FILE` 指向測試用檔案，舊版陣列格式會自動讀取。已發布教材不可原地編修，可由案例研究建立延伸教材。教材 ID、版本、來源案例與任務連結會留存。

## 資料與限制

- A/B 是團隊原有合成案例，S01–S06 來自 [原始規格種子](docs/spec/03_cases.json)，以合成台詞與查證紀錄供演練。專案無真實客戶或真實交易資料。
- 公開來源衍生教材可保存 HTTPS 來源，編輯者須核對摘要並處理匿名性。離線範本將輸入摘要、待驗證假設和未知分開；模型輸出同樣須覆核。公開背景見 [中央社 2025-08-07](https://www.cna.com.tw/news/afe/202508070194.aspx) 與 [原始 PRD](docs/spec/01_PRD.md)。
- 五維訓練分數與原有處置星等各有用途。離線評量以可見文字規則作示範，分級可能漏掉同義表達。模型評量由程式核對逐字引文與權重，文字品質、跨次一致性及銀行實務效度仍需試辦。
- 組織能力依演練來源及評量來源分組，標示混合模式，待覆核與零輪報告先排除於平均分數。全部資料皆為合成練習；沒有預先灌入組織成效。
- 目前單機 demo 允許操作人切換角色，未提供正式身分認證、角色隔離或分行資料隔離。模型提示與結構驗證降低部分風險，無法全面辨識提示注入或匿名化不足。正式導入前須補齊權限、稽核及資料保留制度。
- 教材工作臺底部可清除本機示範資料，會保留內建八個案例。僅清除目前演練和其重練分支可用右上「重新開始」。

## 執行測試

```bash
npm test
python3 test/ui-check.py
python3 test/ui-bedrock.py
python3 test/ui-learning.py
```

畫面測試需 Python Playwright 與 Chromium（可設 `CHROME_BIN` 指定執行檔）。所有自動化驗收用本機資料及模型測試替身，不動用 AWS 額度。詳見 [實測報告](TEST_REPORT.md)。

## 既有演練機制

### 畫面如何標示「實際使用」什麼

- 徽章 **Amazon Bedrock：型號**（綠）＝最近一次 Bedrock 呼叫成功；`（尚未呼叫）`＝已設定但還沒有提問。
- 徽章 **Bedrock 呼叫失敗（錯誤名稱），目前實際使用規則模擬**（琥珀）＝剛才呼叫失敗；下一輪成功就自動切回。
- 徽章 **規則模擬模式（未接通 AI）**＝沒有設定，或設定不全（缺 `AWS_REGION`、沒裝 SDK 等，會寫明原因）。
- 每一輪客戶回覆都有標籤：`Bedrock 辨識・預寫台詞`／`規則模擬`／`模型連線失敗，本輪改用規則模擬`。

## 運作方式

每一輪提問：

1. **語意辨識**：Bedrock（或規則模擬）只拿「意圖定義」與最近對話，不拿任何案情，輸出這句話在問哪些意圖。模型回傳案例沒有的意圖 id 會被丟掉。
2. **程式決定可揭露的資訊**：依案例資料的 `triggers` 判斷本輪新取得哪些線索；`probes` 處理「問過但客戶不給答案」。
3. **客戶台詞**：Bedrock／規則模擬模式下，一律由程式從案例資料（`mockReply` 等）產生，**不是模型生成**。（只有舊的 Anthropic 接法會讓模型生成回覆，且只收到已揭露與本輪允許的事實。）
4. 結案回饋的引用一律由輪次 ID 從伺服器紀錄取得原句，不經過模型。

### Bedrock 呼叫規則（赴賽版）

- **每輪最多一次邏輯呼叫**：只有「辨識提問」這一次；一般結案與建立重練分支不會呼叫模型。若啟用額外 AI，學員可在回饋頁另外產生 Bedrock 評量。
- **單一佇列**：後端所有 Bedrock 呼叫（含重試）串行，任兩次呼叫的**開始時間至少相隔 1.2 秒**；多人同時使用會排隊（畫面會顯示「正在排隊」）。
- **重試**：只對暫時性錯誤（節流、5xx、逾時等）重試，預設最多 2 次；額外 AI 的結構化任務至多重試 1 次。語意辨識退避後**重新排進同一個佇列**；AccessDenied、參數錯誤、回傳格式不對等不重試。AWS SDK 內建重試已關閉（`maxAttempts: 1`）。
- 重試用盡或不可重試的失敗：該輪改用規則模擬並標示，流程不中斷。
- 不做啟動探測呼叫；狀態只反映實際提問時的結果。

線索有三種證據強度：`self_report`（客戶自述）、`corroborated`（有佐證可核對）、`none`（客戶表示無佐證）。自述可被其他線索佐證（`corroboratedBy`）。櫃員「問過」或只在理由裡「猜到」都不算取得；處置評估只看對話中實際取得的線索。

附件由伺服器依「該演練是否已揭露對應線索」放行，未揭露時回 403。

## 遊戲化與結案揭曉（v2 改版）

- **櫃台場景**：對話頁上方是動態櫃台（客戶表情、後方排隊人數、叫號）。表情與排隊**只依你的問法與輪數**計算（太模糊、重複問、問太久都會讓客戶耐心下降），**不依案情**；A、B 兩案問同樣的話，數值與表情一模一樣（有測試守著）。
- **證據儀表**：右側色條只統計「已經取得」的資訊（有佐證／客戶自述／客戶表示無佐證），不會透露還有幾項沒問到。
- **分段揭曉**：結案後先只看到自己的決定與理由，按「🎭 揭曉案情」才出現星等、分數、徽章、案情真相、關鍵時刻、回放時間軸、處置評估、已取得與待查證、完整對話。揭曉狀態存在瀏覽器 sessionStorage，重新整理不會重播；重新開始會清掉。
- **星等與分數**：由處置評估等級決定（符合本情境參考處置 3★ 80 分、可接受 2★ 65、依據不足 1★ 40、不適合 0★ 20），每枚徽章 +4 分、上限 100。顯示的「判斷＋徽章」是封頂後的實際加分。
- **徽章**：定義在 `data/badges.json`（`id / icon / title / desc / when`），由伺服器依對話紀錄判定，每枚徽章會指向真正發生的那一輪，可點回原句。`when` 可用條件：`askedAny`、`askedAll`（意圖 id）、`minTurns`、`maxTurns`、`noVague`、`noRepeat`、`rationaleSupported`、`nothingPending`、`levelAny`；載入時會驗證欄位與意圖 id，寫錯會在啟動時報錯。
- **成績卡**：「下載成績卡（PNG）」在瀏覽器內以 canvas 繪製，只含處置、星等、分數、徽章與統計，**不含案情與對話內容**，轉貼不會劇透。
- **重練比較**：並排比較頁有兩邊星等、分數與增減分。
- 動畫只讓「新出現」的內容播放；系統設定「減少動態效果」時全部關閉。

## 新增案例

在 `data/cases/` 放一個 JSON（`case-a.json` 為範本），重啟即生效；格式有誤時啟動會直接報錯並指出欄位。

| 欄位 | 說明 |
|---|---|
| `id` `label` `opening` | 代號、選案顯示名稱、客戶開場白 |
| `persona` | 客戶說話風格（給模型） |
| `fixedFacts[]` | 固定事實；`speakable: true` 才會交給模型當「一律可說」 |
| `fallbackReplies[]` | 問到範圍外時的通用回覆（不得含案情） |
| `clues[]` | 線索：`id`、`title`/`summary`、`evidence`、`triggers`（揭露條件＝意圖 ID）、`probes`（問過但不給答案）、`disclosure`（給模型的事實）、`mockReply`/`repeatReply`（模擬台詞）、`attachments`、`corroboratedBy`、`needsCorroboration`、`keyClue`、`suggestedQuestion`、`rationaleHints` |
| `scoring.decisions` | 評分依據：三種處置各一串規則，由上而下第一條符合者生效；條件 `has`/`hasAny`/`hasNot`/`citesObtained`，等級 `fit`/`acceptable`/`weak`/`unfit` |
| `scoring.caseSummary` `expectedText` | 結案顯示的案例全貌與演練預期 |
| `intents[]`（選填） | 本案專屬意圖；共用意圖在 `data/intents.json` |

意圖定義（`data/intents.json`）的 `description`/`examples` 給模型分類用，`patterns` 是規則模擬模式用的正規式（陣列＝需同時符合）。附件 HTML 放 `data/attachments/`。

## 目錄

```
server.js            HTTP 伺服器與 API
lib/engine.js        線索揭露、回饋、評估、重練分支、並排比較
lib/llm.js           供應商選擇（Bedrock → Anthropic → 規則模擬）與狀態
lib/bedrock.js       Bedrock Converse 轉接層：單一佇列、重試、健康狀態
lib/prompts.js       語意辨識提示詞與解析
lib/mock.js          規則模擬（關鍵字辨識＋預寫台詞）
lib/cases.js         案例載入與驗證
lib/store.js         工作階段（記憶體＋JSON 落地）
data/                intents.json、badges.json、cases/、attachments/
lib/coach.js         五維規準、逐字驗證、人工覆核
lib/learning.js      案例研究、教材審核、組織能力與再練習
public/              前端（原生 JS，無建置步驟）
test/                acceptance.js、bedrock.js、ui-check.py、ui-bedrock.py、fake-aws/（假的 AWS SDK）
```

## 階段交接與獨立審查

每個重大階段將實測結果、決策與附圖記入 `docs/reviews/`，再執行：

```bash
npm run review:handoff -- 2026-12-02-competition-rc
```

以本次階段代號替換範例，會更新根目錄的 [REVIEW_HANDOFF.md](REVIEW_HANDOFF.md)。可用 `SHOTS=docs/reviews/evidence/<階段代號> python3 test/ui-learning.py` 從合成測試操作擷取畫面。審查觸發、回覆處理及重測流程見 [AGENTS.md](AGENTS.md)。

## 受權的真實 Bedrock 驗收

在賽事授權的終端機執行 `npm ci`，依賽事平台指定的區域與模型設定 `AWS_REGION` 和 `BEDROCK_MODEL_ID`，並維持平台核發的有效會話。若平台只設定 `AWS_DEFAULT_REGION`，可執行 `export AWS_REGION="$AWS_DEFAULT_REGION"`。使用具備 `bedrock:InvokeModel` 權限的授權會話。 [AWS Converse API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html)

```bash
SHIELDLAB_AI=1 FORCE_MOCK=0 npm run --silent validate:bedrock > bedrock-result.json
```

指令使用合成案例與臨時本機儲存，最多發起六次語意辨識、三次評量和一次草稿的邏輯請求。分類與結構化請求依原設定有重試，請使用賽事允許的配額。輸出包括實際模式、HTTP 狀態、毫秒、得分關鍵欄位與降級結果。不輸出金鑰、帳號、模型 ARN、提示詞或全文。交回 `bedrock-result.json` 即可。指令在模型未配置時回報 `not-run`。遠端失敗時可維持離線展示。

## 網站驗收重跑

離線使用 `FORCE_MOCK=1 npm start` 開啟 [http://127.0.0.1:3000](http://127.0.0.1:3000)。測試完成後可按 `Ctrl+C`。用 Playwright 與 Chromium 執行下列驗收，指令自行建立合成測試資料與測試伺服器。

```bash
npm test
python3 test/ui-learning.py
python3 test/ui-bedrock.py
```

`test/ui-learning.py` 走桌面與手機全閉環、重啟回查及三類情境。`test/ui-bedrock.py` 使用測試替身驗證模式及復原。要保存畫面，可用 `SHOTS` 指定資料夾。
