"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const doms = [];

function boot(workId) {
  const html = fs.readFileSync(path.join(ROOT, "encore.html"), "utf8");
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "file://" + path.join(ROOT, "encore.html")
  });
  const win = dom.window;
  win.TimeDebt = require(path.join(ROOT, "src/engine.js"));
  win.Encore = require(path.join(ROOT, "src/encore.js"));
  const fixtures = {};
  for (const id of ["solo-borrow", "ensemble-borrow"]) {
    fixtures[id] = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures", id + ".json"), "utf8"));
  }
  win.__ENCORE_FIXTURES__ = fixtures;
  win.document.getElementById("work-select").value = workId;
  win.eval(fs.readFileSync(path.join(ROOT, "src/encore-app.js"), "utf8"));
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

test("世界时钟场景打开的作品与编辑输入同源：fixture 注入同一份 JSON", () => {
  const { win, doc } = boot("solo-borrow");
  const fx = win.__ENCORE_FIXTURES__["solo-borrow"];
  assert.equal(doc.getElementById("work-select").value, "solo-borrow");
  assert.equal(doc.getElementById("handoff-handoff").textContent, String(fx.handoffTick));
});

test("借走独唱拍反向复核：走完全程后查到完整尾句，下一幕第一词被门控", () => {
  const { win, doc } = boot("solo-borrow");
  const fx = win.__ENCORE_FIXTURES__["solo-borrow"];
  for (let i = 0; i < fx.horizonTick + 1; i++) click(win, doc.getElementById("step-btn"));

  assert.equal(doc.getElementById("clock-tick").textContent, String(fx.horizonTick));
  const cards = [...doc.querySelectorAll(".verdict-card")];
  const finale = cards.find((c) => c.textContent.includes("压轴整句"));
  assert.ok(finale.querySelector(".status.complete"), "压轴整句完整可演");
  assert.match(finale.querySelector(".finale-check").textContent, /完整唱完的尾句/);

  const blocked = cards.find((c) => c.textContent.includes("下一幕第一词"));
  assert.ok(blocked.querySelector(".status.blocked"));
  assert.match(doc.getElementById("approach-box").textContent, /solo-borrow/);
  assert.match(doc.getElementById("approach-box").textContent, /lead/);

  const rejected = doc.querySelectorAll("#encore-ledger .ledger-entry.rejected");
  assert.ok(rejected.length >= 1, "总账留门控拒绝记录");
  const overdue = [...doc.querySelectorAll("#encore-ledger .ledger-entry")].filter((n) =>
    n.textContent.includes("逾期"));
  assert.ok(overdue.length >= 1, "归还太晚的逾期进入世界时钟");
});

test("总账事件可回查带来源的原始输入", () => {
  const { win, doc } = boot("solo-borrow");
  const fx = win.__ENCORE_FIXTURES__["solo-borrow"];
  for (let i = 0; i < fx.horizonTick + 1; i++) click(win, doc.getElementById("step-btn"));

  const traceable = [...doc.querySelectorAll("#encore-ledger .ledger-entry.has-input")];
  assert.ok(traceable.length >= 2);
  click(win, traceable[0]);
  const raw = doc.querySelector("#trace-body .raw");
  assert.ok(raw, "回查面板展开原始输入");
  assert.match(raw.textContent, /"source": "(curtain-call|handoff):/);
});

test("交接点检查点可回走：回走后仍能查到完整尾句，且输入不重复", () => {
  const { win, doc } = boot("solo-borrow");
  const fx = win.__ENCORE_FIXTURES__["solo-borrow"];
  for (let i = 0; i < fx.horizonTick + 1; i++) click(win, doc.getElementById("step-btn"));
  assert.equal(doc.getElementById("retry-btn").disabled, false, "交接点已留检查点");

  const before = doc.querySelectorAll("#encore-ledger .t-cast").length;
  click(win, doc.getElementById("retry-btn"));
  const after = doc.querySelectorAll("#encore-ledger .t-cast").length;
  const castInputs = [...doc.querySelectorAll("#encore-ledger .t-cast")].map((n) => n.dataset.inputId);
  assert.equal(new Set(castInputs).size, castInputs.length, "回走重放不重复施放同一输入");
  assert.ok(after >= before);

  const finale = [...doc.querySelectorAll(".verdict-card")].find((c) => c.textContent.includes("压轴整句"));
  assert.ok(finale.querySelector(".status.complete"), "回走后复核结论保持");
});

test("借走合奏空拍：尾句完整、加单返场门控、证据不足状态被保留", () => {
  const { win, doc } = boot("ensemble-borrow");
  const fx = win.__ENCORE_FIXTURES__["ensemble-borrow"];
  for (let i = 0; i < fx.horizonTick + 1; i++) click(win, doc.getElementById("step-btn"));

  const cards = [...doc.querySelectorAll(".verdict-card")];
  assert.ok(cards.find((c) => c.textContent.includes("压轴整句")).querySelector(".status.complete"));
  assert.ok(cards.find((c) => c.textContent.includes("加单超长返场")).querySelector(".status.blocked"));
  const partial = cards.find((c) => c.textContent.includes("证据不足留样"));
  assert.ok(partial.querySelector(".status.incomplete-evidence"), "不足以判清的状态被保留");
  assert.match(doc.getElementById("approach-box").textContent, /ensemble-borrow/);
  assert.match(doc.getElementById("approach-box").textContent, /ensemble/);
});

test("切换作品即重建同一引擎驱动的世界时钟场景", () => {
  const { win, doc } = boot("solo-borrow");
  const select = doc.getElementById("work-select");
  select.value = "ensemble-borrow";
  select.dispatchEvent(new win.Event("change", { bubbles: true }));
  assert.equal(doc.getElementById("handoff-handoff").textContent, "12");
  const fx = win.__ENCORE_FIXTURES__["ensemble-borrow"];
  for (let i = 0; i < fx.horizonTick + 1; i++) click(win, doc.getElementById("step-btn"));
  const finale = [...doc.querySelectorAll(".verdict-card")].find((c) => c.textContent.includes("压轴整句"));
  assert.ok(finale.querySelector(".status.complete"));
});
