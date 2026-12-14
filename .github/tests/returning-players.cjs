const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'munch-'));
const base = 'http://127.0.0.1:39682';
let server, browser;
async function boot() {
  server = spawn(process.execPath, ['server.js'], {
    stdio:'inherit', env:{PORT:'39682', BURGER_DATA_DIR:folder}
  });
  for(let i=0;i<60;i++){
    try { if ((await fetch(base+'/api/session')).ok) return; } catch {}
    await new Promise(r=>setTimeout(r,100));
  }
  throw Error('Server failed to start');
}
async function stop() {
  if(server && server.exitCode===null && !server.signalCode){
    const done=once(server,'exit');
    server.kill('SIGKILL');
    await done;
  }
}
(async()=>{
  await boot();
  browser = await chromium.launch({channel:'chrome'});
  const errors=[];
  async function open(){
    const p=await browser.newPage();
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(8000);
    await p.goto(base,{waitUntil:'domcontentloaded'});
    await p.waitForSelector('#gate-name');
    return p;
  }
  const signed=async p=>p.waitForFunction(()=>document.querySelector('#who').innerText==='Tester' && document.querySelector('#gate').hidden);
  const name='Tester', pass='test-game-451';
  const sign=async(p,id,password=pass)=>{
    await p.fill('#gate-name',name);
    await p.fill('#gate-pass',password);
    await p.click(id);
  };
  const p=await open();
  await sign(p,'#gate-new');
  await signed(p);
  console.log('PASS create account');
  const finish=async(score,mode='easy')=>{
    const r=await p.evaluate(([v,m])=>Leaderboard.submit(v,'tilted',m,false),[score,mode]);
    assert.ok(r.ok);
  };
  await finish(3150);
  await finish(50);
  await finish(9400,'hard');
  assert.equal(await p.innerText('#highscore'),'003150');
  console.log('PASS score saved, lower run preserved best');
  await stop();
  await boot();
  await p.reload({waitUntil:'domcontentloaded'});
  await signed(p);
  assert.equal(await p.innerText('#highscore'),'003150');
  console.log('PASS abrupt restart and remembered session');
  await p.click('#who');
  await p.click('#logout');
  await p.waitForSelector('#gate-name');
  await p.reload({waitUntil:'domcontentloaded'});
  await p.waitForSelector('#gate-name');
  assert.equal((await (await p.request.get(base+'/api/session')).json()).ok,false);
  console.log('PASS sign out survives refresh');
  await p.close();
  const q=await open();
  await sign(q,'#gate-in','incorrect');
  await q.waitForFunction(()=>document.querySelector('#gate-error').innerText.includes('WRONG'));
  await sign(q,'#gate-in');
  await signed(q);
  assert.equal(await q.innerText('#highscore'),'003150');
  await q.keyboard.press('2');
  assert.equal(await q.innerText('#highscore'),'009400');
  await q.keyboard.press('ArrowRight');
  assert.equal(await q.innerText('#highscore'),'000000');
  console.log('PASS fresh browser login, wrong passcode, map and mode isolation');
  const guest=await open();
  await guest.click('#gate-guest');
  assert.equal(await guest.innerText('#highscore'),'000000');
  assert.equal((await guest.request.post(base+'/api/score',{data:{name,score:1,map:'tilted',mode:'easy'}})).status(),401);
  assert.equal(fs.readFileSync(path.join(folder,'leaderboard.json'),'utf8').includes(pass),false);
  const legacy=await open();
  const legacyKey='old-device-test-key';
  const oldName='OldPlayer';
  const created=await legacy.request.post(base+'/api/register',{data:{name:oldName,pass:legacyKey}});
  assert.ok((await created.json()).ok);
  const saved=await legacy.request.post(base+'/api/score',{data:{name:oldName,score:7230,map:'tilted',mode:'easy'}});
  assert.ok((await saved.json()).ok);
  await legacy.request.post(base+'/api/logout');
  await legacy.evaluate(([n,k])=>localStorage.setItem('tt-burger-quick',JSON.stringify({[n]:k})),[oldName,legacyKey]);
  await legacy.fill('#gate-name',oldName);
  await legacy.fill('#gate-pass','new-game-phrase');
  await legacy.click('#gate-in');
  await legacy.waitForFunction(()=>document.querySelector('#who').innerText==='OldPlayer');
  await legacy.close();
  const returning=await open();
  await returning.fill('#gate-name',oldName);
  await returning.fill('#gate-pass','new-game-phrase');
  await returning.click('#gate-in');
  await returning.waitForFunction(()=>document.querySelector('#highscore').innerText==='007230');
  console.log('PASS legacy quick join converted to reusable passcode, old best restored');
  assert.deepEqual(errors,[]);
  console.log('PASS guest separation and credential storage');
})().catch(e=>{ console.error(e); process.exitCode=1; }).finally(async()=>{
  if(browser)await browser.close();
  await stop();
  fs.rmSync(folder,{recursive:true,force:true});
});
