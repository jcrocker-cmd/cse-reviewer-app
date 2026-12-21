import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.ts";

const root = new URL("../",import.meta.url);
const read = file => fs.readFileSync(new URL(file,root),"utf8");
const bank = ["seeds/","seeds/private/"].flatMap(d => fs.readdirSync(new URL(d,root)).filter(n=>n.endsWith(".json")).flatMap(n=>JSON.parse(read(d+n)).questions));
function page(storage=new Map()) {
  const context=vm.createContext({console,clearTimeout,clearInterval,
    document:{addEventListener(){}},
    window:{addEventListener(){},scrollTo(){},confirm(){return true;}},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)}
  });
  for(const file of ["exam-rules.js","practice-topics.js","topic-practice.js"]) vm.runInContext(read("public/"+file),context);
  vm.runInContext(read("public/index.html").match(/<script>([\s\S]*?)<\/script>/)[1].replace(/start\(\);\s*$/,""),context);
  context.bank=bank;
  vm.runInContext('app.bank=bank; app.bankStatus="ready"; render=function(){};',context);
  return context;
}

test("all active questions have usable topic groups, including book categories",()=>{
  const p=page(),t=p.CSE_PRACTICE;
  assert.equal(bank.length,1645);
  for(const q of bank)assert.ok(t.topic(q),q.id);
  const numeric=t.groups(bank,"numerical");
  assert.equal(numeric.Fractions.length,40);
  assert.equal(numeric.Decimals.length,6);
  assert.equal(numeric["Work problems"].length,40);
  const verbal=t.groups(bank,"verbal_en");
  assert.ok(verbal.Synonyms.length>0);
  for (const [label, count] of [["Prepositions of Time",9],["Prepositions of Place",8],["Prepositions of Movement",8]]) {
    assert.equal(verbal[label].length,count);
    // Match the API shape: subarea is not stored in D1.
    const apiBank=bank.map(({subarea,...q})=>q);
    const selected=t.select(apiBank,"verbal_en",[label],count);
    assert.equal(selected.length,count);
    assert.ok(selected.every(q=>q.practiceTopic===label));
  }
  assert.ok(verbal.Antonyms.length>0);
  assert.ok(verbal["Grammar / Correct usage"].some(q=>q.id==="en2-050"));
  assert.equal(t.topic(bank.find(q=>q.id==="ip-an-021")),"Single-word analogy");
  assert.equal(t.topic(bank.find(q=>q.id==="ip-an-041")),"Double-word analogy");
  assert.equal(Object.keys(t.groups(bank,"geninfo")).length,5);
});

test("multi-topic selection is exclusive, balanced, unique and handles small pools",()=>{
  const t=page().CSE_PRACTICE;
  for(const count of [1,10,39]){
    const items=t.select(bank,"numerical",["Fractions","Decimals"],count);
    assert.equal(items.length,count);
    assert.equal(new Set(items.map(q=>q.id)).size,count);
    assert.ok(items.every(q=>["Fractions","Decimals"].includes(q.practiceTopic)));
    assert.ok(items.every(q=>q.why&&q.pick===null));
    if(count===10)assert.equal(items.filter(q=>q.practiceTopic==="Decimals").length,5);
  }
  assert.throws(()=>t.select(bank,"numerical",["Decimals"],7));
  assert.throws(()=>t.select(bank,"numerical",[],10));
  const items=t.select(bank,"verbal_en",["Synonyms","Antonyms"],12);
  assert.equal(items.filter(q=>q.practiceTopic==="Synonyms").length,6);
  const original=bank.find(q=>q.id===items[0].id);
  assert.equal(items[0].choices[items[0].answer],original.choices[original.answer]);
});

test("practice UI locks answers, saves progress, resumes and leaves mock state alone",async()=>{
  const storage=new Map(),p=page(storage),t=p.CSE_PRACTICE;
  vm.runInContext('api=async()=>({attempts:[]}); app.progress={id:"mock-paused"}; app.attempts=[{id:"old-mock"}]; el=()=>({value:"4"});',p);
  await t.open();
  t.change({id:"",hasAttribute:()=>true,getAttribute:()=>"Fractions",checked:true});
  t.change({id:"",hasAttribute:()=>true,getAttribute:()=>"Decimals",checked:true});
  await t.action("practice-start","");
  assert.match(t.render(),/Question 1/);
  await t.action("practice-pick","0");
  await t.action("practice-pick","1");
  const saved=JSON.parse(storage.get("cse-topic-practice-v1"));
  assert.equal(saved.session.items[0].pick,0);
  assert.match(t.render(),/Answer [A-E]/);
  assert.equal(vm.runInContext("app.progress.id",p),"mock-paused");
  assert.equal(vm.runInContext("app.attempts.length",p),1);
  const restored=page(storage);
  vm.runInContext('api=async()=>({attempts:[]});',restored);
  await restored.CSE_PRACTICE.open();
  assert.match(restored.CSE_PRACTICE.render(),/1\/4 answered/);
  await t.action("practice-finish","");
  assert.match(t.render(),/accuracy/);
  assert.match(t.render(),/Saved to practice history/);
  assert.equal(JSON.parse(storage.get("cse-topic-practice-v1")).session,null);
});

function database() {
  const db=new DatabaseSync(":memory:");
  for(const name of fs.readdirSync(new URL("migrations/",root)).filter(n=>n.endsWith(".sql")).sort())db.exec(read("migrations/"+name));
  const DB={prepare(sql){
    let args=[];
    const stmt=db.prepare(sql.replace(/\?\d+/g,"?"));
    return {bind(...values){args=values;return this;},async all(){return {results:stmt.all(...args)};},
      async first(){return stmt.get(...args)||null;},async run(){return stmt.run(...args);}};
  }};
  return {db,env:{DB}};
}
test("practice API persists accurate results separately and retries without duplicates",async()=>{
  const {db,env}=database(),t=page().CSE_PRACTICE;
  db.prepare("INSERT INTO progress (id,data,saved_at) VALUES (1,?,1)").run('{"id":"paused-mock"}');
  const items=t.select(bank,"numerical",["Fractions","Decimals"],4);
  items[0].pick=items[0].answer;
  const body=t.snapshot({id:"p1234567890123",area:"numerical",topics:["Fractions","Decimals"],items});
  body.percent=100;body.correct=4; // Server must recalculate.
  const request=()=>new Request("https://test/api/practice",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  assert.equal((await worker.fetch(request(),env)).status,200);
  assert.equal((await worker.fetch(request(),env)).status,200);
  const history=await (await worker.fetch(new Request("https://test/api/practice"),env)).json();
  assert.equal(history.attempts.length,1);
  assert.equal(history.attempts[0].percent,25);
  assert.equal(history.attempts[0].items,undefined);
  const detail=await (await worker.fetch(new Request("https://test/api/practice/"+body.id),env)).json();
  assert.equal(detail.items.length,4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attempts").get().n,0);
  assert.equal(db.prepare("SELECT data FROM progress WHERE id=1").get().data,'{"id":"paused-mock"}');
  body.area="verbal_en";
  assert.equal((await worker.fetch(request(),env)).status,400);
  db.close();
});
