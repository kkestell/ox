// Run from any directory containing playwright@1.65.1. Argument: built bridge path.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {webkit} from 'playwright';

const received = [];
const server = http.createServer(async (req, res) => {
  if (req.url === '/echo') {
    assert.equal(req.method, 'POST');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString(); received.push(body); res.end(body); return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <script>window.first=[window.token,new Date().getUTCFullYear()];setTimeout(()=>window.elapsed=true,30000);
    window.trace=[];for(const type of ['touchstart','touchend','click','dblclick'])
      addEventListener(type,e=>trace.push([type,e.target.id,e.isTrusted,e.detail]),true)</script>
    <style>button{width:42px;height:32px}input{font-size:16px}#R{padding:30px;user-select:none;-webkit-touch-callout:none}</style>
    <button id=A>A</button><button id=B>B</button>
    <form id=F><input id=I aria-label="Text" value="existing" autocapitalize="off" autocorrect="off"><button>Submit</button></form>
    <div id=R>Right-click target</div>
    <script>window.actions=[];
    for(const type of ['keydown','keyup','input','submit','contextmenu','click','touchstart','touchend'])
      addEventListener(type,e=>{actions.push([type,e.target.id,e.isTrusted,e.key??null]);
        if(type==='submit'||type==='contextmenu'||type==='keydown'&&e.key==='Tab')e.preventDefault()},true)</script>`);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
let browser;
try {
  browser = await webkit.launch({executablePath: process.argv[2]});
  const page = await browser.newPage({viewport:null,hasTouch:true});
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {window.token='installed'});
  await page.clock.install({time:new Date('2001-01-01T00:00:00Z')});
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.deepEqual(await page.evaluate(()=>window.first),['installed',2001]);
  await page.clock.fastForward(30000); assert.equal(await page.evaluate(()=>window.elapsed),true);
  console.log('First inline script saw bootstrap + clock; 30s timer fired.');
  await page.route('**/echo', async route=>{
    assert.equal(route.request().postData(),'original'); await route.continue({postData:'rewritten'});
  });
  assert.equal(await page.evaluate(async()=> (await fetch('/echo',{method:'POST',body:'original'})).text()), 'rewritten');
  assert.deepEqual(received,['rewritten']); console.log('Intercepted original; server and page received rewritten POST.');
  console.log('Safari reports',await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,navigator.userAgent]));
  const centers={};
  for (const id of ['A','B']) {
    const button=page.getByRole('button',{name:id,exact:true}); const {x,y,width,height}=await button.boundingBox();
    centers[id]=[x+width/2,y+height/2]; await button.click();
  }
  const sequence='ABBAABBA';for (const id of sequence) await page.mouse.click(...centers[id]);
  const trace=await page.evaluate(()=>window.trace);console.log(JSON.stringify(trace));
  for (const type of ['touchstart','touchend','click']) assert.deepEqual(trace.filter(e=>e[0]===type),[...'AB'+sequence].map(id=>[type,id,true,type==='click'?1:0]));
  assert.ok(!trace.some(e=>e[0]==='dblclick')); console.log('10/10 independent trusted single clicks, no dblclick.');
  const takeActions=()=>page.evaluate(()=>window.actions.splice(0));
  await takeActions();
  await page.getByText('Right-click target',{exact:true}).click({button:'right'});
  const right=await takeActions();
  assert.deepEqual(right.filter(e=>e[0].startsWith('touch')),[['touchstart','R',true,null],['touchend','R',true,null]]);
  assert.ok(!right.some(e=>e[0]==='click')); console.log('Right-click delivered one trusted long press, no click:',JSON.stringify(right));

  const field=page.getByRole('textbox',{name:'Text'});
  await field.focus();
  for (const key of ['Enter','Escape','Tab','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End']) {
    if (key==='Enter') await field.press(key); else await page.keyboard.press(key);
    const events=await takeActions();
    const value=key==='Space'?' ':key;
    assert.deepEqual(events.filter(e=>e[0].startsWith('key')),[['keydown','I',true,value],['keyup','I',true,value]]);
    if(key==='Enter') assert.deepEqual(events.filter(e=>e[0]==='submit'),[['submit','F',true,null]]);
  }
  console.log('10/10 trusted key pairs on the focused text field; Enter submitted the form.');
  for(const text of ['/Users/sam/Developer/cove','Fix the sidebar','']) {
    await field.fill(text);
    assert.equal(await field.inputValue(),text);
    const inputs=(await takeActions()).filter(e=>e[0]==='input');
    assert.ok(inputs.length>0);
    assert.ok(inputs.every(e=>e[1]==='I'&&e[2]===true));
  }
  console.log('3/3 fills matched exactly, with trusted input events.');
  // A long press must produce a native contextmenu to satisfy right-click parity.
  assert.deepEqual(right.filter(e=>e[0]==='contextmenu'),[['contextmenu','R',true,null]]);
  await page.close();
} finally {await browser?.close();server.close();}
