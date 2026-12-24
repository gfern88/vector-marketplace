const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const calls = [], responses = [];
let revision = 0, stale = false;
const window = {vectorReceive:r=>responses.push(r)};
const context = vm.createContext({window, fetch:async (_url, options)=>{
 const body=JSON.parse(options.body); calls.push(body);
 if(body.method==='save' && (stale || body.revision!==revision)) return {status:409,ok:false,json:async()=>({ok:false,error:'Stale revision'})};
 if(body.method==='save') revision++;
 return {status:200,ok:true,json:async()=>({ok:true,value:body.method==='load'?{state:'',dataPath:'/data'}:{saved:true},revision})};
},setTimeout,document:{},URL,Blob});
vm.runInContext(fs.readFileSync('Web/linux.js','utf8'),context);
const send = (id,method,args={})=>window.webkit.messageHandlers.vector.postMessage({id,method,args});
const wait = ()=>new Promise(r=>setTimeout(r,10));
(async()=>{
 send('1','load'); await wait(); assert.equal(responses[0].ok,true);
 send('2','save',{state:'a'}); send('3','save',{state:'b'}); await wait();
 assert.deepEqual(calls.filter(x=>x.method==='save').map(x=>x.revision),[0,1]);
 stale=true;send('4','save',{state:'c'});await wait();assert.equal(responses.find(x=>x.id==='4').ok,false);
 const count=calls.length;send('5','save',{state:'d'});send('6','infer');await wait();
 assert.equal(calls.length,count);assert.equal(responses.find(x=>x.id==='5').ok,false);assert.equal(responses.find(x=>x.id==='6').ok,false);
 console.log('PASS Linux bridge serializes saves, rejects stale revisions and blocks automation');
})().catch(e=>{console.error(e);process.exitCode=1});
