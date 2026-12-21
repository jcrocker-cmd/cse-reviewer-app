import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const root = new URL('../', import.meta.url);
const read = p => fs.readFileSync(new URL(p,root),'utf8');
const math = JSON.parse(read('seeds/numerical-09.json')).questions;
const grammar = JSON.parse(read('seeds/verbal-en-03.json')).questions;
const ratio = s => s.includes('/') ? s.split('/').map(Number) : [Number(s),1];

test('all 27 math answers independently solve the question with one valid choice',()=>{
  assert.equal(math.length,27);
  for(const q of math){
    let expected;
    let m;
    if((m=q.q.match(/^What is (\d+)% of (\d+)\/(\d+)\?$/))){
      expected=[Number(m[1])*Number(m[2]),100*Number(m[3])];
    } else if((m=q.q.match(/^What is (\d+)\/(\d+) of (\d+)\?$/))){
      expected=[Number(m[1])*Number(m[3]),Number(m[2])];
    } else if((m=q.q.match(/^What is (\d+)% of (\d+)\?$/))){
      expected=[Number(m[1])*Number(m[2]),100];
    } else {
      const word=q.q.match(/word ([A-Z]+)\?/)[1];
      // Enumerate distinct strings instead of repeating the explanation's factorial formula.
      const arrangements=new Set();
      const visit=(prefix,remaining)=>{
        if(!remaining.length){arrangements.add(prefix);return;}
        for(let i=0;i<remaining.length;i++)visit(prefix+remaining[i],remaining.slice(0,i)+remaining.slice(i+1));
      };
      visit('',word);
      expected=[arrangements.size,1];
    }
    const choices=q.choices.map(ratio);
    const matches=choices.map(([n,d])=>n*expected[1]===d*expected[0]);
    assert.equal(matches.filter(Boolean).length,1,q.id);
    assert.ok(matches[q.answer],q.id);
    assert.equal(new Set(choices.map(([n,d])=>n/d)).size,5,q.id);
    assert.match(q.why,/Step 1/);assert.match(q.why,/Step 2/);
    assert.match(q.why,/Watch out/);
    assert.ok(q.why.endsWith('Answer: '+q.choices[q.answer]),q.id);
  }
});

test('math originals retain screenshot wording and four original choices',()=>{
  const originals=math.filter(q=>q.screenshot);
  assert.deepEqual(originals.map(q=>[q.q,q.choices.slice(0,4)]),[
    ['What is 3/5 of 150?',['60','75','90','100']],
    ['What is 30% of 350?',['95','100','105','115']],
    ['How many different arrangements can be made from the letters of the word BANANA?',['30','60','120','720']]
  ]);
  assert.equal(new Set(math.slice(0,8).map(q=>q.q.match(/(\d+)%/)[1])).size,8);
  assert.equal(new Set(math.slice(0,8).map(q=>q.q.match(/of (.+)\?/)[1])).size,8);
});

test('all grammar choices are explained, including when to use and avoid the correct one',()=>{
  assert.equal(grammar.length,25);
  for(const q of grammar){
    for(const [i,c] of q.choices.entries())assert.ok(q.why.includes(`• ${c} — ${i===q.answer?'Correct.':'Incorrect here.'}`),`${q.id}: ${c}`);
    assert.ok(q.why.includes('When to use '+q.choices[q.answer]));
    assert.match(q.why,/When not to use it/);
    assert.ok(q.why.includes(q.q.replace('______',q.choices[q.answer])));
  }
});

test('combined batch is unique in the active bank and math explanations render without invalid values',()=>{
  const bank=['seeds/','seeds/private/'].flatMap(d=>fs.readdirSync(new URL(d,root)).filter(f=>f.endsWith('.json')).flatMap(f=>JSON.parse(read(d+f)).questions));
  assert.equal(math.length+grammar.length,52);
  const norm=s=>s.toLowerCase().replace(/\s+/g,' ').trim();
  for(const q of [...math,...grammar]){
    assert.equal(bank.filter(b=>b.id===q.id).length,1,q.id);
    assert.equal(bank.filter(b=>norm(b.q)===norm(q.q)).length,1,q.id);
  }
  const context=vm.createContext({console,document:{addEventListener(){}},window:{addEventListener(){}},localStorage:{getItem(){return null;}}});
  for(const f of ['exam-rules.js','practice-topics.js','topic-practice.js'])vm.runInContext(read('public/'+f),context);
  vm.runInContext(read('public/index.html').match(/<script>([\s\S]*?)<\/script>/)[1].replace(/start\(\);\s*$/,''),context);
  for(const q of math){
    context.text=q.why;
    const rendered=vm.runInContext('mathText(text)',context);
    assert.ok(!/undefined|NaN/.test(rendered),q.id);
  }
});
