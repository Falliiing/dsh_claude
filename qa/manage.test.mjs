import test from 'node:test';
import assert from 'node:assert/strict';
import {createManagement,toTiming} from '../src/manage.ts';
const ok=value=>({ok:true,value});
const task={id:'task-1',title:'Report',prompt:'Report activity',kind:'daily',scheduledAt:'2030-01-01T01:00:00Z',status:'active',target:{kind:'new_once'},updatedAt:'2027-01-01T00:00:00Z'};
const entry={entryId:'include:notes',patchId:'notes',moduleName:'@demo/notes',enabled:true,fiberPhase:'active',meta:{title:{en:'Notes',zh:'笔记'}}};
const form={kind:'daily',interval:'15',zone:'Asia/Shanghai',time:'09:30',days:[5,2,1],at:'2030-01-31T10:17',expression:'30 9 * * 1',rrule:'DTSTART:20300131T120000Z\nRRULE:FREQ=DAILY;COUNT=1'};
const error=code=>e=>e.code===code;

test('management handles unavailable hosts and read-only inventory without issuing mutations',async()=>{
  const missing=createManagement({});
  await assert.rejects(missing.plugins('en'),error('unavailable'));
  await assert.rejects(missing.tasks(),error('unavailable'));
  const svc=createManagement({get:k=>k==='remote.pluginInventory'?{list:async()=>ok({entries:[entry]})}:undefined});
  const [r]=await svc.plugins('zh-CN');assert.equal(r.name,'笔记');assert.equal(r.reason,'readonly');
  await assert.rejects(svc.toggle(r),error('readonly'));
});

test('plugin list joins exact bundle rows and protects this plugin before and after confirmation',async()=>{
  const calls=[];
  const own={...entry,moduleName:'@dsh-external/claude-code',entryId:'include:claude-code-core',patchId:'claude-code-core'};
  const rows=[entry,own,{...entry,moduleName:'@demo/unmanaged',entryId:'x',patchId:undefined,readOnlyReason:'unaddressable'}];
  const pluginManager={listPlugins:async()=>ok(rows),listBundles:async()=>ok([
    {name:'@demo/notes',enabled:true,installed:true,version:'1.1',rows:[{rowId:'notes',entryId:entry.entryId,moduleName:entry.moduleName}]},
    {name:'@demo/paused',enabled:false,installed:true,rows:[]},
    {name:'@demo/market',enabled:false,installed:false,rows:[]},
  ]),setPluginEnabled:async(id,enabled)=>{calls.push([id,enabled]);return ok({target:id,enabled,application:'applied'});},
  setBundleEnabled:async(id,enabled)=>{calls.push([id,enabled]);return ok({target:id,enabled,application:'restart-required'});}};
  const svc=createManagement({remote:{pluginManager}});
  const all=await svc.plugins('en');assert.equal(all.length,4);
  const notes=all.find(r=>r.id===entry.entryId),self=all.find(r=>r.id===own.entryId);
  assert.equal(notes.version,'1.1');assert.equal(self.reason,'protected');
  await assert.rejects(svc.toggle({...self,reason:undefined}),error('readonly'));
  await assert.rejects(svc.toggle({...notes,enabled:false}),error('changed'));
  assert.equal(calls.length,0);
  assert.equal((await svc.toggle(notes)).application,'applied');
  assert.equal((await svc.toggle(all.find(r=>r.id==='@demo/paused'))).application,'restart-required');
  assert.deepEqual(calls,[[entry.entryId,false],['@demo/paused',true]]);
});

test('revoked access or changed plugin prevents a stale toggle',async()=>{
  let grant=true,writes=0;
  const pluginManager={listPlugins:async()=>ok([entry]),setPluginEnabled:async()=>{writes++;return ok({application:'applied'});}};
  const svc=createManagement({remote:{pluginManager},remoteAccess:{whenAccess(name,start){if(grant||!name.endsWith('/setPluginEnabled'))return start();return ()=>{};}}});
  const [plugin]=await svc.plugins('en');grant=false;
  await assert.rejects(svc.toggle(plugin),error('changed'));
  assert.equal(writes,0);assert.equal((await svc.plugins('en'))[0].reason,'readonly');
});

test('failed, overridden and cancelled changes do not look successful',async()=>{
  for(const application of ['failed','overridden','cancelled']){
    const svc=createManagement({remote:{pluginManager:{listPlugins:async()=>ok([entry]),setPluginEnabled:async()=>ok({application,error:{diagnostic:'Host refused'}})}}});
    await assert.rejects(svc.toggle((await svc.plugins('en'))[0]),/Host refused/);
  }
});

test('typed schedule timing requires a real explicit calendar, correct units and ISO weekdays',()=>{
  assert.deepEqual(toTiming(form),{kind:'daily',daily:{time:'09:30:00',time_zone:'Asia/Shanghai'}});
  assert.deepEqual(toTiming({...form,kind:'weekly'}).weekly.weekdays,[1,2,5]);
  assert.deepEqual(toTiming({...form,kind:'at'}).at,{date:'2030-01-31',time:'10:17:00',time_zone:'Asia/Shanghai'});
  assert.equal(toTiming({...form,kind:'every'}).every_seconds,900);
  assert.equal(toTiming({...form,kind:'rrule'}).rrule,form.rrule);
  assert.equal(toTiming({...form,kind:'cron'}).cron.expression,form.expression);
  for(const invalid of [{kind:'at',at:'2030-02-31T12:00'},{kind:'every',interval:'0'},{kind:'weekly',days:[]},{kind:'cron',expression:'oops'},{zone:'bad/time'},{time:'34:89'}])assert.throws(()=>toTiming({...form,...invalid}));
});

test('schedule create, pause, resume and delete use exact task identity and last known update revision',async()=>{
  const received=[];
  const schedule={catalog:async()=>ok([{...task,id:'paused',status:'paused'},task]),
    create:async r=>{received.push(r);return ok(task);},
    edit:async r=>{received.push(r);return ok(r.action==='delete'?{id:task.id,deleted:true}:task);},
    run:async r=>{received.push(r);return ok(task);},history:async r=>{received.push(r);return ok({id:r.id,records:[]});}};
  const svc=createManagement({remote:{schedule}});
  const rows=await svc.tasks();assert.equal(rows[0].id,task.id);
  const input={title:'Report',prompt:'Run the report',timing:toTiming(form),target:{kind:'session',sessionId:'current'}};
  await svc.create(input);await svc.edit(task,{active:false});await svc.edit(task,{active:true});await svc.run(task);await svc.history(task,'prev');await svc.edit(task,'delete');
  const base={id:task.id,expectedUpdatedAt:task.updatedAt};
  assert.deepEqual(received,[input,{...base,action:'update',patch:{active:false}},{...base,action:'update',patch:{active:true}},{id:task.id},{id:task.id,limit:10,before:'prev'},{...base,action:'delete'}]);
});

test('conflict and already-running delivery stop before any automatic retry',async()=>{
  let count=0;
  const svc=createManagement({remote:{schedule:{edit:async()=>{count++;return ok({id:task.id,code:'schedule_conflict'});},run:async()=>{count++;return ok(task);}}}});
  await assert.rejects(svc.edit(task,{active:false}),error('schedule_conflict'));
  await assert.rejects(svc.run({...task,executionActive:true}),error('schedule_execution_pending'));
  await assert.rejects(svc.edit(task,{title:''}),error('invalidTask'));
  assert.equal(count,1);
});

test('only the selected page subscribes, all remote and connection listeners are released',()=>{
  const watched=new Map();
  const on=(name,callback)=>{watched.set(name,callback);return ()=>watched.delete(name);};
  const svc=createManagement({remote:{$on:on},on});
  let count=0;const off=svc.watch('schedules',()=>count++);
  assert.deepEqual([...watched.keys()],['schedule/changed','connection/reset']);watched.get('schedule/changed')();off();assert.equal(count,1);assert.equal(watched.size,0);
});
