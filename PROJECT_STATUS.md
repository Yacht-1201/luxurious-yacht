# ShieldLab 專案進度

Nailoong Tech Unit · 第 48 隊 · 賽道二 AI for Trust & Safety

提交期限 2026-12-04 17:30（臺灣時間）

## Phase 0

已解壓並檢查兩份原始 ZIP，保留基準提交 `4959baa` 與獨立分支 `shieldlab/hackathon`。規格見 [docs/spec](docs/spec)，原始詳查與已知缺陷見 [BASELINE_REVIEW](docs/BASELINE_REVIEW.md)。

| PRD 範圍 | 原始狀態 | 整合方向 |
|---|---|---|
| 案例庫與分析 | A/B 兩案、隱藏線索、附件 | 保留 A/B，匯入規格六個種子，補充來源、版本、已知與未知 |
| 模擬 | 具語意分類、腳本回覆、壓力、重問和比較 | 維持事實揭露由程式控制，加入個性及重送防護 |
| 教練 | 處置等級與逐字原句、遊戲化評分 | 獨立五維能力報告、逐字驗證及人工覆核 |
| 組織分析 | 無 | 依完成報告、實際模式與覆核狀態聚合 |
| 教材循環 | 無 | 匿名摘要或能力缺口生成草稿，編輯、核准、再練 |
| 韌性 | 單程序 JSON、模型降級 | 保持儲存格式相容、限制使用於單機，加強輸入與持久化 |

原始缺陷包括：非字串輸入被記錄、無對話也可取得高星等、缺少狀態競爭檢查、JSON 儲存錯誤未傳回、正式環境欠缺認證。

## Phase 1–5 與 PRD 對照

| 階段 | 已完成 | 已驗證 | 尚未驗證或未做 |
|---|---|---|---|
| 1 核心演練 | 八個合成案例、三種客戶風格、多輪記憶、重送防護、A/B 附件與分支 | 規則模式、假 Bedrock 及假 Anthropic；原有重練比較回歸 | 真實模型的跨輪自然度及一致性 |
| 2 學習閉環 | 6→8 案例採納、五維證據與覆核、案例研究與教材審核、組織分析及再練習 | 離線與假 Bedrock API、Chromium 從第一局到第二次評量、重啟資料保留 | 模型內容效度、銀行雙人盲評、正式人員權限 |
| 3 UI/UX | 統一繁中 UI、實際模式和狀態標記、表單及覆核入口 | Chromium 桌面、390 px 手機版及既有頁面 | Safari、Firefox 與完整無障礙稽核 |
| 4 品質 | 規則／模型替身單元和整合測試、Chromium E2E、JSON 儲存復原檢查、來源與版控檢查 | 見 [TEST_REPORT](TEST_REPORT.md) | 真實 AWS、實務測評、負載測試 |
| 5 交付 | README、架構圖、資料來源、限制、三分鐘 Demo、單頁橫向 PDF、Pitch、答辯 | 本機啟動、依賴鎖定安裝、PDF 頁數與渲染、腳本對應畫面 | 團隊實際錄影與 Pitch 計時、GitHub URL、正式提交 |

原型保留現有 Node HTTP、原生 JS、JSON 儲存與 Bedrock 轉接。原始 PRD 中的 P1「正式前後測比較、報告匯出與評分公平性試辦」留待後續。已發布情境可衍生新版教材，原件與案例 ID 可追溯。

## 提交前獨立審查

已產出 [REVIEW_HANDOFF.md](REVIEW_HANDOFF.md)，以競賽候選版 `9690118` 為評估基準，附合成演練六張截圖及六題獨立審查。評審回覆待收。錄影準備與其他可獨立驗證的工作可繼續。

## 第二輪網站驗收

使用者要求暫緩正式錄影，先驗收網站五大模組。候選程式 `dd993c6` 已完成桌面與 390px 網站閉環、三類案例、重啟回查、待覆核與異常模式驗證。真實 Bedrock 待新授權會話，對外發布未進行。結果見 [TEST_REPORT.md](TEST_REPORT.md)。

## 2026-12-03｜擴充版現況（以 `864e413` 為準）

12/2 之後的擴充已全數併入，上方 Phase 表格保留 12/2 的歷史紀錄。目前狀態：

| 項目 | 現況 |
|---|---|
| 案例 | 19 個合成情境：C01–C13（`scripts/gen-cases.py` 產生，依 165 官方手法排行分組；C13 為視訊／Deepfake 新興風險）與 S01–S06。A/B 移到 `test/fixtures/cases/`，只在自動測試載入 |
| 學員與主管 | 學員姓名登入、我的成績；四位主管各自 PIN、分班、認領與指派；學員成果、成效估算（前後比較、95% CI）、班級週報、CSV 匯出；可載入並排除的示範學員 |
| 演練體驗 | 國語／English／台語字幕、朗讀與語音輸入、卡住時的具體提示、結算儀表圖表、近期新型手法收錄 |
| AI 接法 | 全部改走 Anthropic API key：語意辨識、客戶台詞、翻譯、五維評量與教材草稿。沒設金鑰或 `FORCE_MOCK=1` 時為規則模擬。Bedrock 程式保留但不再是預設。`npm run check:live` 上台前自檢 |
| 自動測試 | 本機 Node 22 重跑 `npm test` 全數通過（acceptance 54、bedrock 21、learners 9、translate 18、supervisors 13、effect 13、report 13 等，learning.test.js 4 項，新增 anthropic.test.js 2 項）。另以 Chrome 與假 Anthropic 伺服器實際操作：頁首、對話標籤、AI 評量皆正確，無主控台錯誤。離線啟動選案頁列出 19 案 |

交件前仍待團隊完成：以真實 API key 跑 `npm run check:live`、正式錄影、GitHub 連結與賽事提交（期限 2026-12-04 17:30）。`docs/ShieldLab_OnePager.pdf` 仍寫「支援 Bedrock 語意辨識」，需由原始檔更新後重新匯出。`test/ui-check.py`、`test/ui-bedrock.py` 仍假設 A/B 八案，A/B 移出後尚未更新。若以隧道網址開放試用，啟動時須設定 `SUPERVISOR_PINS`。

## 2026-12-04 15:59｜前端動態升級

- GSAP 3.13.0＋Lenis 1.3.4（CDN）＋原生 WebGL 背景，單一時鐘由 `motion-core.js` 管理；`?motion=off` 可一鍵關閉。
- 已驗證：`npm test` 全數通過；`ui-random.py` 38 項、`ui-roles.py` 68 項通過；以本機提供的 GSAP／Lenis 檔案、軟體 WebGL 開啟動態實測（民眾首頁、演練頁、捲動）無頁面錯誤。
- 既有問題（與本次修改無關，GitHub 最新版本身就失敗）：`ui-check.py` 仍假設 A/B 案例與舊選案流程、`ui-learning.py` 仍用舊登入流程，需改寫。
- 未實測：附件鑑識掃描在有附件的案例上的實際畫面、手機觸控捲動手感。
