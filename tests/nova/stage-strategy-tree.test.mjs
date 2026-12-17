import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {reverseGoalLayout} from '../../runtime/src/lib/reverseGoalLayout.mjs';

function el(tag,cls,value) {
  return {tag,cls,value,style:{},dataset:{},children:[],setAttribute(){},focus(){},
    append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items}};
}
const src=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
const render=vm.runInNewContext(src.slice(src.indexOf('function strategyTree('),src.indexOf('function renderBoard('))+'\nstrategyTree',
  {reverseGoalLayout,document:{createElementNS:(_,tag)=>el(tag)},requestAnimationFrame:()=>{}});
test('desktop strategy maps shared work once and traces contributions up to the intuition',()=>{
  const nodes=['A','B','C'].map((identity,i)=>({identity,title:identity,status:i===2?'RUNNING':'PENDING',dependencies:i===2?[]:['C']}));
  const box=render({identity:'g',intuition:'Root',nodes},[{target:'g:C',actorId:'Muse',kind:'proposal',statement:'Test'}],el);
  const [,viewport,detail]=box.children;
  const [lines,...cards]=viewport.children[0].children;
  assert.equal(cards.length,4);
  assert.equal(lines.children.length,4);
  cards.find(c=>c.dataset.state==='active').onclick();
  assert.ok(detail.children.some(c=>c.value.includes('Muse')));
  assert.equal(detail.children.filter(c=>c.tag==='button').length,2);
  detail.children[1].onclick();
  detail.children.find(c=>c.value.includes('Root')).onclick();
  assert.equal(detail.children[0].value,'Root');
  assert.ok(!detail.children.some(c=>c.value.includes('Muse')));
});
test('broken dependency gives an explicit fallback',()=>{
  const box=render({nodes:[{identity:'a',dependencies:['bad']}]},[],el);
  assert.match(box.children[0].value,/Kontrollera/);
});
