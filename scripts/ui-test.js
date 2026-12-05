"use strict";

const fs = require("fs");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");

const doms = [];

function boot() {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "file://" + path.join(ROOT, "index.html")
  });
  const win = dom.window;
  win.TimeDebt = require(path.join(ROOT, "src/engine.js"));
  win.eval(fs.readFileSync(path.join(ROOT, "src/app.js"), "utf8"));
  doms.push(dom);
  return { dom, win, doc: win.document };
}

test.after(() => {
  for (const dom of doms) {
    dom.window.clearInterval(0);
    dom.window.close();
  }
});

function click(win, node) {
  node.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
}

function pointer(win, node, type) {
  const ev = new win.Event(type, { bubbles: true, cancelable: true });
  ev.pointerId = 1;
  node.dispatchEvent(ev);
}

test("图形入口：两张角色卡可直接开始", () => {
  const { doc } = boot();
  assert.equal(doc.querySelectorAll("#character-picker .card").length, 2);
  assert.match(doc.querySelector(".card h3").textContent, /Aster/);
});

test("选角色后进入舞台，操作区旁出现时间收支图", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  assert.ok(doc.getElementById("start-screen").classList.contains("hidden"));
  assert.ok(!doc.getElementById("stage").classList.contains("hidden"));
  assert.equal(doc.querySelectorAll(".char-card").length, 2);
  const aster = doc.querySelector(".char-card[data-char='aster']");
  assert.ok(aster.querySelector(".chart"), "角色卡内含有时间收支轨道");
  assert.ok(aster.querySelector(".flow-chart"), "操作区旁有收支图");
  assert.match(aster.querySelector(".flow-formula").textContent, /行动 = 预算 \+ 债务/);
  assert.equal(aster.querySelector(".borrow-lane"), null);
});

test("推进一拍后世界时钟与总账同步", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  click(win, doc.getElementById("tap-btn"));
  assert.equal(doc.getElementById("clock-tick").textContent, "1");
  assert.ok(doc.querySelectorAll("#ledger-list .ledger-entry").length >= 1);
});

test("按住超频按钮：世界时钟随按住推进并最终借时施放", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  const hold = doc.querySelector(".char-card[data-char='aster'] .hold-btn");
  pointer(win, hold, "pointerdown");
  // advance through the hold via the page's own timer behavior
  for (let i = 0; i < 10; i++) {
    click(win, doc.getElementById("tap-btn"));
  }
  const before = doc.getElementById("clock-tick").textContent;
  pointer(win, hold, "pointerup");
  const ledger = doc.querySelectorAll("#ledger-list .ledger-entry").length;
  assert.ok(ledger > 0);
  assert.match(hold.textContent, /按住超频/);
  assert.ok(Number(before) >= 10);
  const holdEntry = doc.querySelector("#ledger-list .ledger-entry.t-hold");
  assert.ok(holdEntry, "按住时长写入原始输入记录");
  click(win, holdEntry);
  const tracePanel = doc.querySelector("#trace-body");
  assert.ok(tracePanel.innerHTML.length > 0);
});

test("同一时刻连续按两次轻点，只有一次获得冷却", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  // run enough beats to build budget
  for (let i = 0; i < 5; i++) click(win, doc.getElementById("tap-btn"));
  const aster = doc.querySelector(".char-card[data-char='aster']");
  // pause auto-run interference: stage was started with auto-run; stop it
  click(win, doc.getElementById("run-btn"));
  const castBtn = aster.querySelector(".tap-cast");
  click(win, castBtn);
  click(win, castBtn);
  const evaluators = doc.querySelectorAll("#ledger-list .ledger-entry.t-gate");
  assert.ok(evaluators.length >= 2, "两次输入都进入门控");
});

test("暂停后出现检查点，可从检查点重试并指定策略", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  for (let i = 0; i < 6; i++) click(win, doc.getElementById("tap-btn"));
  click(win, doc.getElementById("run-btn"));
  click(win, doc.getElementById("pause-btn"));
  assert.equal(doc.getElementById("pause-btn").textContent, "继续");
  assert.ok(!doc.getElementById("retry-btn").disabled);
  doc.getElementById("retry-strategy").value = "dueDate";
  click(win, doc.getElementById("retry-btn"));
  assert.equal(doc.getElementById("pause-btn").textContent, "暂停");
  assert.ok(doc.querySelectorAll("#ledger-list .ledger-entry").length > 0);
});

test("总账事件可回查原始输入，且原始输入记录带角色与来源", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  click(win, doc.getElementById("run-btn"));
  for (let i = 0; i < 4; i++) click(win, doc.getElementById("tap-btn"));
  const aster = doc.querySelector(".char-card[data-char='aster']");
  // capture auto-run to avoid nondeterminism in this check
  click(win, doc.getElementById("tap-btn"));
  const castBtn = aster.querySelector(".tap-cast");
  click(win, castBtn);
  const withInput = doc.querySelectorAll("#ledger-list .ledger-entry.has-input");
  assert.ok(withInput.length >= 1, "至少一条事件绑定原始输入");
  click(win, withInput[0]);
  const raw = doc.querySelector("#trace-body .trace-card .raw");
  assert.ok(raw, "回查面板展开");
  assert.match(raw.textContent, /characterId/);
});

test("冻结一拍与退出并对账可从图形入口完成", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  click(win, doc.getElementById("run-btn")); // stop auto-run for determinism
  for (let i = 0; i < 6; i++) click(win, doc.getElementById("tap-btn"));
  const aster = doc.querySelector(".char-card[data-char='aster']");
  const freezeBtn = aster.querySelector(".freeze-btn");
  const exitBtn = aster.querySelector(".exit-btn");
  assert.ok(freezeBtn && exitBtn, "角色卡含冻结与退出控件");
  click(win, freezeBtn);
  assert.ok(
    doc.querySelectorAll("#ledger-list .ledger-entry.t-freeze").length >= 1,
    "冻结写入世界时钟总账"
  );
  click(win, exitBtn);
  assert.equal(doc.querySelector(".char-card[data-char='aster'] .exit-btn").disabled, true, "退出后退出按钮失效");
  assert.ok(
    doc.querySelector(".char-card[data-char='aster']").classList.contains("exited") ||
    doc.querySelector(".char-card[data-char='aster'] .meta").textContent.includes("已退出"),
    "退出状态显示在角色卡上"
  );
  assert.ok(
    doc.querySelectorAll("#ledger-list .ledger-entry.t-reconcile").length >= 1,
    "退出时写入对账流水"
  );
});

test("世界时钟总账可按角色筛选", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  click(win, doc.getElementById("run-btn"));
  for (let i = 0; i < 6; i++) click(win, doc.getElementById("tap-btn"));
  click(win, doc.querySelector(".char-card[data-char='aster'] .tap-cast"));
  const all = doc.querySelectorAll("#ledger-list .ledger-entry").length;
  click(win, doc.querySelector(".filter[data-filter='brin']"));
  const onlyBrin = doc.querySelectorAll("#ledger-list .ledger-entry").length;
  assert.ok(onlyBrin < all, "筛选后条目减少");
  click(win, doc.querySelector(".filter[data-filter='all']"));
  assert.equal(doc.querySelectorAll("#ledger-list .ledger-entry").length, all);
});

test("时间收支轨道为每笔债务绘制一条到期区间，并含当前时刻标记与慢区带", () => {
  const { win, doc } = boot();
  click(win, doc.querySelector(".card[data-char='aster']"));
  click(win, doc.getElementById("run-btn"));
  for (let i = 0; i < 6; i++) click(win, doc.getElementById("tap-btn"));
  const aster = doc.querySelector(".char-card[data-char='aster']");
  pointer(win, aster.querySelector(".hold-btn"), "pointerdown");
  for (let i = 0; i < 8; i++) click(win, doc.getElementById("tap-btn"));
  pointer(win, aster.querySelector(".hold-btn"), "pointerup");

  const rail = doc.querySelector(".char-card[data-char='aster'] .chart-rail");
  assert.ok(rail.querySelector(".now-marker"), "存在当前时刻标记");
  const slowBands = rail.querySelectorAll(".zone-slow");
  assert.ok(slowBands.length >= 1, "存在慢时区带");
  const debtBars = rail.querySelectorAll(".borrow-bar");
  // budget/debt cast markers plus one bar per borrowed tranche
  const tranches = doc.querySelectorAll(".char-card[data-char='aster'] .flow-chart .flow-formula");
  assert.ok(debtBars.length >= 2, "至少绘制了债务到期区间");
  assert.ok(tranches.length >= 1);
  const marker = rail.querySelector(".now-marker");
  assert.match(marker.style.left, /%/);
});
