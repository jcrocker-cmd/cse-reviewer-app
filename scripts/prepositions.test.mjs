import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const root=new URL('../',import.meta.url);
const batch=JSON.parse(fs.readFileSync(new URL('seeds/verbal-en-03.json',root),'utf8')).questions;
const answers=['on','in','in','in','at','in','on','in','in','under','on','in','above','between','behind','beside','at','into','out of','across','through','toward','away from','up','down'];
test('25 preposition questions have reviewed answer keys and unambiguous choices',()=>{
 assert.equal(batch.length,25);
 batch.forEach((q,i)=>{
  assert.equal(q.choices[q.answer],answers[i],q.id);
  assert.equal(q.choices.length,5);
  assert.equal(new Set(q.choices).size,5);
  assert.equal((q.q.match(/______/g)||[]).length,1);
  assert.ok(q.why.includes(q.q.replace('______',answers[i])),q.id);
  assert.equal(q.area,'verbal_en');
 });
});
test('time sentences retain the nine distinct screenshot examples',()=>{
 assert.deepEqual(batch.slice(0,9).map(q=>q.q.replace('______',q.choices[q.answer])),[
 'The contest is on Saturday.','She graduated in 2020.','He exercises in the morning.',
 'It rains a lot in July.','The clinic closes at noon.','The company started in 1995.',
 'Rent is due on the 5th.','We go to the beach in summer.','It is cooler in the evening.'
 ]);
 assert.equal(new Set(batch.slice(0,9).map(q=>q.screenshot)).size,9);
});
test('new questions do not duplicate any active question',()=>{
 const bank=['seeds/','seeds/private/'].flatMap(d=>fs.readdirSync(new URL(d,root)).filter(f=>f.endsWith('.json')).flatMap(f=>JSON.parse(fs.readFileSync(new URL(d+f,root),'utf8')).questions));
 for(const q of batch){assert.equal(bank.filter(b=>b.id===q.id).length,1);assert.equal(bank.filter(b=>b.q.toLowerCase().replace(/\s+/g,' ').trim()===q.q.toLowerCase().replace(/\s+/g,' ').trim()).length,1,q.id);}
});
