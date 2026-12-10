const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../js/csw-pages.js'),'utf8');
const endpoint='https://script.google.com/a/macros/henricostudents.org/s/mock/exec';
function mount(config={},search=''){
  const frame={hidden:true,style:{}},link={hidden:true},status={hidden:false};let onMessage,onTimeout;
  const section={dataset:{cswView:'feedback'},querySelector:s=>({'[data-csw-frame]':frame,'[data-csw-open]':link,'[data-csw-status]':status})[s]};
  vm.runInNewContext(script,{window:{CSW_BOOKING:{webAppUrl:endpoint,feedbackEnabled:true,...config},addEventListener:(_,f)=>onMessage=f},document:{querySelectorAll:()=>[section]},location:{origin:'http://127.0.0.1:8769',hostname:'127.0.0.1',search},URL,URLSearchParams,crypto:{randomUUID:()=> 'unique-frame'},setTimeout:f=>{onTimeout=f;return 1;},clearTimeout:()=>{}});
  return {frame,link,status,message:e=>onMessage&&onMessage(e),timeout:()=>onTimeout&&onTimeout()};
}
test('website feedback link preserves only the booking identifier and has a sign-in fallback',()=>{const h=mount({},'?booking=booking-123&token=secret&email=private@example.com');assert.equal(new URL(h.link.href).searchParams.get('booking'),'booking-123');assert.doesNotMatch(h.link.href,/secret|email/);assert.equal(h.frame.hidden,false);h.timeout();assert.equal(h.frame.hidden,true);assert.match(h.status.textContent,/sign in/);assert.equal(h.link.hidden,false);});
test('Google frame readiness must match both trusted origin and unique frame nonce',()=>{const h=mount();h.timeout();for(const event of [{origin:'https://evil.example',data:{type:'csw:resize',embedId:'unique-frame',height:800}},{origin:'https://g.googleusercontent.com',data:{type:'csw:resize',embedId:'other-frame',height:800}}]){h.message(event);assert.equal(h.frame.hidden,true);}h.message({origin:'https://g.googleusercontent.com',data:{type:'csw:resize',embedId:'unique-frame',height:800}});assert.equal(h.frame.hidden,false);assert.equal(h.status.hidden,true);assert.equal(h.frame.style.height,'800px');});
test('new views remain off until backend deployment and arbitrary endpoints cannot receive identifiers',()=>{for(const config of [{feedbackEnabled:false},{webAppUrl:'https://evil.example/exec'},{webAppUrl:'javascript:alert(1)'}]){const h=mount(config,'?booking=private');assert.equal(h.frame.src,undefined);assert.equal(h.link.hidden,true);}});
test('mock mode only uses an explicit same-origin loopback server',()=>{const good=mount({mockMode:true,webAppUrl:'http://127.0.0.1:8769/mock-app'});assert.match(good.frame.src,/^http:\/\/127\.0\.0\.1:8769\/mock-app/);const wrongPort=mount({mockMode:true,webAppUrl:'http://127.0.0.1:9000/mock-app'});assert.equal(wrongPort.frame.src,undefined);});
