// Contract fixture for the published slot component. No profile, network or model.
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';

function observable(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { value = next; listeners.forEach(fn => fn()); },
  };
}
const root = createRoot(document.getElementById('root'));
const slots = new Map(), catalog = new Map();
const active = observable({key:'code-1'});
const panel = observable({activePanelId:null});
const pending = observable(new Map());
const sessionStatus = observable(new Map());
const rows = observable({ids:[], byId:{}});
const spaces = observable({items:[{workspaceId:'a',title:'Alpha',path:'project-a',sessionIds:['code-1']},
  {workspaceId:'b',title:'Beta',path:'project-b',sessionIds:[]}],archivedSessionIds:[],pinnedSessionIds:[]});
const select = store => fn => fn(React.useSyncExternalStore(store.subscribe,store.getSnapshot));
const hooks = {usePanelInfo:select(panel),useWorkspaces:select(spaces),useSessions:select(rows),
  useSessionStatus:select(sessionStatus),useSessionAccess:()=>true,useRemoteAccess:()=>true};
const ok = value => ({ok:true,value});
const dictionaries = {};
const disposals = [], events = [];
const media = new Map(), urls = new Map(), tabs = [];
const limits = observable(undefined);
async function upload(id,file,name,signal,progress,mediaType) {
  events.push(['upload',id,name,mediaType || 'file',file.size]);
  if(window.fixture.hang===name) {
    progress?.({loaded:Math.round(file.size*.4),total:file.size});
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{events.push(['cancel',id]);reject(signal.reason);},{once:true}));
  }
  if(window.fixture.rejectFile===name) return {ok:false,error:{message:'file rejected'}};
  const receiptId=id+'-receipt-'+media.size;
  const attachment={attachmentId:receiptId,name,bytes:file.size};
  if(mediaType) {
    const bitmap=await createImageBitmap(file);
    Object.assign(attachment,{mediaType,width:bitmap.width,height:bitmap.height});bitmap.close();
  }
  const type=mediaType?'image':'file';
  media.set(receiptId,{id,file,part:{type,attachment}});
  progress?.({loaded:file.size,total:file.size});
  return ok({receiptId,[type]:attachment});
}
function bind(id, title, messages, preset) {
  const projections = {imageLimits:limits, permissions:observable({currentValue:'read-only'}),sessionStats:observable({steps:3,turns:1,decodeTokens:34,llmMs:1200,toolMs:100})};
  let echo;
  const transcript = observable({legacy:{nodes:messages,partial:null,runningCalls:[]}});
  const session = {...observable({openState:'open',pendingSubmissions:[],running:false,removed:false}),
    projections:{faceOf:name=>projections[name]},
    async rename(displayTitle) {
      const {byId,ids}=rows.getSnapshot();
      rows.set({ids,byId:{...byId,[id]:{...byId[id],displayTitle}}});
      events.push(['rename',id,displayTitle]);return ok({});
    },
    beginSubmission: input => {echo=input;return {requestId:'submit-'+id,abandon:()=>events.push(['abandon',id])};},
    async readAttachment(ref){
      const m=media.get(ref.attachmentId);
      if(!m || m.id!==id) throw Error('Wrong session');
      return ok({attachment:ref,data:new Uint8Array(await m.file.arrayBuffer())});
    },
    async prompt(parts, mode, signal, requestId) {
      events.push(['send',id,requestId,parts[0].text]);
      if (parts[0].text === 'reject this') return {ok:false,error:{message:'test refusal'}};
      const old = transcript.getSnapshot().legacy;
      const content=parts.map(part=>{
        if(part.type==='text')return part;
        const m=media.get(part.receiptId);
        if (!m || m.id!==id) throw Error('Foreign or missing receipt');
        return m.part;
      });
      const input=echo;
      const commit=()=>{
        transcript.set({legacy:{...old,nodes:[...old.nodes,{kind:'user',seq:old.nodes.length+1,content}]}});
        session.set({...session.getSnapshot(),pendingSubmissions:[]});input.onRetire?.({reason:'observed'});
      };
      if(window.fixture.delayEcho){
        session.set({...session.getSnapshot(),pendingSubmissions:[{requestId,text:input.text,attachments:input.attachments}]});
        input.onAccept?.();window.fixture.commit=commit;
        return new Promise(()=>{});
      }
      commit();
      return ok({accepted:true});
    },
  };
  const store = observable({groups:[{id:'demo',name:'Provider',models:[{id:'fast',name:'Fast',reasoning:{efforts:[{id:'high',name:'High'}],defaultEffort:'high'}},{id:'other',name:'Other'}]}],
    current:{provider:'demo',model:'fast'},status:'ready'});
  const directory = {store,load:async()=>store.getSnapshot(),select:async choice=>{events.push(['model',id,choice.model]);store.set({...store.getSnapshot(),current:choice});return ok();}};
  catalog.set(id,{sessionId:id,session,transcript,directory});
  const {ids,byId}=rows.getSnapshot();
  rows.set({ids:[...ids,id],byId:{...byId,[id]:{id,displayTitle:title,blank:false,cwd:'project-a',running:false,updatedAt:ids.length+1,projectionValues:{agentPreset:preset}}}});
}
bind('code-1','Existing Code task',[{kind:'assistant',seq:1,blocks:[{kind:'text',text:'Existing response\n```ts\nconst example = 1;\n```'}]}],'standard');
const services = {
  fileUpload:{upload,uploadImage:(id,file,type,name,signal,progress)=>upload(id,file,name,signal,progress,type)},
  sidebarRight:{tabsIn:()=>tabs,openTab:kind=>tabs.push({id:'t'+tabs.length,contentId:'c'+tabs.length,kind})},
  webTerminals:{
    launchShells:async()=>({shells:[{path:'pwsh.exe'}]}),
    view:(id,tab,content,old,path)=>({id:old??tab,write:data=>events.push(['launch',id,tab,data]),
      mount:()=>()=>{},acknowledge:()=>{},resize:()=>{},connect:()=>{},
      state:observable({phase:'connected',writable:true,info:{id:old??tab,origin:'user',control:'user',state:'running',cols:80,rows:24,shell:{path:path||'pwsh.exe'}}})}),
  },
  modelDirectories:{directoryFor:id=>catalog.get(id).directory},
  'remote.models':{catalog:async()=>ok({default:{provider:'first',model:'fresh'},groups:[{id:'first',name:'Catalog',models:[{id:'fresh',name:'First model'}]}]})},
  'uiSession.sessionStatus':{mark:async (id,completionUnread)=>{
    events.push(['mark',id,completionUnread]);
    sessionStatus.set(new Map(sessionStatus.getSnapshot()).set(id,{completionUnread}));
  }},
  'remote.permissionPresets':{
    catalog:async()=>ok({defaultPreset:'read-only',options:['read-only','workspace-write','danger-full-access','auto'].map(value=>({value,name:value}))}),
    async set({sessionId,preset}) {
      events.push(['permission',sessionId,preset]);
      if (window.fixture.refuse) return {ok:false,error:{message:'Policy refused'}};
      if (window.fixture.mismatch) return ok({currentValue:'read-only'});
      catalog.get(sessionId).session.projections.faceOf('permissions').set({currentValue:preset});
      return ok({currentValue:preset});
    },
  },
  'remote.agentPresets':{list:async()=>ok({presets:[{id:'chat',name:'Chat'},{id:'standard',name:'Standard'}]})},
  accountUi:{getSnapshot:()=>({view:{status:'credential-stored'},details:{profile:{status:'ready',value:{name:'Test profile'}}}})},
  'remote.pluginManager':{
    listPlugins:async()=>ok([{entryId:'demo',moduleName:'@deepseek-ai/dsh-demo',enabled:true,patchId:'demo',meta:{title:'Demo plugin'}}]),
    listBundles:async()=>ok([]),
    setPluginEnabled:async(id,enabled)=>{events.push(['plugin',id,enabled]);return ok({application:'applied',target:id,enabled});},
  },
  'remote.schedule':{
    catalog:async()=>ok([{id:'t1',title:'Daily report',prompt:'Summarize the day',kind:'daily',time:'09:00:00',timeZone:'UTC',
      scheduledAt:'2030-01-01T09:00:00.000Z',status:'active',target:{kind:'new_once'},updatedAt:'v1'}]),
    create:async input=>{events.push(['schedule-create',input.title]);return ok({...input,id:'t2',status:'active',scheduledAt:'2030-01-01T00:00:00.000Z'});},
    edit:async request=>{events.push(['schedule-edit',request.id,request.action]);return ok({id:request.id,deleted:true});},
    run:async({id})=>{events.push(['schedule-run',id]);return ok({id});},
    history:async({id})=>ok({id,records:[]}),
  },
  'remote.account':{signOut:()=>{throw Error('Unexpected sign out');}},
};
const context = {
  get:key=>services[key],effect:fn=>disposals.push(fn()),on:()=>()=>{},
  slots:{inject:(_,run)=>disposals.push(run()),register:({name},component)=>{slots.set(name,component);return ()=>slots.delete(name);}},
  locale:{...observable({active:'en',revision:1}),register:(_,lang,dict)=>{dictionaries[lang]=dict;return ()=>{};},bind:()=>key=>dictionaries.en[key]},
  sessions:{binding:id=>catalog.get(id),using:async(id,options,fn)=>fn({binding:catalog.get(id)}),create:async options=>{
    if(options.sessionId && catalog.has(options.sessionId)) {events.push(['reuse',options.sessionId]);return options.sessionId;}
    const id = 'new-'+catalog.size;
    events.push(['create',id,options.workspaceId,options.agentPreset]);
    bind(id,'New chat '+id,[],options.agentPreset);
    return id;
  }},
  uiSession:{adapter:{current:active},pendingInteractions:pending},
  uiConversation:{binding:b=>({target:()=>b.transcript}),
    async imageUrl(id,ref){
      const m=media.get(ref.attachmentId);
      if (!m || m.id!==id || window.fixture.imageFail) throw Error('Cannot load');
      if(!urls.has(ref.attachmentId))urls.set(ref.attachmentId,URL.createObjectURL(m.file));
      return urls.get(ref.attachmentId);
    }},
  uiWorkspace:{
    openSession:id=>{events.push(['open',id]);active.set({key:id});},
    async pinSession(id){events.push(['pin',id]);spaces.set({...spaces.getSnapshot(),pinnedSessionIds:[id]});},
    async unpinSession(id){events.push(['unpin',id]);spaces.set({...spaces.getSnapshot(),pinnedSessionIds:[]});},
    async archiveSession(id){
      if (window.fixture.refuse) throw Error('Still active');
      events.push(['archive',id]);
      spaces.set({...spaces.getSnapshot(),archivedSessionIds:[...spaces.getSnapshot().archivedSessionIds,id]});
      if (id===active.getSnapshot().key) active.set({});
    },
    async unarchiveSession(id){events.push(['restore',id]);spaces.set({...spaces.getSnapshot(),archivedSessionIds:spaces.getSnapshot().archivedSessionIds.filter(key=>id!==key)});},
    async forkSession(id){const child='child-'+id;bind(child,'Forked task',[],'standard');events.push(['fork',id]);return child;},
  },
  layout:{selectPanel:id=>panel.set({activePanelId:id})},
};
window.__ModuleLoader__ = {load(row){
  const client=row.factory(id=>({react:React,'react/jsx-runtime':jsx})[id]);
  client.apply(context);
  const Shell=slots.get('shell.overlay');
  const Launch=slots.get('sidebar.footer.action');
  root.render(<><div className="fixture-launcher"><Launch/></div><Shell {...hooks}/></>);
}};
function stream(phase) {
  const id=active.getSnapshot().key;
  const {session,transcript}=catalog.get(id);
  const running=phase!=='end';
  session.set({...session.getSnapshot(),running});
  sessionStatus.set(new Map(sessionStatus.getSnapshot()).set(id,{running}));
  const blocks = phase==='think' ? [{kind:'reasoning',text:'Never in DOM'}] : phase==='write' ? [{kind:'text',text:'**Hello**\n\n- One\n- Two with `code`\n\n[Example](https://example.org)\n\n<script>alert(1)</script>'}] : [];
  const runningCalls = phase==='tool'||phase==='prepare' ? [{callId:'1',name:'Read',phase:phase==='prepare'?'preparing':'start'}] : [];
  transcript.set({legacy:{...transcript.getSnapshot().legacy,partial:running?{blocks}:null,runningCalls}});
}
window.fixture = {context,services,catalog,observable,ok,rows,events,pending,panel,active,stream,bind,limits,unmount:()=>{root.unmount();urls.forEach(u=>URL.revokeObjectURL(u));disposals.reverse().forEach(fn=>fn());return slots.size;}};
