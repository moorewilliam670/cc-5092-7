#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Encore = require("../src/encore.js");

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures");
const DEFAULT_WORKS = ["solo-borrow", "ensemble-borrow"];

function loadWork(name) {
  const file = path.join(FIXTURE_DIR, name.endsWith(".json") ? name : name + ".json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function reviewWork(fx) {
  const engine = Encore.replayAll(fx);
  const verdict = Encore.review(engine, fx);
  const handoff = Encore.classifyAtHandoff(engine, fx);
  const audit = Encore.sourceAudit(engine, fx);
  return { engine, verdict, handoff, audit };
}

function main() {
  const names = process.argv.slice(2);
  const works = (names.length ? names : DEFAULT_WORKS).map(loadWork);
  let allPass = true;
  const samples = works.map((fx) => {
    const { engine, verdict, handoff, audit } = reviewWork(fx);
    const done = verdict.finaleComplete === true;
    allPass = allPass && done && audit.ok;
    return {
      work: fx.id,
      title: fx.title,
      handoffTick: fx.handoffTick,
      approach: handoff,
      sourceAudit: audit,
      finaleComplete: verdict.finaleComplete,
      finaleId: verdict.finaleId,
      overdueCount: verdict.overdueCount,
      phrases: verdict.phrases.map((p) => ({
        id: p.id,
        label: p.label,
        status: p.status,
        parts: p.parts.map((x) => ({
          role: x.characterId,
          skill: x.skillId,
          coveredTicks: x.coveredTicks,
          requiredTicks: x.requiredTicks,
          evidenceInputs: x.evidence.castInputIds.concat(x.evidence.gateInputIds)
        }))
      })),
      traceSample: engine.trace(fx.inputs.find((i) => i.dispatch).dispatch.id)
    };
  });

  process.stdout.write(JSON.stringify(samples, null, 2) + "\n");
  process.stdout.write("\n复核结论：\n");
  for (const s of samples) {
    process.stdout.write(
      "- " + s.work + "：做法=" + s.approach.approach +
      "（交接角色 " + s.approach.handoffRole + " @t" + s.handoffTick + "）" +
      " · 完整唱完的尾句=" + (s.finaleComplete ? "是（" + s.finaleId + "）" : "否") +
      " · 来源核对=" + (s.sourceAudit.ok ? "通过" : "缺失 " + s.sourceAudit.missingInputIds.join(",")) + "\n"
    );
  }
  if (!allPass) {
    process.exitCode = 1;
    process.stdout.write("\n存在未查到「完整唱完的尾句」或来源缺失的作品，复核未完成。\n");
  } else {
    process.stdout.write("\n全部作品查到「完整唱完的尾句」，复核完成。\n");
  }
}

if (require.main === module) main();
module.exports = { loadWork, reviewWork };
