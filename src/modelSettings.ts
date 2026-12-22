import type {Catalog, Selection} from './session';

// The settings view is loaded only while the user is configuring models.
// DSH owns all profiles and credentials. No provider secret is a skin preference.
type Result<T> = {ok:true; value:T} | {ok:false;error:{code?:string;message?:string}};
type ModelCatalog = {groups:Catalog['groups']; default:Selection|null; failures?:{id:string;name?:string}[]};
type StoredModel = {id:string;name?:string;contextWindow?:number;maxTokens?:number;input?:string[];reasoningEfforts?:Record<string,string>};
type Profile = {api?:string;apiKeyEnv?:string;displayName?:string;baseURL?:string;models?:StoredModel[];modelOverrides?:unknown};
type View = {ns:string;revision:number;schema?:unknown;value?:{providers?:Record<string,Profile>};user?:{providers?:Record<string,Profile>}};
type Settings = {
  describe():Promise<Result<{writable:boolean;namespaces:View[]}>>;
  mutate(ns:string,ops:{op:'set';path:string[];value:unknown}[],revision:number):Promise<Result<View>>;
};
type Credentials = {
  describe(refs:string[]):Promise<Result<Record<string,{configured:boolean;writable:boolean}>>>;
  set(reference:string,secret:string):Promise<Result<void>>;
};
type Llm = {
  listConfigurableProviders?():Promise<Result<{provider:string}[]>>;
  listProviders?():Promise<Result<{id:string}[]>>;
  discoverModels?(ns:string,request:{api:string;baseURL:string;apiKey?:string}):Promise<Result<(StoredModel & {inputModalities?:string[]})[]>>;
};
type Schema = {rehydrate(value:unknown):unknown;nodeAtPath(root:unknown,path:string[]):{list?:{value?:unknown}[]}|undefined};
type Models = {catalog():Promise<Result<ModelCatalog>>};
type Namespaces = {settings:Settings;credentials:Credentials;models:Models;llm:Llm};
type Remotes = Partial<Namespaces> & {$on?(name:string,callback:()=>void):()=>void};
type Host = {get?(name:string):unknown;remote?:Remotes};
const NS='llm-pi-ai';
const knownProtocols=['openai-completions','openai-responses','anthropic-messages','google-generative-ai'];
const routePattern=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export type ProfileTarget = {id:string;name:string;models:StoredModel[];api?:string;keyRef?:string;missingKey?:PendingKey};
export type ModelPage = {
  groups:Catalog['groups'];default:Selection|null;failed:string[];
  writable:boolean;revision:number;routes:Set<string>;targets:ProfileTarget[];protocols:string[];
  canDiscover:boolean;canStoreKey:boolean;configUnavailable:boolean;
};
export type ModelFields = {id:string;name:string;context:string;output:string;vision:boolean;reasoning:boolean};
export type ProviderDraft = {
  existing:string;route:string;displayName:string;api:string;baseURL:string;models:ModelFields[];
};
export type PendingKey = {route:string;ref:string;revision:number;origin?:string};
export type SaveResult = {route:string;model:string;pending?:PendingKey};
type Issue = 'catalog'|'readOnly'|'route'|'taken'|'endpoint'|'protocol'|'key'|'noKey'|'keyUnavailable'|'keyExists'|'keyWrite'|
  'modelId'|'duplicate'|'capacity'|'stale'|'refused'|'unknown'|'discovery'|'busy'|'selection';
export class ModelIssue extends Error {
  code:Issue;
  constructor(code:Issue){super(code);this.code=code;}
}
const fail=(code:Issue):never=>{throw new ModelIssue(code);};
function value<T>(r:Result<T>,code:Issue):T {
  if(r?.ok)return r.value;
  return fail(r?.error?.code==='settings/conflict'?'stale':code);
}
function lookup<T>(ctx:Host,name:string):T|undefined {
  try{return ctx.get?.(name) as T|undefined;}catch{return;}
}
function remote<K extends keyof Namespaces>(ctx:Host,ns:K):Namespaces[K]|undefined {
  const found=lookup<Namespaces[K]>(ctx,'remote.'+ns);
  if(found)return found;
  try{return (lookup<Remotes>(ctx,'remote') ?? ctx.remote)?.[ns] as Namespaces[K]|undefined;}catch{return;}
}
// A lost IPC reply must not lock the editor. Deadlines never repeat a write.
async function bounded<T>(task:Promise<T>,ms:number) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([task,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new ModelIssue('unknown')),ms);
    })]);
  }finally{clearTimeout(timer);}
}
async function safeRead<T>(read:()=>Promise<Result<T>>|undefined,ms=12000):Promise<T|undefined>{
  try{const task=read();if(!task)return;const result=await bounded(task,ms);return result?.ok?result.value:undefined;}catch{return;}
}
export function modelCapacity(text:string) {
  const normalized=text.trim();
  if(!normalized)return;
  const match=/^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(normalized);
  if(!match)return fail('capacity');
  const count=Number(match[1])*(match[2]?.toLowerCase()==='k'?1000:match[2]?1000000:1);
  if(!Number.isSafeInteger(Math.round(count)) || Math.abs(count-Math.round(count))>1e-6 || count<1)return fail('capacity');
  return Math.round(count);
}
function newModels(models:ModelFields[],prior:StoredModel[]) {
  const ids=new Set(prior.map(m=>m.id.trim()));
  if(!models.length)return fail('modelId');
  return models.map(row=>{
    const id=row.id.trim(),name=row.name.trim();
    if(!id || /[\x00-\x1f\x7f]/.test(id))return fail('modelId');
    if(ids.has(id))return fail('duplicate');
    ids.add(id);
    const contextWindow=modelCapacity(row.context),maxTokens=modelCapacity(row.output);
    if(contextWindow && maxTokens && maxTokens>contextWindow)return fail('capacity');
    return {id,...(name?{name}:{}),...(contextWindow?{contextWindow}:{}),...(maxTokens?{maxTokens}:{}),
      ...(row.vision?{input:['text','image']}:{}),...(row.reasoning?{reasoningEfforts:{low:'low',medium:'medium',high:'high'}}:{})};
  });
}
function checkedKey(raw:string,api?:string){
  const key=raw.trim();
  if(raw && (!/^[\x21-\x7e]+$/.test(key) || /^[A-Z][A-Z0-9_]*=[^=]/.test(key)
    || (key.length>1 && /^["'\x60]/.test(key) && key[0]===key[key.length-1])))return fail('key');
  if(!key && api==='google-generative-ai')return fail('noKey');
  return key;
}
export function modelEndpoint(input:string) {
  const plain=input.trim();
  let url:URL;
  try{url=new URL(plain);}catch{return fail('endpoint');}
  if(!/^https?:\/\/[^/]/i.test(plain) || url.username || url.password || !url.hostname ||
     /[?#\\\s\x00-\x1f\x7f]/.test(plain))return fail('endpoint');
  return plain.replace(/\/+$/,'');
}
function protocols(ctx:Host,view?:View) {
  const schema=lookup<Schema>(ctx,'settingsSchema');
  if(schema && view?.schema){
    try{
      const node=schema.nodeAtPath(schema.rehydrate(view.schema),['providers','\u0000probe','api']);
      const keys=node?.list?.map(v=>v.value).filter((v):v is string=>typeof v==='string' && !!v);
      if(keys?.length)return [...new Set(keys)];
    }catch{ /* Older hosts expose the adapter without the form service. */ }
  }
  return knownProtocols;
}
function keyRef(route:string){return route.toUpperCase().replace(/-/g,'_')+'_API_KEY';}
async function checkKeyStorage(api:Credentials|undefined,ref:string) {
  if(!api?.describe || !api.set)return fail('keyUnavailable');
  const info=(await safeRead(()=>api.describe([ref])))?.[ref];
  if(!info?.writable || typeof info.configured!=='boolean')return fail('keyUnavailable');
  if(info.configured)return fail('keyExists');
  return api;
}
export function createModelSettings(ctx:Host) {
  let writing=false;
  const pendingWrites=new Set<string>();
  async function storeKey(keys:Credentials,ref:string,secret:string) {
    if(pendingWrites.has(ref))return fail('busy');
    pendingWrites.add(ref);
    const task=Promise.resolve().then(()=>keys.set(ref,secret)).finally(()=>pendingWrites.delete(ref));
    try{if((await bounded(task,20000)).ok)return;}catch{ /* Never surface raw credential errors. */ }
    return fail('keyWrite');
  }
  async function exclusive<T>(action:()=>Promise<T>) {
    if(writing)return fail('busy');
    writing=true;
    try{return await action();}finally{writing=false;}
  }
  return {
    async load():Promise<ModelPage>{
      const settings=remote(ctx,'settings'),llm=remote(ctx,'llm'),keys=remote(ctx,'credentials');
      const [catalog,description,configurable,registered]=await Promise.all([
        safeRead(()=>remote(ctx,'models')?.catalog()),safeRead(()=>settings?.describe()),
        safeRead(()=>llm?.listConfigurableProviders?.()),safeRead(()=>llm?.listProviders?.()),
      ]);
      if(!catalog || !Array.isArray(catalog.groups))return fail('catalog');
      const view=description?.namespaces?.find(row=>row.ns===NS);
      const profiles=view?.value?.providers ?? {};
      const routes=new Set([...catalog.groups.map(g=>g.id),...(catalog.failures??[]).map(f=>f.id),
        ...Object.keys(profiles),...Object.keys(view?.user?.providers??{}),...(configurable??[]).map(r=>r.provider),...(registered??[]).map(r=>r.id)]);
      // Never turn an inherited catalog into a hand-maintained list by appending.
      const targets:ProfileTarget[]=[];
      for(const [id,profile] of Object.entries(profiles)){
        // Schemastery materializes absent arrays/dicts as [] and {}. An empty
        // models list inherits the provider's catalog. A non-empty list can be extended.
        if(!profile || !Array.isArray(profile.models) || !profile.models.length ||
          !profile.models.every(m=>typeof m?.id==='string') || Object.keys(profile.modelOverrides??{}).length)continue;
        const original=view?.user?.providers?.[id]?.models;
        const models=Array.isArray(original) && original.length===profile.models.length &&
          original.every((m,i)=>m?.id===profile.models?.[i]?.id) ? original : profile.models;
        targets.push({id,name:profile.displayName||id,api:profile.api,models,keyRef:profile.apiKeyEnv});
      }
      const writable=!!(settings?.mutate && description?.writable && view && Number.isSafeInteger(view.revision));
      if(writable && typeof keys?.describe==='function' && typeof keys.set==='function' && view){
        const available=new Set(catalog.groups.filter(g=>g.models.length).map(g=>g.id));
        const missing=targets.filter(p=>!available.has(p.id) && routePattern.test(p.id) && p.keyRef===keyRef(p.id));
        for(let i=0;i<missing.length;i+=64){
          const batch=missing.slice(i,i+64);
          const info=await safeRead(()=>keys.describe(batch.map(p=>keyRef(p.id))));
          for(const profile of batch) {
            const ref=keyRef(profile.id), record=info?.[ref];
            if(!record?.writable || record.configured!==false)continue;
            const url=profiles[profile.id]?.baseURL;
            if(!url)continue;
            try{
              const origin=new URL(modelEndpoint(url)).origin;
              profile.missingKey={route:profile.id,ref,revision:view.revision,origin};
            }catch{ /* Use the native editor for nonstandard endpoints. */ }
          }
        }
      }
      return {groups:catalog.groups,default:catalog.default,failed:(catalog.failures??[]).map(f=>f.name||f.id),
        targets,routes,protocols:protocols(ctx,view),configUnavailable:!view,
        writable,
        revision:view?.revision??-1,canDiscover:!!llm?.discoverModels,canStoreKey:!!(keys?.describe && keys.set)};
    },
    watch(refresh:()=>void) {
      const cleanups:(()=>void)[]=[];
      try{
        const bus=lookup<Remotes>(ctx,'remote')??ctx.remote;
        if(bus?.$on)for(const event of ['settings/document-updated','llm/adapters-updated','llm/models-updated','credentials/record-updated','credentials/reference-updated']){
          const off=bus.$on(event,refresh);
          if(typeof off==='function')cleanups.push(off);
        }
      }catch{ /* A manual refresh remains available on older hosts. */ }
      return ()=>{for(const off of cleanups)off();};
    },
    async discover(page:ModelPage,draft:ProviderDraft,rawKey:string):Promise<ModelFields[]> {
      if(!page.protocols.includes(draft.api))return fail('protocol');
      const baseURL=modelEndpoint(draft.baseURL),apiKey=checkedKey(rawKey,draft.api);
      const found=await safeRead(()=>remote(ctx,'llm')?.discoverModels?.(NS,{baseURL,api:draft.api,...(apiKey?{apiKey}:{})}),30000);
      if(!Array.isArray(found))return fail('discovery');
      const ids=new Set<string>();
      return found.flatMap(m=>{
        const id=typeof m?.id==='string'?m.id.trim():'';
        if(!id || ids.has(id) || /[\x00-\x1f\x7f]/.test(id))return [];
        ids.add(id);
        return [{id,name:typeof m.name==='string'?m.name:'',context:String(m.contextWindow??''),output:String(m.maxTokens??''),
          vision:Array.isArray(m.inputModalities) && m.inputModalities.includes('image'),reasoning:false}];
      });
    },
    async save(page:ModelPage,draft:ProviderDraft,rawKey:string):Promise<SaveResult> {
      return exclusive(async()=>{
        const settings=remote(ctx,'settings');
        if(!page.writable || !settings?.mutate)return fail('readOnly');
        const target=draft.existing ? page.targets.find(r=>r.id===draft.existing) : undefined;
        if(draft.existing && !target)return fail('stale');
        const route=target?.id??draft.route.trim();
        if(!target && (!routePattern.test(route) || route==='constructor' || route==='prototype'))return fail('route');
        if(!target && page.routes.has(route))return fail('taken');
        const prior=target?.models??[],models=newModels(draft.models,prior);
        let op:{op:'set';path:string[];value:unknown};
        let credential:Credentials|undefined,secret='',ref='';
        if(target){
          op={op:'set',path:['providers',route,'models'],value:[...prior,...models]};
        }else{
          if(!page.protocols.includes(draft.api))return fail('protocol');
          const baseURL=modelEndpoint(draft.baseURL);
          const displayName=draft.displayName.trim();
          secret=checkedKey(rawKey,draft.api);
          if(secret){
            ref=keyRef(route);
            credential=await checkKeyStorage(remote(ctx,'credentials'),ref);
          }
          op={op:'set',path:['providers',route],value:{baseURL,api:draft.api,models,...(displayName?{displayName}:{}),...(ref?{apiKeyEnv:ref}:{})}};
        }
        // DSH commits profile and credential separately. Never retry the profile after a committed first step.
        const reply=await bounded(Promise.resolve().then(()=>settings.mutate(NS,[op],page.revision)),20000).catch(()=>fail('unknown'));
        const saved=value(reply,'refused');
        const result={route,model:models[0].id};
        if(credential){
          try{
            // The profile commit may have raced a separate credential update.
            await checkKeyStorage(credential,ref);
            await storeKey(credential,ref,secret);
            return result;
          }catch{ /* Keep the key out of exception text. */ }
          return {...result,pending:{route,ref,revision:saved.revision}};
        }
        return result;
      });
    },
    async retryKey(pending:PendingKey,rawKey:string){
      return exclusive(async()=>{
        if(!routePattern.test(pending.route) || keyRef(pending.route)!==pending.ref)return fail('stale');
        const key=checkedKey(rawKey);
        if(!key)return fail('noKey');
        const latest=await safeRead(()=>remote(ctx,'settings')?.describe());
        const view=latest?.namespaces.find(v=>v.ns===NS);
        if(!latest?.writable || !view || view.revision!==pending.revision || view.value?.providers?.[pending.route]?.apiKeyEnv!==pending.ref)return fail('stale');
        if(pending.origin){
          const endpoint=view.value.providers[pending.route].baseURL;
          if(!endpoint || new URL(modelEndpoint(endpoint)).origin!==pending.origin)return fail('stale');
        }
        const keys=await checkKeyStorage(remote(ctx,'credentials'),pending.ref);
        await storeKey(keys,pending.ref,key);
      });
    },
  };
}
export type ModelSettingsService=ReturnType<typeof createModelSettings>;
