import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright-core';

let server,browser,base;
before(async()=>{
  // 시안 원본은 배포하지 않는 design/source/에 있다. 앱 경로(/app/...)를 원본·캐릭터 원본·앱 글꼴 위치로 연결한다.
  // 실행: CHROME_BIN=<Chrome 경로> node --test design/source/conversation-layout.test.mjs (기본 npm run test:web에는 포함하지 않는다)
  const sourceRoot=resolve('design/source'),repoRoot=resolve('.');
  const mapPath=p=>p.startsWith('/app/brand/mascot/')?resolve('design/mascot',p.slice('/app/brand/mascot/'.length)):p.startsWith('/app/fonts/')?resolve('public/app/fonts',p.slice('/app/fonts/'.length)):resolve(sourceRoot,'.'+p);
  server=createServer(async(req,res)=>{try{const file=mapPath(new URL(req.url,'http://local').pathname);if(!file.startsWith(repoRoot+'/'))throw Error('path');const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.woff2':'font/woff2'};res.setHeader('Content-Type',types[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end();}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}/conversation-guided.html`;
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
});
after(async()=>{await browser?.close();await new Promise(r=>server?.close(r));});
const open=async(page,view)=>{await page.goto(base+'?view='+view);await page.locator('.g-app').waitFor();};
const guide=(page,name)=>page.locator(`[data-guide="${name}"]`).first();

test('the customer flow keeps reviewer controls separate and retains a typed request through login',async()=>{
  const p=await browser.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await open(p,'welcome');await p.locator('#chat-input').fill('광진구에서 7.1억 이내로 청약을 찾고 있어요.');await p.locator('#composer').evaluate(f=>f.requestSubmit());
  assert.equal(await p.locator('.auth-layout').count(),1);await p.locator('[data-action="demo-login"]').click();
  assert.equal(await p.locator('input[name="budget"]').inputValue(),'710000000');assert.equal(await p.locator('input[name="region"]:checked').count(),1);
  assert.equal(await p.locator('.context-panel,#view-select,#pdf-state,.journey,.user-message').count(),0);
  assert.equal(await p.locator('.g-optional[open]').count(),0);assert.equal(await p.locator('#g-include-closed').count(),0);
  await p.locator('#condition-form button[type="submit"]').click();await p.locator('.g-results-group').first().waitFor();
  assert.match(await p.locator('.g-results-group').first().textContent(),/조건을 충족한 공고 1/);assert.equal(await p.locator('.g-result-card').count(),2);
  assert.equal(await p.locator('dialog[open]').count(),0);await guide(p,'review').click();assert.match(await p.locator('dialog').textContent(),/디자인 검토용/);assert.equal(await p.locator('[data-guide="pdf-case"]').count(),3);
  assert.deepEqual(errors,[]);await p.close();
});

test('model selection is required; a specific room is optional for comparison and unknown prices stay held',async()=>{
  const p=await browser.newPage();await open(p,'results');await p.locator('[data-guide="pick-notice"][data-id="A"]').click();
  assert.ok(await p.locator('[data-action="start-compare"]').isDisabled());await p.locator('[name="g-model"][value="84A"]').check();
  assert.equal(await p.locator('[name="g-model"]:checked').evaluate(el=>el===document.activeElement),true);assert.ok(await p.locator('[data-action="start-compare"]').isEnabled());assert.match(await p.locator('.g-chosen-price').textContent(),/7.1억 원–7.3억 원/);
  await p.locator('details').filter({has:p.locator('#room-select')}).evaluate(el=>el.open=true);await p.locator('#room-select').selectOption('101동 102호');assert.ok(await p.locator('[data-action="start-compare"]').isDisabled());
  await p.locator('#room-select').selectOption('range');await p.locator('[data-action="start-compare"]').click();await p.locator('.g-trade-choice').waitFor();
  assert.equal(await p.locator('.g-topics button').count(),5);assert.equal(await p.locator('.comparison-bars,.context-panel').count(),0);
  await p.locator('[name="g-trade"][value="분양권"]').check();assert.match(await p.locator('.g-answer-card').textContent(),/정상 0건/);
  await p.locator('[name="g-trade"][value="입주권"]').check();assert.match(await p.locator('.g-answer-card').textContent(),/실패.*정상 0건으로 처리하지/);
  await guide(p,'review').click();await p.locator('[data-guide="pdf-case"][data-pdf="conflict"]').click();assert.ok(await p.locator('[data-action="start-compare"]').isDisabled());assert.match(await p.locator('.g-answer-card').textContent(),/다른 공고 회차/);
  await p.close();
});

test('cash stays analysis-specific, same-day shortages are paired, and expected funds have a relevant option',async()=>{
  const p=await browser.newPage();await open(p,'funding');assert.equal(await p.locator('.metric-grid').count(),0);
  await p.locator('#funding-room').selectOption('101동 101호');await p.locator('#funding-form button[type="submit"]').click();
  assert.match(await p.locator('.metric-grid').textContent(),/2,100만 원.*1,700만 원/);assert.equal(await p.locator('#funding-form').count(),0);
  await guide(p,'edit-funds').click();await p.locator('[name="date"]').fill('2026-12-11');await p.locator('#funding-form button[type="submit"]').click();
  assert.match(await p.locator('.metric-grid').textContent(),/2,100만 원.*2,100만 원/);
  await guide(p,'edit-funds').click();await p.locator('#g-certainty').selectOption('확정');assert.ok(await p.locator('.g-expected').isHidden());
  await guide(p,'new').click();await guide(p,'begin').click();await p.locator('[data-action="go"][data-view="library"]').first().click();
  await guide(p,'review').click();await p.locator('[data-guide="preview"][data-view="funding"]').click();assert.equal(await p.locator('[name="cash"]').inputValue(),'0');assert.equal(await p.locator('[name="extra"]').inputValue(),'0');await p.close();
});

for(const width of [1440,390])test(`all 21 review views load at ${width}px without horizontal page overflow`,async()=>{
  const p=await browser.newPage({viewport:{width,height:1000}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
  for(const view of ['welcome','login','conditions','results','selected','comparison','funding','commute','legal','news','evidence','report','profile','library','account','flow','alert','loading','held','empty','error']){
    await open(p,view);assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,view);
    assert.ok(await p.locator('h1,h2').count(),view);assert.equal(await p.locator('img').evaluateAll(images=>images.filter(i=>i.complete&&!i.naturalWidth).length),0,view);
  }
  assert.deepEqual(errors,[]);await p.close();
});

test('known-notice entry waits for a choice, and cancelling the closed-notice option changes no search result',async()=>{
  const p=await browser.newPage();await open(p,'welcome');await guide(p,'known-notice').click();
  await p.locator('[data-action="demo-login"]').click();assert.equal(await p.locator('dialog[open] [data-guide="pick-notice"]').count(),4);
  await p.locator('dialog [data-guide="pick-notice"][data-id="B"]').click();assert.equal(await p.locator('dialog[open]').count(),0);assert.match(await p.locator('.g-selected-heading').textContent(),/합성 나래/);
  await open(p,'results');const before=await p.locator('.g-results-group').first().textContent();await p.locator('#g-include-closed').check();
  assert.equal(await p.locator('dialog[open]').count(),1);await p.getByRole('button',{name:'취소',exact:true}).click();assert.equal(await p.locator('#g-include-closed').isChecked(),false);assert.equal(await p.locator('.g-results-group').first().textContent(),before);
  await p.close();
});

test('source inspection returns to the same selection, and saved report values survive later condition changes',async()=>{
  const p=await browser.newPage();await open(p,'comparison');await p.locator('details').first().evaluate(el=>el.open=true);await guide(p,'source').click();
  assert.equal(await p.locator('dialog[open]').count(),1);await guide(p,'close').click();assert.equal(await p.locator('.g-trade-choice').count(),1);
  await p.locator('#chat-input').fill('보고서 정리해줘');await p.locator('#composer').evaluate(f=>f.requestSubmit());await p.locator('[data-action="save-report"]').click();const frozen=await p.locator('#print-report').textContent();
  await guide(p,'review').click();await p.locator('[data-guide="preview"][data-view="conditions"]').click();await p.locator('[name="budget"]').fill('600000000');await p.locator('#condition-form button[type="submit"]').click();await p.locator('[data-action="apply-condition"]').click();await p.locator('.g-results-group').first().waitFor();
  await guide(p,'review').click();await p.locator('[data-guide="preview"][data-view="report"]').click();assert.equal(await p.locator('#print-report').textContent(),frozen);await p.close();
});

test('selected range and next action remain visible together on a phone',async()=>{
  const p=await browser.newPage({viewport:{width:390,height:844}});await open(p,'selected');
  await p.locator('[name="g-model"][value="84A"]').check();const price=p.locator('.g-action-price'),next=p.locator('[data-action="start-compare"]');
  assert.ok(await price.isVisible());assert.match(await price.textContent(),/7.1억 원–7.3억 원/);assert.ok(await next.isEnabled());
  const scroller=await p.locator('.g-scroll').boundingBox();for(const control of [price,next]){const box=await control.boundingBox();assert.ok(box.y>=scroller.y&&box.y+box.height<=scroller.y+scroller.height+1);}
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await p.close();
});
