import fs from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

const root=new URL("../",import.meta.url);
const read=f=>fs.readFileSync(new URL(f,root),"utf8");
const qs=["seeds/numerical-08.json","seeds/analytical-04.json"].flatMap(f=>JSON.parse(read(f)).questions);
function expr(text,x=3,y=5){
  const normal=text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g,m=>"**"+[...m].map(c=>"⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(c)).join(""))
    .replace(/[−–]/g,"-").replace(/×/g,"*")
    .replace(/(\d|[xy]|\))(?=[xy(])/g,"$1*");
  assert.match(normal,/^[\dxy\s+*/().-]+$/);
  return Function("x","y","return "+normal)(x,y);
}
test("50 unique questions, nine screenshot copies, intended group sizes",()=>{
 assert.equal(qs.length,50);
 assert.equal(new Set(qs.map(q=>q.id)).size,50);
 assert.equal(qs.filter(q=>q.screenshot).length,9);
 const counts={};
 for(const q of qs){
   counts[q.practiceType]=(counts[q.practiceType]||0)+1;
   assert.equal(q.choices.length,5,q.id);
   assert.equal(new Set(q.choices).size,5,q.id);
   assert.ok(q.subarea);
   assert.ok(q.why.endsWith("Answer: "+q.choices[q.answer]));
 }
 assert.deepEqual(counts,{"multiply-powers":8,"algebra-fraction":8,factoring:8,"combined-powers":8,"value-after-increase":4,distribute:1,"percent-increase":5,"month-number":8});
});
test("independently solve every question and rule out equivalent distractors",()=>{
 const months=["JANUARY","FEBRUARY","MARCH","APRIL","MAY","JUNE","JULY","AUGUST","SEPTEMBER","OCTOBER","NOVEMBER","DECEMBER"];
 for(const q of qs){
   let matches;
   if(["multiply-powers","algebra-fraction","factoring","combined-powers"].includes(q.practiceType)){
     const formula=q.q.split("\n").at(-1);
     matches=q.choices.map(c=>[[-3,2],[-1,5],[2,3],[5,7],[7,11]].every(([x,y])=>Math.abs(expr(c,x,y)-expr(formula,x,y))<1e-7));
   }else{
     let expected;
     if(q.practiceType==="value-after-increase"){
       const m=q.q.match(/is (\d+)% greater than (\d+)/);
       expected=Number(m[2])*(100+Number(m[1]))/100;
     }else if(q.practiceType==="percent-increase"){
       const m=q.q.match(/from (\d+) to (\d+)/);
       expected=(Number(m[2])-Number(m[1]))*100/Number(m[1]);
     }else if(q.practiceType==="distribute"){
       expected=4;
       assert.equal(5*expected-2*(expected-4),20);
     }else{
       const m=q.q.match(/([A-Z]+) : (\d+) :: ([A-Z]+)/);
       assert.equal(months.indexOf(m[1])+1,Number(m[2]));
       expected=months.indexOf(m[3])+1;
     }
     matches=q.choices.map(c=>Math.abs(Number(c.replace("%",""))-expected)<1e-8);
   }
   assert.equal(matches.filter(Boolean).length,1,q.id);
   assert.equal(matches[q.answer],true,q.id);
 }
});
test("all screenshot words, expressions and four visible choices are preserved",()=>{
 const expected=[
 ["5. Simplify:\n2³ × 2⁴",["64","128","256","512"]],
 ['9. Simplify the expression “Law of Exponent”:\n(6x²y)/(3xy²)',["(2x)/(y)","(2y)/(x)","2xy","(x)/(2y)"]],
 ["10. Factor the following expression:\nx² + 7x + 12",["(x + 2)(x + 6)","(x + 3)(x + 4)","(x − 3)(x − 4)","(x + 1)(x + 12)"]],
 ['12. Simplify the expression “Law of Exponent”:\n((x³)(x⁵))/(x²)',["x⁶","x¹⁰","x⁵","x⁸"]],
 ["A number is 40% greater than 150. What is the number?",["190","200","210","220"]],
 ["Solve for a: 5a – 2 (a-4) = 20?",["4","9.33","1.71","2"]],
 ["The price increased from 500 to 600. What is the percent increase?",["10%","15%","20%","25%"]],
 ["The number of employees in a company increased from 250 to 300. What is the percentage increase?",["15%","18%","20%","25%"]],
 ["JUNE : 6 :: NOVEMBER : ___",["9","10","11","12"]]
 ];
 assert.deepEqual(qs.filter(q=>q.screenshot).map(q=>[q.q,q.choices.slice(0,4)]),expected);
});
test("nested numerator and algebraic answer choices render as whole stacked fractions",()=>{
 const context=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},CSE_RULES:{sizes:[]}});
 const source=read("public/index.html").match(/<script>([\s\S]*?)<\/script>/)[1].replace(/start\(\);\s*$/,"");
 vm.runInContext(source,context);
 for(const expression of ["((x³)(x⁵))/(x²)","(6x²y)/(3xy²)","(2x)/(y)"]){
   context.value=expression;
   const html=vm.runInContext("mathText(value)",context);
   assert.equal((html.match(/class="frac"/g)||[]).length,1);
 }
 context.value="((x³)(x⁵))/(x²)";
 assert.match(vm.runInContext("mathText(value)",context),/\(x³\)\(x⁵\)/);
});
