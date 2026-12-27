'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const source=fs.readFileSync(path.join(__dirname,'../src/ocs-app/public/assets/index.c87a5b08.js'),'utf8');
const code=source.slice(source.indexOf('class Process extends '),source.indexOf('const processes = reactive([]);'));
const ctx={events:{exports:EventEmitter},TextDecoder};vm.createContext(ctx);vm.runInContext(code+';this.Process=Process;',ctx);
const recorded='[1128/131218.543:ERROR:registration_protocol_win.cc(136)] TransactNamedPipe: 管道的另一端上无任何进程。 (0xE9)';
function fixture(){const diagnostic=[],error=[],report=ctx.Process.stderrReporter({diagnostic:line=>diagnostic.push(line),error:line=>error.push(line)});return {diagnostic,error,report};}
test('the exact recorded Crashpad registration diagnostic remains a warning without an account error',()=>{
 const f=fixture();f.report.write(Buffer.from(recorded+'\r\n'));f.report.end();assert.deepEqual(f.diagnostic,[recorded]);assert.deepEqual(f.error,[]);
});
test('Chromium path-style pipe-ended diagnostic is classified independently of localized text',()=>{
 const line='[1128/120815.429:ERROR:third_party\\crashpad\\crashpad\\util\\win\\registration_protocol_win.cc:136] TransactNamedPipe: The pipe has been ended. (0x6D)',f=fixture();f.report.write(line+'\n');assert.deepEqual(f.diagnostic,[line]);assert.deepEqual(f.error,[]);
});
test('mixed real failures are not swallowed by a neighboring Crashpad line',()=>{
 const f=fixture();f.report.write(recorded+'\n浏览器操作未完成： executable does not exist\n');f.report.end();assert.deepEqual(f.diagnostic,[recorded]);assert.deepEqual(f.error,['浏览器操作未完成： executable does not exist']);
});
test('split Playwright colour and control sequences are absent from the error toast',()=>{
 const f=fixture();f.report.write('\x1b[2');f.report.write('m启动失败\x1b[22m\x07\r\n');f.report.end();
 assert.deepEqual(f.error,['启动失败']);
});
test('unknown source, access denial and fatal crash-handler messages still trigger errors',()=>{
 const lines=['TransactNamedPipe: pipe failure (0xE9)',recorded.replace('registration_protocol_win.cc','other.cc'),recorded.replace('0xE9','0x5'),'[1128/131218.543:ERROR:crashpad_client_win.cc(130)] crash server failed to launch, self-terminating'];
 for(const line of lines){const f=fixture();f.report.write(line+'\n');assert.deepEqual(f.error,[line]);assert.deepEqual(f.diagnostic,[]);}
});
test('byte-wise UTF8 chunks and final unterminated diagnostics preserve exact messages',()=>{
 const f=fixture();for(const byte of Buffer.from(recorded))f.report.write(Buffer.from([byte]));f.report.end();assert.deepEqual(f.diagnostic,[recorded]);assert.deepEqual(f.error,[]);
 const failure=fixture();failure.report.write(Buffer.from('真实失败：未完成启动'));failure.report.end();assert.deepEqual(failure.error,['真实失败：未完成启动']);
});
test('an unbounded unterminated error is flushed and repeated end does not duplicate it',()=>{
 const f=fixture(),line='x'.repeat(65537);f.report.write(line);assert.deepEqual(f.error,[line]);f.report.end();f.report.end();assert.equal(f.error.length,1);
});
test('the production worker listener retains warning logs and still rejects real startup failures',async()=>{
 const shell=new EventEmitter();shell.stderr=new EventEmitter();shell.connected=true;
 const logs=[],toasts=[],processes=[],context={events:{exports:EventEmitter},TextDecoder,AbortController,setTimeout,clearTimeout,console,process:{env:{}},processes,
  __publicField:(object,key,value)=>object[key]=value,child_process:{fork:()=>shell},store:{render:{scripts:[],setting:{browser:{}}}},window:{},notify:(...args)=>toasts.push(args),
  remote:{path:{call:async()=>'synthetic-worker'},app:{call:async()=>'synthetic-root'},fs:{call:async()=>true},logger:{call:(...args)=>logs.push(args)}},
  createRemoteScriptWorker:()=>event=>{if(event==='close')queueMicrotask(()=>shell.emit('message',{event:'browser-closed',args:[]}));}};
 vm.createContext(context);vm.runInContext(code+';this.Process=Process;',context);
 const instance=new context.Process({uid:'fixture',name:'合成账号',cachePath:'synthetic',playwrightScripts:[]},{executablePath:'synthetic.exe'});processes.push(instance);await instance.init();
 shell.stderr.emit('data',Buffer.from(recorded+'\n'));assert.equal(toasts.length,0);assert.deepEqual(logs[0],['warn',recorded]);
 const starting=instance.waitForStartup(()=>instance.launch(),1000),rejected=assert.rejects(starting,/浏览器未完成启动/);await new Promise(resolve=>setImmediate(resolve));
 shell.stderr.emit('data',Buffer.from('浏览器操作未完成： fixture startup error\n'));shell.emit('message',{event:'startup-failed',args:[]});await rejected;
 assert.equal(toasts.length,1);assert.equal(toasts[0][1],'浏览器操作未完成： fixture startup error');assert.equal(logs[1][0],'error');shell.stderr.emit('end');await instance.close();
});
