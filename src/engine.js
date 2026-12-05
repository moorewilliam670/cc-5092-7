(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TimeDebt = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var UNITS_PER_TICK = 2;
  var MILLI = 1000;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function ticks(units) {
    return units / UNITS_PER_TICK;
  }

  function normalizeDefs(defs) {
    var out = {};
    Object.keys(defs).forEach(function (id) {
      var d = defs[id];
      out[id] = {
        id: id,
        name: d.name || id,
        debtCapUnits: (d.debtCapTicks || 10) * UNITS_PER_TICK,
        maxOpenBorrows: d.maxOpenBorrows || 3,
        skills: (d.skills || []).map(function (s) {
          return {
            id: s.id,
            name: s.name || s.id,
            durationUnits: s.durationTicks * UNITS_PER_TICK,
            cooldownTicks: s.cooldownTicks,
            overclock: s.overclock
              ? {
                  tranches: s.overclock.tranches.map(function (t, i) {
                    return {
                      label: t.label || "段" + (i + 1),
                      units: t.ticks * UNITS_PER_TICK,
                      dueDelayTicks: t.dueDelayTicks,
                      dueWindowTicks: t.dueWindowTicks
                    };
                  })
                }
              : null
          };
        })
      };
    });
    return out;
  }

  var DEFAULT_DEFS = {
    aster: {
      name: "Aster · 短时超频者",
      debtCapTicks: 9,
      maxOpenBorrows: 3,
      skills: [
        {
          id: "pulse",
          name: "加速脉冲",
          durationTicks: 4,
          cooldownTicks: 6,
          overclock: {
            tranches: [
              { label: "主段", ticks: 4, dueDelayTicks: 2, dueWindowTicks: 3 },
              { label: "余额段", ticks: 2, dueDelayTicks: 1, dueWindowTicks: 5 }
            ]
          }
        },
        {
          id: "shift",
          name: "错位闪",
          durationTicks: 2,
          cooldownTicks: 9,
          overclock: {
            tranches: [
              { label: "闪段", ticks: 2, dueDelayTicks: 2, dueWindowTicks: 3 }
            ]
          }
        }
      ]
    },
    brin: {
      name: "Brin · 稳态超频者",
      debtCapTicks: 12,
      maxOpenBorrows: 2,
      skills: [
        {
          id: "pulse",
          name: "长脉冲",
          durationTicks: 3,
          cooldownTicks: 8,
          overclock: {
            tranches: [
              { label: "主段", ticks: 3, dueDelayTicks: 3, dueWindowTicks: 4 },
              { label: "余段", ticks: 2, dueDelayTicks: 4, dueWindowTicks: 5 }
            ]
          }
        }
      ]
    }
  };

  function Engine(defs, opts) {
    opts = opts || {};
    this.defs = normalizeDefs(defs || DEFAULT_DEFS);
    this.slowZones = (opts.slowZones || []).map(function (z) {
      return {
        from: z.from,
        to: z.to,
        factor: z.factor == null ? 1 : z.factor,
        permille: Math.round((z.factor == null ? 1 : z.factor) * MILLI)
      };
    });
    this.startUnits = opts.startUnits || {};
    this.state = this._initialState(opts.strategy || "fifo");
    this._initial = clone(this.state);
  }

  Engine.prototype._initialState = function (strategy) {
    var self = this;
    var chars = {};
    Object.keys(this.defs).forEach(function (id) {
      chars[id] = {
        id: id,
        active: true,
        units: self.startUnits[id] || 0,
        accRemainder: 0,
        totalAccruedUnits: 0,
        frozenFrom: null,
        frozenUntil: -1,
        readyAt: {},
        borrowSeq: 0,
        borrows: [],
        casts: [],
        exitedAt: null,
        reconcile: null
      };
    });
    return {
      now: 0,
      paused: false,
      strategy: strategy,
      seq: 0,
      journal: [],
      inputs: {},
      checkpoints: [],
      chars: chars
    };
  };

  Engine.prototype._permilleAt = function (tick) {
    var p = MILLI;
    for (var i = 0; i < this.slowZones.length; i++) {
      var z = this.slowZones[i];
      if (tick >= z.from && tick <= z.to) p = Math.min(p, z.permille);
    }
    return p;
  };

  Engine.prototype.now = function () { return this.state.now; };
  Engine.prototype.isPaused = function () { return this.state.paused; };
  Engine.prototype.strategy = function () { return this.state.strategy; };
  Engine.prototype.characterIds = function () { return Object.keys(this.defs); };

  Engine.prototype.char = function (id) {
    var c = this.state.chars[id];
    if (!c) throw new Error("unknown character: " + id);
    return c;
  };

  Engine.prototype.skill = function (charId, skillId) {
    var def = this.defs[charId];
    if (!def) return null;
    for (var i = 0; i < def.skills.length; i++) {
      if (def.skills[i].id === skillId) return def.skills[i];
    }
    return null;
  };

  Engine.prototype._record = function (characterId, type, payload, inputId) {
    var entry = {
      seq: this.state.seq++,
      at: this.state.now,
      characterId: characterId,
      type: type,
      inputId: inputId == null ? null : inputId
    };
    if (payload) {
      Object.keys(payload).forEach(function (k) { entry[k] = payload[k]; });
    }
    this.state.journal.push(entry);
    return entry;
  };

  Engine.prototype.isFrozen = function (charId, at) {
    var c = this.char(charId);
    if (c.frozenFrom == null) return false;
    at = at == null ? this.state.now : at;
    return at > c.frozenFrom && at <= c.frozenUntil;
  };

  Engine.prototype.zoneAt = function (tick) {
    tick = tick == null ? this.state.now : tick;
    return this._permilleAt(tick) / MILLI;
  };

  Engine.prototype._outstandingUnits = function (c) {
    var total = 0;
    for (var i = 0; i < c.borrows.length; i++) {
      var b = c.borrows[i];
      if (b.status !== "closed") total += b.units - b.repaidUnits;
    }
    return total;
  };

  Engine.prototype._openBorrows = function (c) {
    return c.borrows.filter(function (b) {
      return b.status === "open" || b.status === "overdue";
    });
  };

  Engine.prototype._orderBorrows = function (list) {
    var strategy = this.state.strategy;
    return list.slice().sort(function (a, b) {
      if (strategy === "dueDate") {
        if (a.dueFrom !== b.dueFrom) return a.dueFrom - b.dueFrom;
        if (a.dueTo !== b.dueTo) return a.dueTo - b.dueTo;
      }
      return a.seq - b.seq;
    });
  };

  Engine.prototype._dueWindows = function (skill, at) {
    var tranches = [];
    var due = null;
    var units = 0;
    skill.overclock.tranches.forEach(function (t, index) {
      var dueFrom = at + t.dueDelayTicks;
      var dueTo = dueFrom + t.dueWindowTicks;
      units += t.units;
      tranches.push({ index: index, label: t.label, units: t.units, dueFrom: dueFrom, dueTo: dueTo });
      if (due == null) due = { from: dueFrom, to: dueTo };
      else {
        due.from = Math.min(due.from, dueFrom);
        due.to = Math.max(due.to, dueTo);
      }
    });
    return { tranches: tranches, due: due, units: units };
  };

  Engine.prototype.canCast = function (charId, skillId, mode, at) {
    at = at == null ? this.state.now : at;
    mode = mode || "budget";
    var reasons = [];
    var c = this.state.chars[charId];
    var skill = this.skill(charId, skillId);
    if (!c) return { ok: false, reasons: ["unknown-character"] };
    if (!skill) return { ok: false, reasons: ["unknown-skill"] };
    if (!c.active) reasons.push("inactive");
    if (this.state.paused) reasons.push("paused");
    if (c.active && this.isFrozen(charId, at)) reasons.push("frozen");
    var readyAt = c.readyAt[skillId] || 0;
    if (at < readyAt) reasons.push("cooldown");

    var windows = { tranches: [], due: null, units: 0 };
    if (mode === "overclock") {
      if (!skill.overclock) reasons.push("not-overclockable");
      else {
        windows = this._dueWindows(skill, at);
        if (this._openBorrows(c).length >= this.defs[charId].maxOpenBorrows) reasons.push("max-open-debt");
        if (this._outstandingUnits(c) + windows.units > this.defs[charId].debtCapUnits) reasons.push("debt-cap");
      }
    } else if (c.units < skill.durationUnits) {
      reasons.push("insufficient-budget");
    }

    return {
      ok: reasons.length === 0,
      reasons: reasons,
      mode: mode,
      skillId: skillId,
      at: at,
      due: windows.due,
      tranches: windows.tranches,
      borrowUnits: windows.units,
      cooldownReadyAt: readyAt,
      cooldownTicks: skill.cooldownTicks,
      durationUnits: skill.durationUnits,
      budgetUnits: c.units
    };
  };

  Engine.prototype.dispatch = function (raw) {
    raw = raw == null ? {} : raw;
    var now = this.state.now;
    var charId = raw.characterId;
    var c = this.state.chars[charId];
    var inputId = raw.id || "raw-" + (this.state.seq + 1);
    var rawRecord = clone(raw);
    rawRecord.id = inputId;

    if (this.state.inputs[inputId]) {
      this._record(charId, "gate", { accepted: false, reasons: ["duplicate-input"], skillId: raw.skillId }, inputId);
      return { accepted: false, reasons: ["duplicate-input"], inputId: inputId };
    }
    this.state.inputs[inputId] = { raw: rawRecord, characterId: charId, at: now };

    if (this.state.paused) {
      this._record(charId, "gate", {
        skillId: raw.skillId, mode: "input", accepted: false, reasons: ["paused"], at: now
      }, inputId);
      return { accepted: false, reasons: ["paused"], inputId: inputId };
    }
    if (!c) {
      this._record(charId, "gate", {
        skillId: raw.skillId, mode: "input", accepted: false, reasons: ["unknown-character"], at: now
      }, inputId);
      return { accepted: false, reasons: ["unknown-character"], inputId: inputId };
    }

    var mode = raw.kind === "overclock" ? "overclock" : "budget";
    var check = this.canCast(charId, raw.skillId, mode, now);
    var skill = this.skill(charId, raw.skillId);
    this._record(charId, "gate", {
      skillId: raw.skillId,
      mode: mode,
      accepted: check.ok,
      reasons: check.reasons,
      dueFrom: check.due ? check.due.from : null,
      dueTo: check.due ? check.due.to : null,
      borrowUnits: check.borrowUnits,
      budgetUnits: c.units,
      source: raw.source || null,
      holdMs: raw.holdMs == null ? null : raw.holdMs,
      holdBeats: raw.holdBeats == null ? null : raw.holdBeats
    }, inputId);
    if (!check.ok) {
      return { accepted: false, reasons: check.reasons, inputId: inputId, gate: check };
    }

    var castUnits = 0;
    var borrowIds = [];
    if (mode === "overclock") {
      var windows = this._dueWindows(skill, now);
      windows.tranches.forEach(function (t) {
        var b = {
          id: charId + "-b" + (++c.borrowSeq),
          seq: c.borrows.length,
          skillId: skill.id,
          trancheIndex: t.index,
          label: t.label,
          units: t.units,
          borrowedAt: now,
          dueFrom: t.dueFrom,
          dueTo: t.dueTo,
          repaidUnits: 0,
          segments: [],
          status: "open",
          closedAt: null,
          inputId: inputId
        };
        c.borrows.push(b);
        borrowIds.push(b.id);
        castUnits += b.units;
      });
      this._record(charId, "cast", {
        skillId: skill.id, units: castUnits, funded: "debt", borrowIds: borrowIds, kind: "overclock"
      }, inputId);
      c.borrows.slice(-windows.tranches.length).forEach(function (b) {
        this._record(charId, "borrow", {
          borrowId: b.id, trancheIndex: b.trancheIndex, label: b.label, units: b.units,
          dueFrom: b.dueFrom, dueTo: b.dueTo, borrowedAt: b.borrowedAt,
          poolUnits: c.units, poolTicks: ticks(c.units)
        }, inputId);
      }, this);
    } else {
      castUnits = skill.durationUnits;
      c.units -= castUnits;
      this._record(charId, "cast", {
        skillId: skill.id, units: castUnits, funded: "budget", borrowIds: [], kind: "budget"
      }, inputId);
    }

    c.casts.push({
      skillId: skill.id, at: now, units: castUnits,
      funded: mode, borrowIds: borrowIds, inputId: inputId
    });
    c.readyAt[skill.id] = now + skill.cooldownTicks;

    return {
      accepted: true, inputId: inputId, castUnits: castUnits, funded: mode,
      borrowIds: borrowIds, cooldownReadyAt: c.readyAt[skill.id]
    };
  };

  Engine.prototype.cast = function (charId, skillId, mode, extra) {
    var raw = { id: null, characterId: charId, skillId: skillId, kind: mode === "overclock" ? "overclock" : "budget" };
    if (extra && extra.id) raw.id = extra.id;
    return this.dispatch(raw);
  };

  Engine.prototype._markOverdue = function (c) {
    var now = this.state.now;
    var self = this;
    c.borrows.forEach(function (b) {
      if (b.status === "open" && now > b.dueTo && b.units > b.repaidUnits) {
        b.status = "overdue";
        self._record(c.id, "debt.overdue", {
          borrowId: b.id, skillId: b.skillId, units: b.units - b.repaidUnits, dueTo: b.dueTo
        });
      }
    });
  };

  Engine.prototype._serviceDebt = function (c, frozen) {
    if (!c.active) return;
    this._markOverdue(c);
    if (frozen != null ? frozen : this.isFrozen(c.id)) return;
    var now = this.state.now;
    var eligible = this._orderBorrows(this._openBorrows(c).filter(function (b) {
      return now >= b.dueFrom;
    }));
    for (var i = 0; i < eligible.length; i++) {
      if (c.units <= 0) break;
      var b = eligible[i];
      var remaining = b.units - b.repaidUnits;
      if (remaining <= 0) continue;
      var pay = Math.min(c.units, remaining);
      c.units -= pay;
      b.repaidUnits += pay;
      b.segments.push({ at: now, units: pay, seq: b.segments.length + 1 });
      this._record(c.id, "repay", {
        borrowId: b.id, skillId: b.skillId, trancheIndex: b.trancheIndex,
        units: pay, segment: b.segments.length, repaidAfter: b.repaidUnits,
        dueFrom: b.dueFrom, dueTo: b.dueTo, strategy: this.state.strategy
      });
      if (b.repaidUnits >= b.units) {
        b.status = "closed";
        b.closedAt = now;
        this._record(c.id, "debt.closed", { borrowId: b.id, skillId: b.skillId, units: b.units });
      }
    }
  };

  Engine.prototype.advance = function (n) {
    n = n == null ? 1 : n;
    var start = this.state.journal.length;
    if (this.state.paused) return [];
    for (var step = 0; step < n; step++) {
      this.state.now += 1;
      var t = this.state.now;
      var self = this;
      Object.keys(this.state.chars).forEach(function (id) {
        var c = self.state.chars[id];
        if (!c.active) return;
        var frozen = self.isFrozen(id, t);
        if (frozen) {
          self._record(id, "freeze.beat", { at: t });
          self._markOverdue(c);
          return;
        }
        var permille = self._permilleAt(t);
        c.accRemainder += UNITS_PER_TICK * permille;
        var credit = Math.floor(c.accRemainder / MILLI);
        c.accRemainder = c.accRemainder % MILLI;
        if (credit > 0) {
          c.units += credit;
          c.totalAccruedUnits += credit;
          self._record(id, "accrue", { units: credit, permille: permille, pool: c.units });
        }
        self._serviceDebt(c, frozen);
      });
    }
    return this.state.journal.slice(start);
  };

  Engine.prototype.pause = function () {
    this.state.paused = true;
    this._record(null, "pause", {});
    this.state.checkpoints.push({
      at: this.state.now,
      snapshot: this._stateSnapshot()
    });
    return this;
  };

  Engine.prototype.resume = function () {
    this.state.paused = false;
    this._record(null, "resume", {});
    return this;
  };

  Engine.prototype.setStrategy = function (strategy) {
    if (strategy !== "fifo" && strategy !== "dueDate") throw new Error("unknown strategy: " + strategy);
    this.state.strategy = strategy;
    this._record(null, "strategy", { strategy: strategy });
    return this;
  };

  Engine.prototype.freeze = function (charId, beats) {
    beats = beats == null ? 1 : beats;
    var c = this.char(charId);
    if (!c.active) return { accepted: false, reasons: ["inactive"] };
    c.frozenFrom = this.state.now;
    c.frozenUntil = Math.max(c.frozenUntil, this.state.now + beats);
    this._record(charId, "freeze", { beats: beats, from: c.frozenFrom, until: c.frozenUntil });
    return { accepted: true, until: c.frozenUntil };
  };

  Engine.prototype.reconcile = function (charId, at) {
    at = at == null ? this.state.now : at;
    var c = this.char(charId);
    var borrowed = 0, repaid = 0, unmatured = 0, dueUnpaid = 0, overdue = 0;
    c.borrows.forEach(function (b) {
      var remaining = b.units - b.repaidUnits;
      borrowed += b.units;
      repaid += b.repaidUnits;
      if (remaining > 0) {
        if (at < b.dueFrom) unmatured += remaining;
        else if (at <= b.dueTo) dueUnpaid += remaining;
        else overdue += remaining;
      }
    });
    var budgetFunded = 0, debtFunded = 0, overclockCasts = 0, budgetCasts = 0;
    c.casts.forEach(function (cast) {
      if (cast.funded === "budget") {
        budgetFunded += cast.units;
        budgetCasts += 1;
      } else {
        debtFunded += cast.units;
        overclockCasts += 1;
      }
    });
    var actionUnits = budgetFunded + debtFunded;
    var outstanding = unmatured + dueUnpaid + overdue;
    return {
      characterId: charId,
      at: at,
      actionUnits: actionUnits,
      actionTicks: ticks(actionUnits),
      budgetFundedUnits: budgetFunded,
      budgetFundedTicks: ticks(budgetFunded),
      debtFundedUnits: debtFunded,
      debtFundedTicks: ticks(debtFunded),
      borrowedUnits: borrowed,
      borrowedTicks: ticks(borrowed),
      repaidUnits: repaid,
      repaidTicks: ticks(repaid),
      outstandingUnits: outstanding,
      outstandingTicks: ticks(outstanding),
      unmaturedUnits: unmatured,
      unmaturedTicks: ticks(unmatured),
      dueUnpaidUnits: dueUnpaid,
      dueUnpaidTicks: ticks(dueUnpaid),
      overdueUnits: overdue,
      overdueTicks: ticks(overdue),
      netSettledUnits: budgetFunded + repaid,
      netSettledTicks: ticks(budgetFunded + repaid),
      budgetCasts: budgetCasts,
      overclockCasts: overclockCasts,
      identity: {
        actionEqualsBudgetPlusDebt: actionUnits === budgetFunded + debtFunded,
        debtEqualsRepaidPlusOutstanding: debtFunded === repaid + outstanding
      },
      closed: c.borrows.filter(function (b) { return b.status === "closed"; }).length,
      open: c.borrows.filter(function (b) { return b.status === "open" || b.status === "overdue"; }).length,
      exitedAt: c.exitedAt
    };
  };

  Engine.prototype.exitCharacter = function (charId) {
    var c = this.char(charId);
    if (!c.active) return c.reconcile;
    c.exitedAt = this.state.now;
    var rec = this.reconcile(charId, this.state.now);
    c.active = false;
    c.reconcile = rec;
    this._record(charId, "exit", { at: this.state.now });
    this._record(charId, "reconcile", rec);
    return rec;
  };

  Engine.prototype.spec = function (charId) {
    var def = this.defs[charId];
    if (!def) return null;
    return {
      id: charId,
      name: def.name,
      debtCapTicks: def.debtCapUnits / UNITS_PER_TICK,
      maxOpenBorrows: def.maxOpenBorrows,
      skills: def.skills.map(function (s) {
        return {
          id: s.id,
          name: s.name,
          durationTicks: ticks(s.durationUnits),
          cooldownTicks: s.cooldownTicks,
          overclock: s.overclock
            ? {
                tranches: s.overclock.tranches.map(function (t) {
                  return {
                    label: t.label,
                    ticks: ticks(t.units),
                    units: t.units,
                    dueDelayTicks: t.dueDelayTicks,
                    dueWindowTicks: t.dueWindowTicks
                  };
                })
              }
            : null
        };
      })
    };
  };

  Engine.prototype.overdueTicks = function (charId) {
    var c = this.char(charId);
    var units = 0;
    c.borrows.forEach(function (b) {
      if (b.status === "overdue") units += b.units - b.repaidUnits;
    });
    return ticks(units);
  };

  Engine.prototype.summary = function (charId) {
    var c = this.char(charId);
    var outstanding = this._outstandingUnits(c);
    return {
      characterId: charId,
      name: this.defs[charId].name,
      active: c.active,
      units: c.units,
      unitsTicks: ticks(c.units),
      totalAccruedTicks: ticks(c.totalAccruedUnits),
      outstandingUnits: outstanding,
      outstandingTicks: ticks(outstanding),
      readyAt: clone(c.readyAt),
      frozenUntil: c.frozenUntil,
      exitedAt: c.exitedAt,
      borrows: c.borrows.map(function (b) {
        return {
          id: b.id, label: b.label, skillId: b.skillId, trancheIndex: b.trancheIndex,
          units: b.units, unitsTicks: ticks(b.units),
          repaidUnits: b.repaidUnits, repaidTicks: ticks(b.repaidUnits),
          dueFrom: b.dueFrom, dueTo: b.dueTo, status: b.status,
          segments: clone(b.segments), inputId: b.inputId
        };
      }),
      casts: clone(c.casts)
    };
  };

  Engine.prototype.ledger = function (filter) {
    filter = filter || {};
    var types = filter.types || null;
    return this.state.journal.filter(function (e) {
      if (filter.characterId && e.characterId !== filter.characterId) return false;
      if (filter.sinceTick != null && e.at < filter.sinceTick) return false;
      if (filter.untilTick != null && e.at > filter.untilTick) return false;
      if (types && types.indexOf(e.type) < 0) return false;
      return true;
    }).map(clone);
  };

  Engine.prototype.worldClock = function (opts) {
    return this.ledger(opts);
  };

  Engine.prototype.inputs = function () {
    return clone(this.state.inputs);
  };

  Engine.prototype.trace = function (inputId) {
    var rec = this.state.inputs[inputId];
    if (!rec) return null;
    var entries = this.ledger({}).filter(function (e) { return e.inputId === inputId; });
    return { inputId: inputId, raw: clone(rec.raw), characterId: rec.characterId, at: rec.at, entries: entries };
  };

  Engine.prototype._stateSnapshot = function () {
    var snap = clone(this.state);
    snap.checkpoints = [];
    return snap;
  };

  Engine.prototype.recordHold = function (inputId, holdMs) {
    var rec = this.state.inputs[inputId];
    if (!rec) return null;
    rec.raw.held = true;
    rec.raw.holdMs = holdMs;
    this._record(rec.characterId, "hold", { holdMs: holdMs }, inputId);
    return clone(rec.raw);
  };

  Engine.prototype.snapshot = function () { return clone(this.state); };

  Engine.prototype.restore = function (snap) {
    this.state = clone(snap);
    return this;
  };

  Engine.prototype.initialSnapshot = function () { return clone(this._initial); };

  Engine.prototype.retry = function (opts) {
    opts = opts || {};
    var cps = this.state.checkpoints;
    if (cps.length === 0) throw new Error("retry requires a prior pause checkpoint");
    var index = opts.checkpoint == null ? cps.length - 1 : opts.checkpoint;
    var cp = cps[index];
    if (!cp) throw new Error("unknown checkpoint: " + index);
    var target = clone(cp.snapshot);
    target.checkpoints = cps.slice(0, index);
    target.seq = target.journal.length;
    this.state = target;
    if (opts.strategy === "fifo" || opts.strategy === "dueDate") this.state.strategy = opts.strategy;
    this._record(null, "retry", {
      checkpoint: index, at: target.now, strategy: this.state.strategy
    });
    this.state.paused = false;
    return this;
  };

  function createDefaultEngine(opts) {
    opts = opts || {};
    return new Engine(DEFAULT_DEFS, {
      slowZones: opts.slowZones || [{ from: 16, to: 30, factor: 0.5 }],
      strategy: opts.strategy || "fifo",
      startUnits: opts.startUnits || {}
    });
  }

  return {
    Engine: Engine,
    DEFAULT_DEFS: DEFAULT_DEFS,
    UNITS_PER_TICK: UNITS_PER_TICK,
    createDefaultEngine: createDefaultEngine,
    ticks: ticks
  };
});
