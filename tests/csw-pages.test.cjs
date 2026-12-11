const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../js/csw-pages.js'),'utf8');
const endpoint='https://script.google.com/a/macros/henricostudents.org/s/mock/exec';
function mount(config={},search='',view='feedback'){
  const frame={hidden:true,style:{}},help={hidden:true},status={hidden:false};let onMessage,onTimeout;
  const section={dataset:{cswView:view},querySelector:s=>({'[data-csw-frame]':frame,'[data-csw-help]':help,'[data-csw-status]':status})[s]};
  vm.runInNewContext(script,{window:{CSW_BOOKING:{webAppUrl:endpoint,feedbackEnabled:true,tutoringEnabled:true,...config},addEventListener:(_,f)=>onMessage=f},document:{querySelectorAll:()=>[section]},location:{origin:'http://127.0.0.1:8769',hostname:'127.0.0.1',search},URL,URLSearchParams,crypto:{randomUUID:()=> 'unique-frame'},setTimeout:f=>{onTimeout=f;return 1;},clearTimeout:()=>{}});
  return {frame,help,status,message:e=>onMessage&&onMessage(e),timeout:()=>onTimeout&&onTimeout()};
}
test('embedded feedback carries the booking code and shows help if school sign-in is blocked',()=>{const h=mount({},'?booking=booking-123&token=secret&email=private@example.com');assert.equal(new URL(h.frame.src).searchParams.get('booking'),'booking-123');assert.doesNotMatch(h.frame.src,/secret|email/);assert.equal(h.frame.hidden,false);h.timeout();assert.equal(h.frame.hidden,true);assert.match(h.status.textContent,/Sign in/);assert.equal(h.help.hidden,false);});
test('Google frame readiness must match both trusted origin and unique frame nonce',()=>{const h=mount();h.timeout();for(const event of [{origin:'https://evil.example',data:{type:'csw:resize',embedId:'unique-frame',height:800}},{origin:'https://g.googleusercontent.com',data:{type:'csw:resize',embedId:'other-frame',height:800}}]){h.message(event);assert.equal(h.frame.hidden,true);}h.message({origin:'https://g.googleusercontent.com',data:{type:'csw:resize',embedId:'unique-frame',height:800}});assert.equal(h.frame.hidden,false);assert.equal(h.status.hidden,true);assert.equal(h.frame.style.height,'800px');});
test('new views remain off until backend deployment and arbitrary endpoints cannot receive identifiers',()=>{for(const config of [{feedbackEnabled:false},{webAppUrl:'https://evil.example/exec'},{webAppUrl:'javascript:alert(1)'}]){const h=mount(config,'?booking=private');assert.equal(h.frame.src,undefined);}});
test('mock mode only uses an explicit same-origin loopback server',()=>{const good=mount({mockMode:true,webAppUrl:'http://127.0.0.1:8769/mock-app'});assert.match(good.frame.src,/^http:\/\/127\.0\.0\.1:8769\/mock-app/);const wrongPort=mount({mockMode:true,webAppUrl:'http://127.0.0.1:9000/mock-app'});assert.equal(wrongPort.frame.src,undefined);});
test('signup preserves calendar dates and organizer links on the site',()=>{
  const h=mount({},'?date=2026-12-16&manage=1&booking=private&embedId=old','signup');
  assert.deepEqual(Object.fromEntries(new URL(h.frame.src).searchParams),{date:'2026-12-16',manage:'1',embedId:'unique-frame'});
});
test('embedded tutoring waits for its own readiness message and resizes after sign-in',()=>{
  const h=mount({},'?booking=private','tutoring');
  assert.deepEqual(Object.fromEntries(new URL(h.frame.src).searchParams),{view:'tutoring',embedId:'unique-frame'});
  h.timeout();
  const resize=type=>h.message({origin:'https://g.googleusercontent.com',data:{type,embedId:'unique-frame',height:380}});
  resize('csw:resize'); assert.equal(h.frame.hidden,true);
  resize('tutoring:resize'); assert.equal(h.frame.hidden,false); assert.equal(h.frame.style.height,'380px');
});
