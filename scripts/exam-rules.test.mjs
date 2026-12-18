import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import "../public/exam-rules.js";

const rules = globalThis.CSE_RULES;
const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
function page() {
  const context = vm.createContext({
    CSE_RULES: rules, console, clearTimeout, clearInterval,
    document: { addEventListener() {} },
    window: { addEventListener() {}, scrollTo() {} }
  });
  const source = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/start\(\);\s*$/, "");
  vm.runInContext(source, context);
  // Disable DOM rendering and persistence while exercising real exam functions.
  vm.runInContext('render = function () {}; app.dbStatus = "off";', context);
  const seeds = new URL("../seeds/", import.meta.url);
  const bank = [seeds, new URL("private/", seeds)].flatMap(dir =>
    fs.readdirSync(dir).filter(name => name.endsWith(".json")).flatMap(name =>
      JSON.parse(fs.readFileSync(new URL(name, dir), "utf8")).questions));
  context.bank = bank;
  vm.runInContext("app.bank = bank;", context);
  return context;
}

test("agreed mock distributions and timers are used by actual exam generation", () => {
  const context = page();
  const expected = [[150,11400,45,45,40,20], [75,5700,23,22,20,10], [40,3060,12,12,11,5]];
  for (let i=0; i<3; i++) {
    const exam = vm.runInContext("buildExam(SIZES[" + i + "])", context);
    const counts = Object.fromEntries(Object.keys(rules.countsFor(exam.size)).map(key =>
      [key,exam.items.filter(item => item.area === key).length]));
    assert.deepEqual([exam.size,exam.limitSec,counts.verbal_en+counts.verbal_fil,counts.analytical,counts.numerical,counts.geninfo],expected[i]);
  }
});

test("weighted scoring pools verbal answers and permits compensation", () => {
  assert.equal(rules.score({verbal_en:{c:79,t:100},analytical:{c:85,t:100},numerical:{c:80,t:100},geninfo:{c:80,t:100}}),81.45);
  assert.equal(rules.score({verbal_en:{c:20,t:20},verbal_fil:{c:0,t:10},analytical:{c:0,t:10},numerical:{c:0,t:10},geninfo:{c:0,t:10}}),20);
  assert.equal(rules.score({numerical:{c:79,t:100}}),79);
  assert.equal(rules.score({}),0);
});

test("Focus generation supports arbitrary sizes and new pace", () => {
  const context = page();
  const exam = vm.runInContext('buildExam({items:10,seconds:focusSeconds(10),focusCounts:{numerical:10}})',context);
  assert.equal(exam.size,10);
  assert.equal(exam.limitSec,780);
  assert.ok(exam.items.every(item => item.area === "numerical"));
});

test("finish stores weighted results and history statistics consume them", () => {
  const context = page();
  vm.runInContext('app.exam = buildExam(SIZES[0]); app.exam.picks = app.exam.items.map(item => item.area === "geninfo" ? null : item.answer); finishExam(false);',context);
  const s = vm.runInContext("app.result.summary",context);
  assert.equal(s.correct,130);
  assert.equal(s.blank,20);
  assert.equal(s.percent,95);
  assert.equal(s.passed,true);
  vm.runInContext("app.attempts = [app.result.summary];",context);
  assert.equal(vm.runInContext("computeStats().average",context),95);
  assert.equal(vm.runInContext("computeStats().passedTests",context),1);
  assert.match(vm.runInContext("renderResults()",context),/Weighted score/);
});

test("threshold precision and legacy history labels", () => {
  const context=page();
  assert.equal(vm.runInContext('fmtPct(79.999)',context),"79.99%");
  assert.equal(vm.runInContext('sizeLabel(170)',context),"Full mock (legacy)");
  const perfect=Object.fromEntries(["verbal_en","verbal_fil","analytical","numerical","geninfo"].map(key=>[key,{c:10,t:10}]));
  assert.equal(rules.score(perfect),100);
  for(const area of Object.values(perfect)) area.c=8;
  assert.equal(rules.score(perfect),80);
  perfect.verbal_en.c=7;
  assert.ok(rules.score(perfect)<80);
});
