"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const TD = require("../src/engine.js");
const Encore = require("../src/encore.js");

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures");

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name + ".json"), "utf8"));
}

function findPhrase(review, id) {
  const p = review.phrases.find((x) => x.id === id);
  assert.ok(p, "缺少乐句 " + id);
  return p;
}

test("两份作品输入均通过结构校验，且每条输入带 source 来源", () => {
  for (const name of ["solo-borrow", "ensemble-borrow"]) {
    const fx = loadFixture(name);
    assert.doesNotThrow(() => Encore.validateFixture(fx));
    const sources = fx.inputs.filter((i) => i.dispatch).map((i) => i.dispatch.source);
    assert.ok(sources.length >= 2, name + " 至少两条可回查输入");
    assert.ok(sources.every((s) => /^(curtain-call|handoff):/.test(s)), name + " 来源前缀合规");
  }
});

test("借走独唱拍：压轴整句完整唱完，但下一幕第一词被门控，且产生逾期", () => {
  const fx = loadFixture("solo-borrow");
  const engine = Encore.replayAll(fx);
  const review = Encore.review(engine, fx);

  const finale = findPhrase(review, "finale-phrase");
  assert.equal(finale.status, "complete");
  assert.equal(review.finaleComplete, true, "完整唱完的尾句成立");
  assert.equal(review.finaleId, "finale-phrase");

  const nextAct = findPhrase(review, "next-act-opening");
  assert.equal(nextAct.status, "blocked");
  assert.deepEqual(nextAct.parts[0].evidence.gateReasons[0], ["insufficient-budget"]);

  assert.equal(review.overdueCount >= 1, true, "归还太晚留下逾期记录");
  assert.ok(review.identities.every((i) => i.actionEqualsBudgetPlusDebt && i.debtEqualsRepaidPlusOutstanding));
});

test("借走合奏空拍：空拍借时在交接点前结清，加单返场撞债务上限被门控", () => {
  const fx = loadFixture("ensemble-borrow");
  const engine = Encore.replayAll(fx);
  const review = Encore.review(engine, fx);

  assert.equal(review.finaleComplete, true, "合奏做法同样保住完整尾句");
  assert.equal(review.overdueCount, 0, "空拍窗口内归还，没有逾期");

  const extra = findPhrase(review, "extra-encore");
  assert.equal(extra.status, "blocked");
  const reasons = extra.parts[0].evidence.gateReasons[0];
  assert.ok(reasons.includes("debt-cap"), "超额返场被债务上限门控：" + reasons.join("/"));

  const ensemble = engine.summary("ensemble");
  assert.ok(ensemble.borrows.every((b) => b.status === "closed"), "两笔空拍借时均已结清");
});

test("证据不足时保留 incomplete-evidence，而不是判成完整或阻断", () => {
  const fx = loadFixture("ensemble-borrow");
  const engine = Encore.replayAll(fx);
  const partial = findPhrase(Encore.review(engine, fx), "partial-phrase");
  assert.equal(partial.status, "incomplete-evidence");
  assert.equal(partial.parts[0].evidence.castInputIds.length, 0);
  assert.equal(partial.parts[0].evidence.gateInputIds.length, 0);
});

test("角色交接点区分两种做法：独唱拍看领唱，合奏空拍看群演", () => {
  const solo = Encore.classifyAtHandoff(Encore.replayAll(loadFixture("solo-borrow")), loadFixture("solo-borrow"));
  assert.equal(solo.approach, "solo-borrow");
  assert.equal(solo.handoffRole, "lead");

  const ensFx = loadFixture("ensemble-borrow");
  const ens = Encore.classifyAtHandoff(Encore.replayAll(ensFx), ensFx);
  assert.equal(ens.approach, "ensemble-borrow");
  assert.equal(ens.handoffRole, "ensemble");
});

test("世界时钟回查：每条被接受的施放都能 trace 回带来源的原始输入", () => {
  for (const name of ["solo-borrow", "ensemble-borrow"]) {
    const fx = loadFixture(name);
    const engine = Encore.replayAll(fx);
    const audit = Encore.sourceAudit(engine, fx);
    assert.equal(audit.ok, true, name + " 存在来源缺失：" + audit.missingInputIds.join(","));

    const acceptedCasts = engine.ledger({ types: ["cast"] });
    assert.ok(acceptedCasts.length >= 1);
    for (const cast of acceptedCasts) {
      const trace = engine.trace(cast.inputId);
      assert.ok(trace, name + " 施放事件可回查");
      assert.match(trace.raw.source, /^(curtain-call|handoff):/);
      assert.ok(trace.entries.some((e) => e.type === "cast"));
    }
  }
});

test("可回走地图：交接点留有检查点，重试后结论一致且输入不重复施放", () => {
  const fx = loadFixture("solo-borrow");
  const player = Encore.createPlayer(fx);
  player.replayAll();
  assert.ok(player.handoffCheckpointIndex() >= 0, "交接点暂停产生检查点");

  const before = player.engine.ledger({ types: ["cast"] }).length;
  player.retry("dueDate");
  player.replayAll();
  const review = Encore.review(player.engine, fx);
  assert.equal(review.finaleComplete, true, "重试后完整尾句仍成立");
  assert.equal(findPhrase(review, "next-act-opening").status, "blocked", "交接点后的阻断仍被保留");

  player.replayAll();
  const castsAfter = player.engine.ledger({ types: ["cast"] });
  const inputIds = castsAfter.map((c) => c.inputId);
  assert.equal(new Set(inputIds).size, inputIds.length, "同一原始输入未重复施放");
  assert.ok(castsAfter.length >= before);
});

test("同一作品重复重放得到逐拍一致的世界时钟（反向复核留样）", () => {
  const fx = loadFixture("solo-borrow");
  const runA = Encore.replayAll(fx).ledger({});
  const runB = Encore.replayAll(fx).ledger({});
  assert.equal(runA.length, runB.length);
  assert.deepEqual(
    runA.map((e) => [e.at, e.type, e.inputId, e.accepted]),
    runB.map((e) => [e.at, e.type, e.inputId, e.accepted])
  );
});

test("底层仍由时间债务引擎驱动：借时与偿还流水使用原语事件", () => {
  const fx = loadFixture("solo-borrow");
  const engine = Encore.replayAll(fx);
  const types = new Set(engine.ledger({}).map((e) => e.type));
  for (const t of ["gate", "cast", "borrow", "repay", "debt.overdue", "pause", "resume"]) {
    assert.ok(types.has(t), "缺少引擎原语事件 " + t);
  }
  assert.ok(engine instanceof TD.Engine);
});
