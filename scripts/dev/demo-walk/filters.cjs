// The counted columns of an order in lists (sort, filter, chips), «Ver todos» with what is in use,
// and coming back to a record. Run many.py first.
const L=require('./lib.cjs');const fs=require('fs');fs.mkdirSync('live/filters',{recursive:true});(async()=>{const{b,p}=await L.start();
p.on('pageerror',e=>console.log('PAGEERROR',e.message.slice(0,200)));p.on('response',r=>{if(r.status()>=400&&!r.url().includes('/file'))console.log('HTTP',r.status(),r.request().method(),r.url().replace(L.B,'').slice(0,160))});
const shot=n=>p.screenshot({path:`live/filters/${n}.png`,fullPage:false});
const wait=(n=1800)=>p.waitForTimeout(n);
const over=()=>p.evaluate(()=>[document.documentElement.scrollWidth-innerWidth,[...document.querySelectorAll('[data-testid=data-table-scroll],[data-testid=entity-list-table]')].filter(e=>e.offsetParent).map(e=>e.scrollWidth-e.clientWidth)]);
const chips=scope=>scope.locator('button[aria-label^="Quitar "]').evaluateAll(a=>a.map(e=>e.getAttribute('aria-label')));
const panel=()=>p.getByRole('dialog',{name:'Filtros'});
const add=async(scope,field,op,values)=>{await scope.getByRole('button',{name:/^Filtros/}).click();await panel().getByRole('button',{name:'Agregar condición'}).click();await panel().getByRole('combobox',{name:/Campo de la condición/}).last().selectOption(field);await panel().getByRole('combobox',{name:/Operador de/}).last().selectOption(op);const row=panel().getByTestId(`filter-criterion-${field}`).last();const inputs=row.locator('input,select[aria-label^="Valor de"]');for(let i=0;i<values.length;i++){const t=inputs.nth(i);(await t.evaluate(e=>e.tagName))==='SELECT'?await t.selectOption(values[i]):await t.fill(values[i])}};
const apply=async()=>{await panel().getByRole('button',{name:'Aplicar'}).click();await wait()};
const first=()=>p.locator('tbody tr').evaluateAll(r=>r.slice(0,3).map(x=>x.innerText.replace(/\s+/g,' ').trim()));
for(const w of[1280,1024,390]){console.log('\n##',w,'main list');await L.open(p,'/sellium/orders',w);await wait();console.log(' over',JSON.stringify(await over()));await shot(`orders_${w}`);
if(w>=1024){for(const head of['Fecha','Productos','Total']){const out=[];for(let i=0;i<3;i++){const h=p.getByRole('columnheader',{name:head});await h.getByRole('button').click();await wait();out.push((await h.getAttribute('aria-sort'))[0]+' '+(new URL(p.url()).searchParams.get('sort')||'-')+': '+(await first()).map(r=>r.split(' ').slice(0,1)).join(','))}console.log(' sort',head,out.join(' | '))}}
await add(p,'total','__between',['300000','800000']);await shot(`orders_${w}_panel`);await apply();await add(p,'status','__eq',['borrador']);await apply();
console.log(' chips',JSON.stringify(await chips(p)),'|',(await p.locator('main').innerText()).split('\n').filter(t=>/Mostrando/.test(t)).join(''),'| url',decodeURIComponent(new URL(p.url()).search));await shot(`orders_${w}_filtered`);
await L.open(p,'/sellium/orders',w);await wait();await add(p,'createdAt','__lt',['2000-01-01']);await apply();console.log(' before 2000',(await p.locator('main').innerText()).includes('No encontramos resultados'))}
for(const[list,q,name]of[['customers','Tornillo','client'],['products','Taladro','product']]){for(const w of[1280,1024,390]){console.log('\n##',w,name);await L.open(p,`/sellium/${list}?q=${q}`,w);await wait();const href=await p.$eval(`a[href*="/sellium/${list}/"]`,e=>e.getAttribute('href'));await L.open(p,href,w);await wait();
await p.getByTestId('entity-tab-related').click();const s=p.getByRole('region',{name:'Pedidos'});
console.log(' create',await s.getByRole('button',{name:/^Nuevo/}).allInnerTexts());
await add(s,'total','__gt',['200000']);await apply();await add(s,'createdAt','__gte',['2026-01-01']);await apply();if(name==='product'){await add(s,'productQty','__lte',['4']);await apply()}
if(w>=1024){await s.getByRole('columnheader',{name:'Total'}).getByRole('button').click();await wait();}else{await s.getByLabel('Ordenar').selectOption('asc:total');await wait()}
const next=s.getByRole('button',{name:'Siguiente'});if(await next.count()&&await next.isEnabled()){await next.click();await wait()}
const state=async()=>({chips:await chips(s),count:await s.locator('h2').innerText(),page:await s.locator('nav').allInnerTexts().then(t=>t.join('').replace(/\s+/g,' ')),first:w>=640?(await s.locator('tbody tr').first().innerText()).split(/\s+/)[0]:(await s.getByRole('listitem').first().innerText()).split(/\s+/)[0]});
await p.mouse.wheel(0,500);await wait(600);const before=await state(),y=await p.evaluate(()=>scrollY);console.log(' left',JSON.stringify(before),'y',y,'over',JSON.stringify(await over()));await shot(`${name}_${w}_left`);
const link=w>=640?s.locator('tbody tr a[href*="/sellium/orders/"]').nth(1):s.getByRole('listitem').nth(1).locator('a[href*="/sellium/orders/"]');await link.scrollIntoViewIfNeeded();const clickedAt=await p.evaluate(()=>scrollY);await link.click();await p.waitForURL(/\/sellium\/orders\//);await wait();await p.goBack();await wait(3500);
const after=await state();console.log(' back',JSON.stringify(after),'y',await p.evaluate(()=>scrollY),'expected',clickedAt,'same',JSON.stringify(after)===JSON.stringify(before),'tab',await p.getByTestId('entity-tab-related').getAttribute('aria-selected'));await shot(`${name}_${w}_back`);
await s.getByRole('link',{name:'Ver todos los Pedidos'}).click();await p.waitForURL(/\/sellium\/orders\?/);await wait(3500);console.log(' ver todos',decodeURIComponent(new URL(p.url()).search).replace(/[0-9a-f-]{36}/,'…'),'|',JSON.stringify(await chips(p)),'|',(await p.locator('main').innerText()).split('\n').filter(t=>/Solo los pedidos|Mostrando/.test(t)).join(' / '));await shot(`${name}_${w}_vertodos`);
await p.goBack();await wait(3500);console.log(' back from ver todos',JSON.stringify(await state())===JSON.stringify(before));
await L.open(p,href,w);await wait();console.log(' fresh: tab related',await p.getByTestId('entity-tab-related').getAttribute('aria-selected'),'url',new URL(p.url()).search||'clean')}}
await b.close()})().catch(e=>{console.log('FAIL',e.message.slice(0,600));process.exit(1)})
