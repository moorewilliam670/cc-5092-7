(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./engine.js"));
  else root.Encore = factory(root.TimeDebt);
})(typeof globalThis !== "undefined" ? globalThis : this, function (TD) {
  "use strict";

  var UNITS_PER_TICK = TD.UNITS_PER_TICK;

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  // 借时舞台卡司：技能即乐句，超频分段即一笔笔带到期窗的借时。
  var ENCORE_DEFS = {
    lead: {
      name: "领唱 · 独唱句",
      debtCapTicks: 6,
      maxOpenBorrows: 3,
      skills: [
        {
          id: "finale",
          name: "压轴整句",
          durationTicks: 4,
          cooldownTicks: 4,
          overclock: {
            tranches: [
              { label: "独唱主句", ticks: 2, dueDelayTicks: 2, dueWindowTicks: 2 },
              { label: "独唱尾韵", ticks: 2, dueDelayTicks: 3, dueWindowTicks: 2 }
            ]
          }
        },
        { id: "refrain", name: "领唱主句（预算）", durationTicks: 2, cooldownTicks: 3 },
        { id: "firstWord", name: "下一幕第一词", durationTicks: 2, cooldownTicks: 2 }
      ]
    },
    ensemble: {
      name: "群演 · 合奏空拍",
      debtCapTicks: 4,
      maxOpenBorrows: 2,
      skills: [
        {
          id: "restFill",
          name: "空拍垫句",
          durationTicks: 1,
          cooldownTicks: 2,
          overclock: {
            tranches: [
              { label: "空拍甲", ticks: 1, dueDelayTicks: 3, dueWindowTicks: 4 },
              { label: "空拍乙", ticks: 1, dueDelayTicks: 4, dueWindowTicks: 4 }
            ]
          }
        },
        {
          id: "restFillBig",
          name: "超长返场句",
          durationTicks: 1,
          cooldownTicks: 2,
          overclock: {
            tranches: [
              { label: "长空拍甲", ticks: 3, dueDelayTicks: 2, dueWindowTicks: 4 },
              { label: "长空拍乙", ticks: 3, dueDelayTicks: 2, dueWindowTicks: 4 }
            ]
          }
        }
      ]
    }
  };

  var REQUIRED_FIXTURE_FIELDS = ["id", "approach", "handoffTick", "horizonTick", "inputs", "phrases"];

  function validateFixture(fx) {
    if (!fx || typeof fx !== "object") throw new Error("encore: 输入作品不是对象");
    REQUIRED_FIXTURE_FIELDS.forEach(function (k) {
      if (fx[k] == null) throw new Error("encore: 作品缺少字段 " + k);
    });
    if (!fx.approach.id || !fx.approach.handoffRole) {
      throw new Error("encore: approach 需要 id 与 handoffRole（角色交接点）");
    }
    fx.inputs.forEach(function (item, i) {
      if (typeof item.at !== "number") throw new Error("encore: 第 " + i + " 条输入缺少 at");
      if (item.action) {
        if (item.action.type !== "freeze") throw new Error("encore: 不支持的动作 " + item.action.type);
        return;
      }
      if (!item.dispatch || !item.dispatch.id) {
        throw new Error("encore: 第 " + i + " 条输入缺少 at 或 dispatch.id");
      }
      if (!item.dispatch.source) {
        throw new Error("encore: 输入 " + item.dispatch.id + " 缺少 source 来源标记");
      }
    });
  }

  function buildEngine(fx) {
    return new TD.Engine(clone(ENCORE_DEFS), {
      slowZones: clone(fx.slowZones || []),
      startUnits: clone(fx.startUnits || {}),
      strategy: fx.strategy || "fifo"
    });
  }

  // 逐拍播放器：交接点用引擎自带的暂停/恢复留检查点，使整段可回走。
  function createPlayer(fx) {
    validateFixture(fx);
    var engine = buildEngine(fx);
    var queue = fx.inputs.slice().sort(function (a, b) { return a.at - b.at; });
    var cursor = 0;
    var handoffMarked = false;

    function markHandoff() {
      if (handoffMarked || engine.now() !== fx.handoffTick) return;
      engine.pause();
      engine.resume();
      handoffMarked = true;
    }

    function dispatchDue() {
      markHandoff();
      while (cursor < queue.length && queue[cursor].at <= engine.now()) {
        var item = queue[cursor];
        if (item.at <= engine.now()) {
          if (item.action) engine.freeze(item.action.characterId, item.action.beats || 1);
          else engine.dispatch(clone(item.dispatch));
        }
        cursor += 1;
      }
    }

    function step() {
      dispatchDue();
      if (engine.now() < fx.horizonTick) engine.advance(1);
      dispatchDue();
      return engine.now();
    }

    function replayAll() {
      dispatchDue();
      while (engine.now() < fx.horizonTick || cursor < queue.length) step();
      return engine;
    }

    function handoffCheckpointIndex() {
      return engine.state.checkpoints.findIndex(function (cp) { return cp.at === fx.handoffTick; });
    }

    // 回到交接点检查点：只重放交接点之后的输入，旧 inputId 不会重复派发。
    function retry(strategy) {
      var index = handoffCheckpointIndex();
      if (index < 0) throw new Error("encore: 交接点检查点尚未产生");
      engine.retry({ checkpoint: index, strategy: strategy || fx.strategy || "fifo" });
      handoffMarked = true;
      cursor = queue.findIndex(function (item) { return item.at > fx.handoffTick - 1; });
      if (cursor < 0) cursor = queue.length;
      return engine;
    }

    return {
      engine: engine,
      fixture: fx,
      step: step,
      replayAll: replayAll,
      retry: retry,
      isDone: function () { return engine.now() >= fx.horizonTick && cursor >= queue.length; },
      handoffCheckpointIndex: handoffCheckpointIndex
    };
  }

  function replayAll(fx) {
    return createPlayer(fx).replayAll();
  }

  function partWindow(part, phrase) {
    return {
      from: part.from != null ? part.from : phrase.from,
      to: part.to != null ? part.to : phrase.to
    };
  }

  function reviewPart(engine, part, phrase) {
    var win = partWindow(part, phrase);
    var inWindow = function (e) {
      return e.characterId === part.characterId &&
        e.skillId === part.skillId &&
        e.at >= win.from && e.at <= win.to;
    };
    var ledger = engine.ledger({});
    var casts = ledger.filter(function (e) { return e.type === "cast" && inWindow(e); });
    var coveredTicks = casts.reduce(function (sum, e) { return sum + e.units; }, 0) / UNITS_PER_TICK;
    var castInputIds = casts.map(function (e) { return e.inputId; });
    var rejectedGates = ledger.filter(function (e) {
      return e.type === "gate" && e.accepted === false && inWindow(e);
    });
    var status;
    if (coveredTicks + 1e-9 >= part.requiredTicks) status = "complete";
    else if (rejectedGates.length) status = "blocked";
    else status = "incomplete-evidence";

    return {
      characterId: part.characterId,
      skillId: part.skillId,
      requiredTicks: part.requiredTicks,
      coveredTicks: coveredTicks,
      status: status,
      window: win,
      evidence: {
        castInputIds: castInputIds,
        gateInputIds: rejectedGates.map(function (e) { return e.inputId; }),
        gateReasons: rejectedGates.map(function (e) { return e.reasons; })
      }
    };
  }

  function review(engine, fx) {
    var phrases = fx.phrases.map(function (phrase) {
      var parts = (phrase.parts || [{
        characterId: phrase.characterId,
        skillId: phrase.skillId,
        requiredTicks: phrase.requiredTicks
      }]).map(function (part) { return reviewPart(engine, part, phrase); });
      var status;
      if (parts.every(function (p) { return p.status === "complete"; })) status = "complete";
      else if (parts.some(function (p) { return p.status === "blocked"; })) status = "blocked";
      else status = "incomplete-evidence";
      return {
        id: phrase.id,
        label: phrase.label || phrase.id,
        isFinale: !!phrase.isFinale,
        status: status,
        parts: parts
      };
    });
    var finale = phrases.filter(function (p) { return p.isFinale && p.status === "complete"; })[0] || null;
    var overdueEvents = engine.ledger({ types: ["debt.overdue"] });
    return {
      fixtureId: fx.id,
      phrases: phrases,
      finaleComplete: finale != null,
      finaleId: finale ? finale.id : null,
      overdueCount: overdueEvents.length,
      identities: engine.characterIds().map(function (id) {
        var rec = engine.reconcile(id);
        return {
          characterId: id,
          actionEqualsBudgetPlusDebt: rec.identity.actionEqualsBudgetPlusDebt,
          debtEqualsRepaidPlusOutstanding: rec.identity.debtEqualsRepaidPlusOutstanding
        };
      })
    };
  }

  // 只凭作品输入与世界时钟流水，在角色交接点上区分两种做法；判不清就保留 unknown。
  function classifyAtHandoff(engine, fx) {
    var handoffInputs = fx.inputs.filter(function (item) {
      return item.dispatch && item.dispatch.source && item.dispatch.source.indexOf("handoff:") === 0;
    });
    if (handoffInputs.length === 0) {
      return { approach: "unknown", handoffTick: fx.handoffTick, handoffRole: null, evidence: [] };
    }
    var roles = {};
    var evidence = [];
    handoffInputs.forEach(function (item) {
      var trace = engine.trace(item.dispatch.id);
      if (!trace) return;
      roles[item.dispatch.handoffRole] = true;
      evidence.push(item.dispatch.id);
    });
    var role = Object.keys(roles).length === 1 ? Object.keys(roles)[0] : null;
    var approach = role === fx.approach.handoffRole ? fx.approach.id : "unknown";
    return { approach: approach, handoffTick: fx.handoffTick, handoffRole: role, evidence: evidence };
  }

  // 来源核对：每条被接受的施放都必须能 trace 回带 source 的原始输入。
  function sourceAudit(engine, fx) {
    var missing = [];
    fx.inputs.forEach(function (item) {
      if (item.action) return;
      var trace = engine.trace(item.dispatch.id);
      if (!trace || !trace.raw || !trace.raw.source) {
        missing.push(item.dispatch.id);
        return;
      }
      var hasCast = trace.entries.some(function (e) { return e.type === "cast"; });
      if (hasCast && trace.raw.source.indexOf("curtain-call:") !== 0 &&
        trace.raw.source.indexOf("handoff:") !== 0) {
        missing.push(item.dispatch.id);
      }
    });
    return { ok: missing.length === 0, missingInputIds: missing };
  }

  return {
    DEFS: ENCORE_DEFS,
    validateFixture: validateFixture,
    createPlayer: createPlayer,
    replayAll: replayAll,
    review: review,
    classifyAtHandoff: classifyAtHandoff,
    sourceAudit: sourceAudit
  };
});
