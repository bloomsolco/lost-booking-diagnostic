import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x=>x[1]);
let passed=0;
for(const keyName of ['license_key','license','key']){
 const url=new URL(`https://diagnostic.bloomsol.co/?email=fixture%40example.test&${keyName}=FAKE-LICENSE&utm_source=test#secret`);
 const listeners={},elements={},tags=[];let printed=0;
 const el=id=>elements[id]??={value:'',style:{},classList:{remove(){},toggle(){}},addEventListener(n,f){listeners[id+':'+n]=f;}};
 const document={readyState:'complete',referrer:'https://checkout.example.test/receipt?email=fixture@example.test#secret',head:{appendChild(t){assert(!url.href.includes('FAKE-LICENSE'));assert(!url.search.includes('email'));tags.push(t);}},createElement(){return {};},getElementById:el,querySelector(){return null;},querySelectorAll(){return []},addEventListener(){}};
 const window={addEventListener(n,f){listeners[n]=f;},print(){printed++;}};
 const ctx=vm.createContext({window,document,location:url,history:{state:null,replaceState(a,b,v){url.href=v;}},URL,URLSearchParams,Date,sessionStorage:{getItem(){return null;}},setInterval,clearInterval,setTimeout,gtag(...args){window.gtag(...args);}});
 vm.runInContext(scripts[0],ctx);vm.runInContext(scripts[1],ctx);
 assert.equal(el('email').value,'fixture@example.test');assert.equal(el('license').value,'FAKE-LICENSE');assert.equal(window.consumePurchasePrefill,undefined);
 const events=()=>window.dataLayer.map(x=>Array.from(x));
 assert(!JSON.stringify(events()).includes('FAKE-LICENSE'));assert(!JSON.stringify(events()).includes('fixture@'));assert.equal(tags.length,1);
 assert(events().some(x=>x[1]==='intake_page_view'));assert(!events().some(x=>x[1]==='intake_start'));
 listeners['formView:input']({isTrusted:false});assert(!events().some(x=>x[1]==='intake_start'));
 listeners['formView:input']({isTrusted:true});listeners['formView:input']({isTrusted:true});assert.equal(events().filter(x=>x[1]==='intake_start').length,1);
 listeners.afterprint();assert(!events().some(x=>x[1]==='report_print_dialog_closed'));
 vm.runInContext('savePDF()',ctx);assert.equal(printed,1);listeners.afterprint();assert(events().some(x=>x[1]==='report_print_requested'));assert(events().some(x=>x[1]==='report_print_dialog_closed'));assert(!events().some(x=>x[1]==='report_save'));assert.equal(vm.runInContext('reportSaved',ctx),false);passed++;
}
// URL rewrite failure must leave analytics unloaded, while preserving functional prefill.
const win={};const ctx=vm.createContext({window:win,location:new URL('https://diagnostic.bloomsol.co/?key=FAKE'),URL,URLSearchParams,document:{referrer:''},history:{replaceState(){throw Error('blocked');}}});vm.runInContext(scripts[0],ctx);assert.equal(win.gtag,undefined);assert.equal(win.consumePurchasePrefill().key,'FAKE');passed++;
assert(!html.includes('No analytics.'));console.log(`${passed} measurement/privacy scenarios passed`);
