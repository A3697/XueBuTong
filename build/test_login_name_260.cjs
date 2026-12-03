'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const API=require('../src/fusion/login-api.cjs'),{LoginService}=require('../src/fusion/login-service.cjs'),Profiles=require('../src/fusion/login-profiles.js');
const login=Profiles.normalize({kind:'cx-phone',username:'fixture-phone',password:'fixture-password'});
test('current Chaoxing profile markup and older names are parsed without treating a login identifier as a name',async()=>{
 for(const html of ['<p class="user-name">合成姓名</p>','<p class="name user-name ellipsis">合成姓名</p>','<h3 aria-label="账号：合成姓名" tabindex="0">合成姓名</h3>','<div id="userName">合成姓名</div>','<div class="personalName">合成姓名</div>'])assert.equal(API.htmlName(html),'合成姓名');
 assert.equal(API.htmlName('<p class="not-user-name">错误姓名</p>'),'');
 const info=await API.enrich(login,{status:true},{request:async()=>({text:'<p class="user-name">fixture-phone</p>'})});assert.equal(info.name,'');
});
test('login verification uses the authenticated session to obtain and return the name immediately',async()=>{
 const urls=[],session={request:async url=>{urls.push(url);if(url.endsWith('/login'))return{text:'',url};if(url.endsWith('/fanyalogin'))return{text:'{"status":true,"type":0}'};assert.equal(url,'https://i.chaoxing.com/base');return{text:'<p class="user-name">合成姓名</p>'};}};
 const result=await API.verify(login,session);assert.equal(result.state,'success');assert.equal(result.name,'合成姓名');assert.equal(result.info.name,'合成姓名');assert.equal(urls.length,3);
});
test('verified name is persisted only for the matching current account identity and releases the lease',async()=>{
 let released=0,persisted=0;const profile={nativeLoginIdentity:API.identity(login)},controller={data:{profiles:{fixture:profile}},persist:()=>persisted++};
 const service=new LoginService({controller,modes:{claimVerification:()=>({}),releaseVerification:()=>released++},verifier:{verify:async()=>({state:'success',info:{name:'合成姓名'}})}});
 await service.verify({uid:'fixture',login});assert.equal(profile.displayName,'合成姓名');assert.equal(profile.verifiedDetails.name,'合成姓名');assert.equal(persisted,1);
 profile.nativeLoginIdentity='changed';profile.displayName='另一账号';await service.verify({uid:'fixture',login});assert.equal(profile.displayName,'另一账号');assert.equal(persisted,1);assert.equal(released,2);
});
test('profile retrieval failure preserves successful authentication without inventing a name',async()=>{
 const info=await API.enrich(login,{status:true},{request:async()=>{throw Error('offline');}});assert.equal(info.name,'');
});
