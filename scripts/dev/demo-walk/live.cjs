const L=require('./lib.cjs');const ids=require('./ids.json');const fs=require('fs');fs.mkdirSync('/tmp/apps-audit/live',{recursive:true});
(async()=>{const{b,p}=await L.start();const S=n=>p.screenshot({path:'/tmp/apps-audit/live/'+n+'.png',fullPage:true});const say=(...a)=>console.log(...a);
await L.open(p,'/arconte/mesa-de-entrada',1280);await S('mesa');let n=0;p.on('request',r=>{if(/api\/arconte\/documents(\?|$)/.test(r.url()))n++});await p.waitForTimeout(13000);say('requests idle 13s with a stuck one:',n);
await L.open(p,'/arconte/documentos/'+ids['00001288'],1280);await S('iva');say('approve enabled with wrong VAT:',await p.getByRole('button',{name:'Aprobar'}).isEnabled());
await p.getByRole('button',{name:/Ir al campo: IVA/}).click();await p.fill('#f-vatAmount','55.125,00');await p.fill('#f-perceptionsAmount','7.875,00');await p.getByRole('button',{name:'Guardar cambios'}).click();await p.waitForTimeout(2500);say('approve enabled after fixing:',await p.getByRole('button',{name:'Aprobar'}).isEnabled());await S('iva_ok');
await L.open(p,'/arconte/documentos/'+ids['00000310'],1280);await S('moneda');
await L.open(p,'/arconte/documentos/'+ids['00001251-bis'],1280);say('replacement blocked:',(await p.locator('[data-testid=to-resolve]').innerText()).split('\n').slice(0,6).join(' | '));
await L.open(p,'/arconte/estadisticas',1280);await S('stats_before');
await L.open(p,'/arconte/documentos/'+ids['00001251'],1280);say('exported has Eliminar:',await p.getByRole('button',{name:'Eliminar'}).count(),'Releer:',await p.getByRole('button',{name:'Releer'}).count());await p.getByRole('button',{name:'Anular documento'}).first().click();await p.waitForTimeout(400);await S('anular');
await p.locator('[role=dialog] textarea,[role=dialog] input').first().fill('El proveedor la reemplazó por otra');await p.locator('[role=dialog]').getByRole('button',{name:/Anular/}).click();await p.waitForTimeout(2500);await S('anulado');
await L.open(p,'/arconte/documentos/'+ids['00001251-bis'],1280);say('replacement after void:',(await p.locator('[data-testid=to-resolve]').innerText()).split('\n').slice(0,4).join(' | '));
await L.open(p,'/arconte/documentos/'+ids.stuck,1280);await S('trabada');say('Releer enabled:',await p.getByRole('button',{name:'Releer'}).isEnabled(),'Eliminar enabled:',await p.getByRole('button',{name:'Eliminar'}).isEnabled());
await L.open(p,'/arconte/estadisticas',1280);await S('stats_after');await L.open(p,'/arconte/mesa-de-entrada',390);await S('mesa_cel');await b.close()})().catch(e=>{console.error(e.message.slice(0,500));process.exit(1)})
