# 借时舞台的谢幕编排 · 可回走地图

本作品完全建立在「时间债务」引擎（`src/engine.js`）的现有原语之上，没有改动引擎本身。
乐句即技能、借拍即超频借入、还拍即到期窗内偿还、定拍结束即冷却与门控。

## 角色交接点（术语对照）

| 舞台说法 | 时间债务实现 |
| --- | --- |
| 群演让出个人时长 | 角色预算池 `units`，预算施放 `kind: "budget"` |
| 借走的拍子 | 超频施放产生的 `borrow` 分段（带 `dueFrom`–`dueTo` 到期窗） |
| 乐队必须在定拍结束 | 技能 `cooldownTicks` 与 `canCast` 门控 |
| 提前借走的拍子 | `dispatch({kind:"overclock"})` 立刻记入 `cast` + `borrow` |
| 归还太晚 | 越过 `dueTo` 触发 `debt.overdue` |
| 压轴整句唱不完 | 乐句覆盖拍数不足，复核状态为 `blocked` / `incomplete-evidence` |
| 谢幕交接点 | `handoffTick` 当拍 `pause()`+`resume()` 留下的检查点 |
| 可回走 | `Engine.retry(checkpoint, strategy)`，回到交接点重放 |

## 两种有代价的做法（各一份带来源的输入）

1. **借走独唱拍** — `fixtures/solo-borrow.json`
   - 交接角色：`lead`（领唱）。交接输入来源前缀 `handoff:lead#...`。
   - 领唱在 t0 超频借入 4 拍独唱句，保住「压轴整句」。
   - t3 冻结两拍叠加慢区，归还越过到期窗 → 一笔 `debt.overdue`。
   - t7 角色交接点唱「下一幕第一词」：预算不足被门控（`insufficient-budget`），第一词唱不全。
   - 复核留样：`finale-phrase = complete`，`next-act-opening = blocked`。
2. **借走合奏空拍** — `fixtures/ensemble-borrow.json`
   - 交接角色：`ensemble`（群演乐队）。交接输入来源前缀 `handoff:ensemble#...`。
   - 领唱主句只用自带预算；群演在 t2 借两拍空拍，到期窗 5–10 拍内全部结清，零逾期。
   - t4 临时加单的超长返场（6 拍）撞 `debt-cap` / `max-open-debt` 被门控。
   - 9–12 拍窗口内没有任何施放或门控证据的半句保留为 `incomplete-evidence`，不强行判完。

区分依据只看角色交接点：`Encore.classifyAtHandoff(engine, fixture)` 扫描 `source` 以
`handoff:` 开头的输入，取其 `handoffRole`；与作品声明的交接角色一致才命名做法，否则返回 `unknown`。

## 复核怎样才算完成

- 唯一完成条件：世界时钟留样中存在被标为压轴（`isFinale`）且状态为 `complete` 的乐句，
  即「查到完整唱完的尾句」。见 `Encore.review` 返回的 `finaleComplete` / `finaleId`。
- 三态判定（每个声部分量）：
  - `complete`：窗口内 cast 覆盖拍数 ≥ 要求拍数；
  - `blocked`：覆盖不足且窗口内存在被拒门控（带原因）；
  - `incomplete-evidence`：覆盖不足且无门控，证据不足，保留现状。
- 来源核对：`Encore.sourceAudit` 要求每个被接受的 cast 都能 `trace` 回带 `source` 的原始输入。

## 回走步骤（接手人操作）

1. `node scripts/encore-review.js`：两份作品各重放一次，打印逐乐句留样、做法判定与来源核对；
   任一作品查不到完整尾句或来源缺失时退出码非 0。
2. 浏览器打开 `encore.html`（`npm start` 后访问 `/encore.html`），在世界时钟场景选择与编辑时
   相同的作品 JSON；页面与测试共用同一份 `fixtures/*.json` 和同一个 `TimeDebt.Engine`。
3. 用「推进一拍 / 自动走拍」走到交接点，总账出现 `pause` 检查点后，点「回走到交接点」即可从
   检查点重放；重放只派发检查点之后的原始输入，同一 `inputId` 不会重复施放。
4. 以「借走独唱拍」做反向复核：重放两次的世界时钟流水逐拍一致（见
   `test/encore.test.js` 的确定性用例），回走后压轴仍为 `complete`、下一幕第一词仍为 `blocked`。

## 文件清单

- `src/encore.js`：卡司定义、播放器（含交接点检查点/回走）、复核、做法判定、来源核对。
- `fixtures/solo-borrow.json`、`fixtures/ensemble-borrow.json`：两份有来源的输入作品。
- `encore.html` / `src/encore-app.js` / `src/encore.css`：世界时钟场景图形入口。
- `test/encore.test.js`：引擎侧重放/复核/回走用例；`scripts/encore-ui-test.js`：图形入口冒烟。
- `scripts/encore-review.js`：留样复核 CLI。
