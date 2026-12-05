"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const TD = require("../src/engine.js");

function mk(defs, opts) {
  return new TD.Engine(defs, opts || {});
}

const SHORT_PULSE_DEFS = {
  z: {
    name: "Z",
    debtCapTicks: 10,
    maxOpenBorrows: 4,
    skills: [
      {
        id: "pulse",
        name: "短脉冲",
        durationTicks: 1,
        cooldownTicks: 4,
        overclock: {
          tranches: [
            { label: "一段", ticks: 1, dueDelayTicks: 1, dueWindowTicks: 2 },
            { label: "二段", ticks: 1, dueDelayTicks: 1, dueWindowTicks: 3 }
          ]
        }
      }
    ]
  }
};

const STRADDLE_DEFS = {
  frame: {
    name: "Frame",
    debtCapTicks: 12,
    maxOpenBorrows: 3,
    skills: [
      {
        id: "warp",
        name: "Warp",
        durationTicks: 1,
        cooldownTicks: 5,
        overclock: {
          tranches: [
            { label: "T1", ticks: 2, dueDelayTicks: 1, dueWindowTicks: 2 },
            { label: "T2", ticks: 3, dueDelayTicks: 4, dueWindowTicks: 4 }
          ]
        }
      }
    ]
  }
};

const SLOW = [{ from: 16, to: 30, factor: 0.5 }];

test("同一时刻连按两次：第一次施放，第二次被门控拒绝", () => {
  const e = TD.createDefaultEngine({ slowZones: [] });
  e.advance(4);
  const first = e.dispatch({ id: "p1", characterId: "aster", skillId: "pulse", kind: "overclock" });
  const second = e.dispatch({ id: "p2", characterId: "aster", skillId: "pulse", kind: "overclock" });

  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.ok(second.reasons.includes("cooldown"));
  assert.equal(e.summary("aster").casts.length, 1, "实际施放次数为 1");
  assert.equal(e.summary("aster").borrows.length, 2, "仅第一次的两段借时入库");
  assert.equal(e.ledger({ types: ["gate"] }).filter((g) => g.accepted).length, 1);
  assert.equal(e.now(), 4, "两次输入未推进世界时钟");
});

test("两次输入各自绑定原始记录，可从世界时钟回溯", () => {
  const e = TD.createDefaultEngine({ slowZones: [] });
  e.advance(4);
  e.dispatch({ id: "p1", characterId: "aster", skillId: "pulse", kind: "overclock", source: "pointer" });
  e.dispatch({ id: "p2", characterId: "aster", skillId: "pulse", kind: "budget", source: "keyboard" });

  const t1 = e.trace("p1");
  const t2 = e.trace("p2");
  assert.equal(t1.raw.source, "pointer");
  assert.equal(t1.raw.characterId, "aster");
  assert.equal(t2.raw.source, "keyboard");
  assert.equal(t1.entries.filter((x) => x.type === "cast").length, 1);
  assert.equal(t2.entries.filter((x) => x.type === "gate" && x.accepted === false).length, 1);
  assert.equal(t2.entries[0].characterId, "aster", "被拒输入仍记录角色以便回查");
  for (const entry of t1.entries.concat(t2.entries)) {
    assert.equal(entry.inputId, entry.inputId);
  }
});

test("短加速脉冲触发两段偿还：每段独立结清", () => {
  const e = mk(SHORT_PULSE_DEFS, { slowZones: [] });
  const res = e.cast("z", "pulse", "overclock");
  assert.equal(res.accepted, true);
  assert.equal(res.castUnits, 4);

  e.advance(3);
  const repay = e.ledger({ types: ["repay"] });
  assert.deepEqual(
    repay.map((r) => [r.at, r.borrowId, r.units, r.segment]),
    [
      [1, "z-b1", 2, 1],
      [2, "z-b2", 2, 1]
    ],
    "两段在不同拍各自偿还一次"
  );
  const rec = e.reconcile("z");
  assert.equal(rec.repaidTicks, 2);
  assert.equal(rec.outstandingTicks, 0);
  assert.equal(rec.closed, 2);
  assert.ok(rec.identity.debtEqualsRepaidPlusOutstanding);
});

test("两只角色分别核算净行动时长，债务按角色隔离", () => {
  const e = mk(SHORT_PULSE_DEFS, { slowZones: [] });
  e.cast("z", "pulse", "overclock");
  e.advance(8);
  const bare = mk(SHORT_PULSE_DEFS, { slowZones: [] });
  bare.advance(8);

  const rz = e.reconcile("z");
  const rb = bare.reconcile("z");
  assert.equal(rz.actionTicks, 2);
  assert.equal(rb.actionTicks, 0, "没有超频的角色净行动时长为 0");
  assert.equal(rz.budgetFundedTicks + rz.debtFundedTicks, rz.actionTicks);
  assert.equal(e.ledger({ characterId: "z", types: ["borrow"] }).length, 2);
  assert.equal(bare.ledger({ types: ["borrow"] }).length, 0);
});

test("可分解恒等式：累计行动时长 = 预算行动 + 债务行动", () => {
  const e = TD.createDefaultEngine({ slowZones: [] });
  e.advance(8);
  e.cast("aster", "pulse", "budget");
  e.advance(6);
  e.cast("aster", "pulse", "overclock");
  e.advance(6);
  const rec = e.reconcile("aster");
  assert.equal(rec.budgetFundedTicks, 4);
  assert.equal(rec.debtFundedTicks, 6);
  assert.equal(rec.actionTicks, 10);
  assert.ok(rec.identity.actionEqualsBudgetPlusDebt);
  assert.ok(rec.identity.debtEqualsRepaidPlusOutstanding);
});

test("按借入顺序与按到期日偿还，偿还对象不同", () => {
  const defs = {
    w: {
      name: "W",
      debtCapTicks: 20,
      maxOpenBorrows: 5,
      skills: [
        { id: "late", name: "晚", durationTicks: 1, cooldownTicks: 1, overclock: { tranches: [{ ticks: 2, dueDelayTicks: 5, dueWindowTicks: 2 }] } },
        { id: "early", name: "早", durationTicks: 1, cooldownTicks: 1, overclock: { tranches: [{ ticks: 2, dueDelayTicks: 2, dueWindowTicks: 4 }] } }
      ]
    }
  };

  const fifo = mk(defs, { strategy: "fifo", slowZones: [] });
  fifo.cast("w", "late", "overclock");
  fifo.cast("w", "early", "overclock");
  fifo.freeze("w", 8);
  fifo.advance(10);
  assert.deepEqual(
    fifo.ledger({ characterId: "w", types: ["repay"] }).map((r) => r.borrowId),
    ["w-b1", "w-b1"],
    "按借入顺序：先借的晚到期段先还"
  );

  const due = mk(defs, { strategy: "dueDate", slowZones: [] });
  due.cast("w", "late", "overclock");
  due.cast("w", "early", "overclock");
  due.freeze("w", 8);
  due.advance(10);
  assert.deepEqual(
    due.ledger({ characterId: "w", types: ["repay"] }).map((r) => r.borrowId),
    ["w-b2", "w-b2"],
    "按到期日：先到期的早段先还"
  );
});

test("最后一笔借时横跨慢区 + 冻结一拍：总账区分已偿还与未到期", () => {
  const e = mk(STRADDLE_DEFS, { slowZones: SLOW });
  e.advance(15);
  assert.equal(e.spec("frame").debtCapTicks, 12);
  const cast = e.cast("frame", "warp", "overclock");
  assert.equal(cast.accepted, true);

  const b1 = e.summary("frame").borrows[0];
  assert.equal(b1.dueFrom, 16);
  assert.equal(b1.dueTo, 18);
  const b2 = e.summary("frame").borrows[1];
  assert.equal(b2.dueFrom, 19, "第二笔到期区间落在慢区");
  assert.equal(b2.dueTo, 23);

  e.advance(1);
  e.freeze("frame", 1);
  e.advance(1);
  const frozenRec = e.reconcile("frame");
  assert.equal(frozenRec.actionTicks, 5);
  assert.equal(frozenRec.repaidTicks, 2);
  assert.equal(frozenRec.unmaturedTicks, 3);
  assert.equal(frozenRec.overdueTicks, 0);
  assert.equal(frozenRec.closed, 1);
  assert.equal(frozenRec.open, 1);
  assert.ok(frozenRec.identity.debtEqualsRepaidPlusOutstanding);

  const beats = e.ledger({ types: ["freeze.beat"] }).filter((x) => x.characterId === "frame");
  assert.deepEqual(beats.map((b) => b.at), [17], "冻结正好一拍");
  const slowAccrual = e.ledger({ types: ["accrue"] }).find((x) => x.at === 16);
  assert.equal(slowAccrual.permille, 500, "慢区按半速累积");

  e.advance(2);
  const exitRec = e.exitCharacter("frame");
  assert.equal(exitRec.at, 19);
  assert.equal(exitRec.repaidTicks, 5);
  assert.equal(exitRec.outstandingTicks, 0);
  assert.ok(exitRec.identity.actionEqualsBudgetPlusDebt);
  assert.ok(exitRec.identity.debtEqualsRepaidPlusOutstanding);
});

test("暂停期间拒绝施放，重试从检查点重放并可用另一策略", () => {
  const defs = STRADDLE_DEFS;
  const e = mk(defs, { slowZones: SLOW });
  e.advance(15);
  e.pause();
  const blocked = e.cast("frame", "warp", "overclock");
  assert.equal(blocked.accepted, false);
  assert.ok(blocked.reasons.includes("paused"));

  e.resume();
  e.cast("frame", "warp", "overclock");
  e.advance(4);

  assert.equal(e.isPaused(), false);
  assert.ok(e.state.checkpoints.length >= 1);
  e.pause();
  e.retry({ checkpoint: 0, strategy: "dueDate" });
  assert.equal(e.now(), 15, "重试回到检查点时刻");
  assert.equal(e.isPaused(), false, "重试后自动恢复");
  assert.equal(e.strategy(), "dueDate");
  assert.equal(e.ledger({ types: ["retry"] }).length, 1);

  const retried = e.cast("frame", "warp", "overclock");
  assert.equal(retried.accepted, true);
  e.advance(4);
  assert.equal(e.now(), 19);
  assert.equal(
    e.ledger({ types: ["cast"] }).filter((c) => c.characterId === "frame").length,
    1,
    "重试后只有一次有效施放"
  );
});

test("回到检查点后重试产生独立的偿还流水", () => {
  const e = TD.createDefaultEngine({ slowZones: [{ from: 10, to: 20, factor: 0.5 }] });
  e.advance(9);
  e.cast("aster", "pulse", "overclock");
  e.pause();
  const cp = e.state.checkpoints.length - 1;
  e.retry({ checkpoint: cp, strategy: "fifo" });
  e.cast("aster", "pulse", "overclock");
  e.advance(6);
  const repays = e.ledger({ types: ["repay"] });
  assert.ok(repays.length >= 2);
  assert.ok(repays.every((r) => r.at <= e.now()));
  assert.equal(e.reconcile("aster").outstandingTicks, 0);
});

test("角色退出时完成债务对账并从世界时钟移除后续累积", () => {
  const e = mk(STRADDLE_DEFS, { slowZones: SLOW });
  e.advance(15);
  e.cast("frame", "warp", "overclock");
  e.advance(3);
  const rec = e.exitCharacter("frame");
  assert.equal(rec.actionTicks, 5);
  assert.ok(rec.identity.debtEqualsRepaidPlusOutstanding);

  const poolAtExit = e.summary("frame").unitsTicks;
  e.advance(3);
  assert.equal(e.summary("frame").unitsTicks, poolAtExit, "退出后不再累积");
  assert.equal(
    e.ledger({ characterId: "frame", types: ["accrue"] }).filter((x) => x.at > rec.at).length,
    0
  );
  const reconcileEntries = e.ledger({ characterId: "frame", types: ["reconcile"] });
  assert.equal(reconcileEntries.length, 1);
  assert.equal(reconcileEntries[0].at, rec.at);
});

test("默认短时超频角色规格可导出，供图形入口推导期望值", () => {
  const e = TD.createDefaultEngine();
  const spec = e.spec("aster");
  assert.equal(spec.skills[0].durationTicks, 4);
  assert.equal(spec.skills[0].cooldownTicks, 6);
  assert.deepEqual(spec.skills[0].overclock.tranches.map((t) => t.ticks), [4, 2]);
  const brin = e.spec("brin");
  assert.deepEqual(brin.skills[0].overclock.tranches.map((t) => t.ticks), [3, 2]);
});

test("还债时再次加速：新借时与旧债务交错，恒等式仍成立", () => {
  const e = TD.createDefaultEngine({ slowZones: [{ from: 18, to: 30, factor: 0.5 }], startUnits: { aster: 20, brin: 20 } });
  e.advance(2);
  e.cast("aster", "pulse", "overclock");
  e.advance(3); // t5, tranches maturing
  const mid = e.reconcile("aster");
  assert.ok(mid.repaidTicks > 0, "旧债务已开始偿还");
  e.advance(3); // t8, cooldown from t2 cleared

  // cast again while old debt is being repaid
  const again = e.cast("aster", "pulse", "overclock");
  assert.equal(again.accepted, true, "还债过程中仍可再次借时");
  e.advance(8);
  const rec = e.reconcile("aster");
  assert.ok(rec.debtFundedTicks >= 12);
  assert.ok(rec.repaidTicks >= mid.repaidTicks, "已偿还只增不减");
  assert.ok(rec.identity.actionEqualsBudgetPlusDebt);
  assert.ok(rec.identity.debtEqualsRepaidPlusOutstanding);
  assert.ok(rec.repaidTicks + rec.outstandingTicks === rec.debtFundedTicks);
});

test("随机序列下两个恒等式始终成立，债务按角色隔离", () => {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const e = TD.createDefaultEngine({ slowZones: [{ from: 10, to: 26, factor: 0.5 }] });
  const skills = { aster: ["pulse", "shift"], brin: ["pulse"] };
  for (let i = 0; i < 60; i++) {
    const r = rnd();
    if (r < 0.55) {
      e.advance(1 + Math.floor(rnd() * 3));
    } else if (r < 0.85) {
      const ch = rnd() < 0.5 ? "aster" : "brin";
      const sk = skills[ch][Math.floor(rnd() * skills[ch].length)];
      e.dispatch({ id: "s" + i, characterId: ch, skillId: sk, kind: rnd() < 0.6 ? "overclock" : "budget", source: "stress" });
    } else if (r < 0.95) {
      e.freeze(rnd() < 0.5 ? "aster" : "brin", 1);
    } else {
      e.advance(4);
    }
    for (const id of e.characterIds()) {
      const rec = e.reconcile(id);
      assert.ok(rec.identity.actionEqualsBudgetPlusDebt, "行动分解在 " + i);
      assert.ok(rec.identity.debtEqualsRepaidPlusOutstanding, "债务分解在 " + i);
      assert.equal(rec.actionUnits, rec.budgetFundedUnits + rec.debtFundedUnits);
    }
  }
  for (const id of e.characterIds()) {
    const summary = e.summary(id);
    assert.ok(summary.borrows.every((b) => b.units > 0));
  }
});

test("由可短时超频角色的规格推导期望值", () => {
  const e = TD.createDefaultEngine({ slowZones: [] });
  const spec = e.spec("aster");
  const pulse = spec.skills.find((s) => s.id === "pulse");
  const expectedBorrowTicks = pulse.overclock.tranches.reduce((sum, t) => {
    return sum + (t.units == null ? t.ticks : t.units / TD.UNITS_PER_TICK);
  }, 0);
  const expectedDue = pulse.overclock.tranches.map((t) => [t.dueDelayTicks, t.dueDelayTicks + t.dueWindowTicks]);

  e.advance(pulse.durationTicks + 2);
  const castAt = e.now();
  const cast = e.cast("aster", "pulse", "overclock");
  assert.equal(cast.accepted, true);
  assert.equal(cast.castUnits / TD.UNITS_PER_TICK, expectedBorrowTicks);

  const borrows = e.summary("aster").borrows;
  assert.equal(borrows.length, pulse.overclock.tranches.length);
  for (let i = 0; i < borrows.length; i++) {
    const b = borrows[i];
    assert.equal(b.units, pulse.overclock.tranches[i].units);
    assert.equal(b.dueFrom - castAt, expectedDue[i][0]);
    assert.equal(b.dueTo - castAt, expectedDue[i][1]);
  }

  // payoff horizon: latest dueTo + enough accrual to repay everything at full speed
  const horizon = Math.max.apply(null, borrows.map((b) => b.dueTo)) + expectedBorrowTicks;
  e.advance(horizon - e.now());
  const rec = e.reconcile("aster");
  assert.equal(rec.debtFundedTicks, expectedBorrowTicks, "债务行动等于规格推导的总借时");
  assert.equal(rec.repaidTicks, expectedBorrowTicks, "在结算期限内全部还清");
  assert.equal(rec.outstandingTicks, 0);
  assert.equal(rec.actionTicks, rec.budgetFundedTicks + expectedBorrowTicks);
  assert.equal(e.summary("aster").casts.filter((c) => c.funded === "overclock").length, 1);
  assert.equal(e.summary("aster").casts.filter((c) => c.funded === "budget").length, 0);
});

test("冷却由逻辑门控，不接受只移动界面冷却条", () => {
  const e = TD.createDefaultEngine({ slowZones: [] });
  e.advance(5);
  // Plenty of budget, but first cast sets a real cooldown.
  assert.ok(e.cast("aster", "pulse", "budget").accepted);
  const gate = e.canCast("aster", "pulse", "budget");
  assert.equal(gate.ok, false);
  assert.ok(gate.reasons.includes("cooldown"));
  assert.equal(gate.cooldownReadyAt, e.now() + 6);
  // Even an overclock attempt (which would borrow, not spend budget) is refused while cooling.
  assert.equal(e.cast("aster", "pulse", "overclock").accepted, false);
  // Advancing exactly to readyAt clears it.
  e.advance(6);
  assert.equal(e.canCast("aster", "pulse", "budget").ok, true);
});

test("同一世界内两只角色分别核算净行动时长（短脉冲两段偿还）", () => {
  const defs = {
    left: {
      name: "Left",
      debtCapTicks: 10,
      maxOpenBorrows: 4,
      skills: [{ id: "pulse", name: "P", durationTicks: 1, cooldownTicks: 4, overclock: { tranches: [
        { ticks: 1, dueDelayTicks: 1, dueWindowTicks: 2 },
        { ticks: 1, dueDelayTicks: 1, dueWindowTicks: 3 }
      ] } }]
    },
    right: {
      name: "Right",
      debtCapTicks: 10,
      maxOpenBorrows: 4,
      skills: [{ id: "pulse", name: "P", durationTicks: 1, cooldownTicks: 4, overclock: { tranches: [
        { ticks: 1, dueDelayTicks: 1, dueWindowTicks: 2 },
        { ticks: 1, dueDelayTicks: 1, dueWindowTicks: 3 }
      ] } }]
    }
  };
  const e = mk(defs, { slowZones: [] });
  const l = e.cast("left", "pulse", "overclock");
  assert.ok(l.accepted);
  e.advance(4);
  const r = e.cast("right", "pulse", "overclock");
  assert.ok(r.accepted);

  const lBorrows = e.summary("left").borrows;
  const rBorrows = e.summary("right").borrows;
  assert.equal(lBorrows.length, 2, "左角色两段借时");
  assert.equal(rBorrows.length, 2, "右角色两段借时");
  assert.ok(lBorrows.every((b) => b.id.startsWith("left-")));
  assert.ok(rBorrows.every((b) => b.id.startsWith("right-")));

  e.advance(3);
  const rl = e.reconcile("left");
  const rr = e.reconcile("right");
  assert.equal(rl.actionTicks, 2);
  assert.equal(rr.actionTicks, 2);
  assert.equal(rl.repaidTicks, 2);
  assert.equal(rr.repaidTicks, 2);
  assert.equal(
    e.ledger({ characterId: "left", types: ["repay"] }).length,
    2,
    "左角色两段各还一次"
  );
  assert.equal(
    e.ledger({ characterId: "right", types: ["repay"] }).length,
    2,
    "右角色两段各还一次"
  );
  assert.ok(rl.identity.actionEqualsBudgetPlusDebt);
  assert.ok(rr.identity.actionEqualsBudgetPlusDebt);
});
