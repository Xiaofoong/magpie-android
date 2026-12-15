import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adapt, ID } from '../lib/adapter.mjs'
import factory from '../index.mjs'
function core(change={}) {
 return { config: async cfg=>{cfg.provider.zcode={name:'ZCode',models:{glm:{providerID:'zcode',api:{id:'glm',url:'https://api.z.ai'}}}}},
 provider:{id:'zcode',models:async()=>({glm:{providerID:'zcode',api:{id:'glm'}}})},
 auth:{provider:'zcode',methods:[{type:'oauth',label:'ZCode: Z.ai GLM Coding Plan',authorize:async()=>({url:'https://chat.z.ai/auth',method:'auto',callback:async()=>({type:'success',access:'synthetic-token'})})},{type:'oauth',label:"ZCode app's sign-in"},{type:'api',label:'GLM Coding Plan API key'}],usage:async()=>({windows:[],error:'not signed in'}),checkin:async()=>({outcome:'inactive',message:'no ZCode gift plan to claim'}),loader:async(g,p)=>({provider:p.id,fetch:()=>new Response('stream')})}, ...change }
}
test('Config and models are isolated from the original provider',async()=>{
 const p=adapt(core());const original={name:'keep'};const cfg={provider:{zcode:original}};
 await p.config(cfg);assert.equal(cfg.provider.zcode,original);assert.equal(cfg.provider[ID].models.glm.providerID,ID);
 const live=await p.provider.models({},{});assert.equal(live.glm.providerID,ID);assert.equal(live.glm.api.id,'glm');
})
test('Desktop credential import is removed while API-key login remains',()=>{
 const p=adapt(core());assert.equal(p.auth.methods.length,2);assert.equal(p.auth.methods[0].label,'Z.ai 国际账号登录');assert.ok(p.auth.methods.some(m=>m.type==='api'));
})
test('OAuth stays on official HTTPS hosts and preserves the actual callback credentials',async()=>{
 const p=adapt(core());const f=await p.auth.methods[0].authorize();assert.match(f.instructions,/官方授权页面/);
 assert.deepEqual(await f.callback(),{type:'success',access:'synthetic-token'});
})
test('Unsafe authorization URLs are rejected before the host opens them',async()=>{
 for(const url of ['http://chat.z.ai/auth','https://z.ai.evil.test/auth','https://user:password@chat.z.ai/auth']){
  const c=core();c.auth.methods[0].authorize=async()=>({url});await assert.rejects(adapt(c).auth.methods[0].authorize(),/不受支持/);
 }
})
test('Missing gifts are translated without turning inactive into successful claim',async()=>{
 const result=await adapt(core()).auth.checkin(()=>{});assert.equal(result.outcome,'inactive');assert.match(result.message,/没有可领取/);
})
test('Captcha, failed, done and claimed outcomes retain the vendor decision',async()=>{
 for(const outcome of ['captcha','failed','done','claimed','ineligible']){
  const c=core();c.auth.checkin=async()=>({outcome,message:'vendor answer',until:'2030-01-01T00:00:00Z'});
  const result=await adapt(c).auth.checkin(()=>{});assert.deepEqual(result,{outcome,message:'vendor answer',until:'2030-01-01T00:00:00Z'});
 }
})
test('Loader keeps streaming and receives the isolated provider scope',async()=>{
 const r=await adapt(core()).auth.loader(()=>{});assert.equal(r.provider,ID);assert.equal(await r.fetch().text(),'stream');
})
test('Conversation headers reach upstream without mutating the calling agent model',async()=>{
 const c=core();c['chat.headers']=(i,o)=>{assert.equal(i.model.providerID,'zcode');o.headers.session='kept'};
 const i={model:{providerID:ID}},o={headers:{}};adapt(c)['chat.headers'](i,o);assert.equal(i.model.providerID,ID);assert.equal(o.headers.session,'kept');
})
test('Pinned real upstream package loads and exposes the three browser sites',async()=>{
 const originalFetch=globalThis.fetch;globalThis.fetch=()=>{throw new Error('offline test must not reach network')};
 try{const p=await factory();const cfg={};await p.config(cfg);assert.equal(p.auth.provider,ID);assert.equal(p.auth.methods.length,5);assert.equal(p.provider.id,ID);assert.equal(Object.keys(cfg.provider).join(','),ID);
 const result=await p.auth.checkin(async()=>({type:'api',key:'synthetic-no-session'}));assert.equal(result.outcome,'ineligible');assert.match(result.message,/仅填写 API Key/);
 }finally{globalThis.fetch=originalFetch}
})
