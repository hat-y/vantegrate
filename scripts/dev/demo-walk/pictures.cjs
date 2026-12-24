// Pictures of a product: upload, drop, a bad file, main one, removal, edit form, header and list.
const L=require('./lib.cjs');const fs=require('fs');fs.mkdirSync('live/pic',{recursive:true});(async()=>{const{b,p}=await L.start();
p.on('pageerror',e=>console.log('PAGEERROR',e.message.slice(0,160)));p.on('response',r=>{if(r.status()>=400)console.log('HTTP',r.status(),r.request().method(),r.url().replace(L.B,''))});
// Real pictures of different shape and colour.
const make=(name,w,h,color)=>p.evaluate(([w,h,color,name])=>{const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,w,h);x.fillStyle='#fff';x.font=Math.floor(h/5)+'px sans-serif';x.fillText(name,w/10,h/2);return c.toDataURL('image/png').split(',')[1]},[w,h,color,name]).then(d=>({name:name+'.png',mimeType:'image/png',buffer:Buffer.from(d,'base64')}));
const files=[await make('roja',900,600,'#b3261e'),await make('verde',500,1000,'#1b6e3c'),await make('azul',800,800,'#1d4f91')];
const sec=()=>p.locator('main section').filter({has:p.locator('h3',{hasText:/^Fotos$/})}).first();
const srcs=()=>sec().locator('li img').evaluateAll(a=>a.map(i=>(i.getAttribute('src')||'').split('/').pop().slice(-6)+(i.complete&&i.naturalWidth?'':'(BROKEN)')));
const over=()=>p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
await L.open(p,'/sellium/products',1280);const links=await p.$$eval('a[href*="/sellium/products/"]',a=>[...new Set(a.map(e=>e.getAttribute('href')))]);
const at={1280:links[0],390:links[1]};
for(const w of [1280,390]){await L.open(p,at[w],w);await sec().waitFor();console.log(w,'before',await srcs(),'over',await over());await p.screenshot({path:`live/pic/empty_${w}.png`});
const inputs=sec().locator('input[type=file]');await inputs.first().setInputFiles(files);await sec().locator('li img').nth(2).waitFor();await p.waitForTimeout(1500);console.log(w,'uploaded',await srcs());
await inputs.first().setInputFiles({name:'nota.png',mimeType:'image/png',buffer:Buffer.from('not a picture')});await p.waitForTimeout(1500);console.log(w,'bad file:',(await sec().innerText()).split('\n').filter(t=>/nota|no |No /.test(t)).join(' | '));await sec().getByRole('button',{name:/^Descartar/}).click().catch(e=>console.log('no discard'));
await sec().scrollIntoViewIfNeeded();await p.screenshot({path:`live/pic/three_${w}.png`,fullPage:true});
await sec().getByRole('button',{name:'Hacer principal la foto 3'}).click();await p.waitForTimeout(2000);console.log(w,'third is main',await srcs());
console.log(w,'header',await p.$$eval('main header img',a=>a.map(i=>i.src.slice(-6)+' '+i.width+'x'+i.height)));
console.log(w,'targets under 44',await sec().locator('button').evaluateAll(a=>a.filter(e=>e.offsetParent&&e.getBoundingClientRect().height<44).map(e=>e.innerText)));
await p.reload();await sec().waitFor();await p.waitForTimeout(1500);console.log(w,'after reload',await srcs(),'over',await over());await p.screenshot({path:`live/pic/main_${w}.png`,fullPage:true});
await sec().getByRole('button',{name:'Quitar la foto 1'}).click();const d=p.getByRole('dialog');await d.waitFor();await p.screenshot({path:`live/pic/remove_${w}.png`});await d.getByRole('button',{name:'Quitar'}).click();await p.waitForTimeout(2000);console.log(w,'main removed',await srcs());
await p.locator('main header').getByRole('button',{name:'Editar'}).first().click().catch(async()=>{console.log(w,'edit via menu')});await p.getByRole('dialog').waitFor({timeout:4000}).catch(()=>console.log(w,'no edit form'));await p.waitForTimeout(1200);await p.screenshot({path:`live/pic/edit_${w}.png`});
await L.open(p,'/sellium/products',w);console.log(w,'list',await p.$$eval('main img',a=>a.map(i=>i.src.slice(-6)+' '+i.width+'x'+i.height+(i.naturalWidth?'':'(BROKEN)'))),'over',await over());await p.screenshot({path:`live/pic/list_${w}.png`})}
await b.close()})().catch(e=>console.error(e.message.slice(0,600)));
