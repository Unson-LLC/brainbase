import { chromium } from '/tmp/brainbase-d1-swap-PfS7aT/swapped/node_modules/playwright-core/index.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root='/home/ubuntu/orca/workspaces/brainbase/archerfish';
const page_html=`<!doctype html><html lang="ja"><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/ui/brainbase-tokens.css"><link rel=stylesheet href="/ui/inbox.css"><style>body{margin:0;padding:24px;font-family:system-ui,sans-serif;background:var(--bb-color-surface,#fff);color:var(--bb-color-ink,#111)}</style></head><body><div id=root></div>
<script type=module>
import {createInboxQueueUI} from '/ui/inbox-queue.js';
const SOURCES=[{kind:'agent_questions',label:'AIからの質問',group:'answer',status:'ok'}];
const items=[{id:'q1',kind:'agent_questions',group:'answer',title:'税込と税抜のどちらで出すか',from:'サンプルBot',blocking:true,waitingSince:new Date(Date.now()-3*864e5).toISOString(),receivedAt:new Date(Date.now()-3*864e5).toISOString(),revision:'q1',actions:[]}];
const view=createInboxQueueUI({root:document.getElementById('root'),port:{readInbox:async()=>({status:'ok',sources:SOURCES,items,dispositions:[],uncollected:['AIの成果の受け取り','その他の承認（ゲスト・自動化・Mana）']}),setDisposition:async()=>({status:'ok'}),runAction:async()=>({status:'ok'})}});
await view.load(); window.ready=true;
</script></body></html>`;
const srv=http.createServer((q,r)=>{ if(q.url==='/'){r.setHeader('content-type','text/html');return r.end(page_html);} const f=path.join(root,q.url.split('?')[0]); try{const b=fs.readFileSync(f);r.setHeader('content-type',f.endsWith('.css')?'text/css':'text/javascript');r.end(b);}catch{r.statusCode=404;r.end();}}).listen(0);
const port=srv.address().port;
const b=await chromium.launch({executablePath:'/home/ubuntu/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'});
for(const w of [1440,390]){
  const p=await b.newPage({viewport:{width:w,height:520}});
  await p.goto(`http://localhost:${port}/`); await p.waitForFunction('window.ready');
  const out=`${root}/verification/item6189-inbox-note/${w}-closed.png`;
  await p.screenshot({path:out});
  const btn=p.locator('.bb-inbox-uncollected-help'); const box=await btn.boundingBox();
  await btn.click();
  await p.screenshot({path:`${root}/verification/item6189-inbox-note/${w}-open.png`});
  const m=await p.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,txt:document.querySelector('.bb-inbox-uncollected').innerText,col:getComputedStyle(document.querySelector('.bb-inbox-uncollected')).color,bg:getComputedStyle(document.body).backgroundColor}));
  console.log(w,JSON.stringify({box,...m}));
}
await b.close(); srv.close();
