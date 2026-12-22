// The DSH registry owns invocation policy. Only the authenticated Host route can
// install or change a managed skill. Browser state is limited to shortcut pins.
export type Skill={name:string;description:string;source:string;provider:string;path?:string;whenToUse?:string;enabled:boolean;canToggle:boolean;userInvocable:boolean;modelInvocable:boolean};
export type Catalog={skills:Skill[];complete:boolean;readOnly:boolean};
export type Candidate={name:string;description:string;path:string;content?:string;conflict?:string|boolean;files?:number;bytes?:number};
export type Preview={url:string;commit:string;skills:Candidate[]};
export type SkillsService={
  sessionId:string;
  list(signal:AbortSignal):Promise<Catalog>;
  detail(skill:Skill,signal:AbortSignal):Promise<string>;
  toggle(skill:Skill,enabled:boolean,signal:AbortSignal):Promise<void>;
  preview(url:string,signal:AbortSignal):Promise<Preview>;
  install(preview:Preview,item:Candidate,signal:AbortSignal):Promise<void>;
};
type Data=Record<string,unknown>;
type Host={get?(key:string):unknown;sessions?:{binding?(id:string):unknown;using?(id:string,opts:{source:string;signal:AbortSignal},run:(reference:{binding:{session:{getSnapshot():{openState:string}}}})=>Promise<Catalog>):Promise<Catalog>}};
const obj=(value:unknown):Data=>value && typeof value==='object'?value as Data:{};
const text=(value:unknown)=>typeof value==='string'?value:'';
const number=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:undefined;
const skillName=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const canUse=(s:Skill)=>s.enabled&&s.userInvocable&&skillName.test(s.name);
export const skillKey=(s:Skill)=>JSON.stringify([s.name,s.source,s.provider]);
export function repoURL(input:string):string {
  const raw=input.trim().replace(/\/+$/,'');
  if(!/^https:\/\/github\.com\//i.test(raw)||raw.length>1500||/[\s\\?#\x00-\x1f]/.test(raw))return '';
  const parts=raw.slice('https://github.com/'.length).split('/');
  if(!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(parts[0])||!parts[1]||!/^[a-z0-9_.-]{1,105}$/i.test(parts[1]))return '';
  if(parts.length>2 && (parts.length<4 || !['tree','blob'].includes(parts[2])))return '';
  if(parts[2]==='blob' && parts[parts.length-1]!=='SKILL.md')return '';
  parts[1]=parts[1].replace(/\.git$/i,'');
  for(const p of parts){
    let decoded:string;try{decoded=decodeURIComponent(p);}catch{return '';}
    if(!decoded || decoded==='.' || decoded==='..'|| /[\x00-\x1f\\/:%?#]/.test(decoded))return '';
  }
  return `https://github.com/${parts.join('/')}`;
}
function unwrap(raw:unknown):unknown {
  const row=obj(raw);
  if(row.ok===false || row.error)throw Error(text(obj(row.error).message)||text(row.error)||text(row.message)||'DSH request failed');
  return 'value' in row ? row.value : raw;
}
export function catalogOf(raw:unknown,readOnly=false):Catalog {
  const body=obj(raw),entries=Array.isArray(raw)?raw:body.skills;
  if(!Array.isArray(entries))throw Error('Invalid skill list');
  const skills:Skill[]=[];
  for(const value of entries){
    const entry=obj(value),name=text(entry.name),invocation=obj(entry.invocation);
    if(!skillName.test(name))continue;
    skills.push({name,source:text(entry.source)||'unknown',provider:text(entry.provider),path:text(entry.path),description:text(entry.description),whenToUse:text(entry.whenToUse),
      enabled:entry.enabled!==false,canToggle:!readOnly&&entry.canToggle===true,
      userInvocable:(invocation.userInvocable??entry.userInvocable)!==false,
      modelInvocable:(invocation.modelInvocable??entry.modelInvocable)!==false});
  }
  return {skills,complete:body.complete!==false,readOnly};
}
export function previewOf(raw:unknown,url:string):Preview {
  const body=obj(raw),commit=text(body.commit),rows=body.skills;
  if(!/^[0-9a-f]{40}$/i.test(commit)||!Array.isArray(rows))throw Error('Invalid commit or preview');
  const skills:Candidate[]=rows.map(value=>{
    const row=obj(value),path=text(row.path),name=text(row.name);
    if((!row.conflict && !skillName.test(name))||typeof row.path!=='string'||/[\x00-\x1f\\:]/.test(path)||path.startsWith('/')||path.split('/').includes('..')||!/(^|\/)SKILL\.md$/.test(path))throw Error('Invalid skill preview');
    return {name,path,description:text(row.description),content:text(row.content),files:Array.isArray(row.files)?row.files.length:number(row.files),bytes:number(row.bytes),conflict:text(row.conflict)||!!row.conflict};
  });
  return {url,commit,skills};
}
export function filterSkills(rows:Skill[],query:string,source:string,pins:ReadonlySet<string>) {
  const terms=query.toLowerCase().trim().split(/\s+/);
  return rows.filter(s=>{
    if(source===':pinned'?!pins.has(skillKey(s)):source && source!==s.source)return false;
    const words=[s.name,s.description,s.path,s.provider,s.whenToUse,s.source].join(' ').toLowerCase();
    return terms.every(word=>words.includes(word.replace(/^\//,'')));
  }).sort((a,b)=>Number(pins.has(skillKey(b)))-Number(pins.has(skillKey(a)))||a.name.localeCompare(b.name));
}
export function createSkills(context:object,sessionId='',transport:typeof fetch=globalThis.fetch):SkillsService {
  const host=context as Host;
  async function request(action:string,signal:AbortSignal,extra:Data={}) {
    signal.throwIfAborted();
    const params={action,...(sessionId?{sessionId}:{}),...extra};
    const listing=action==='list';
    const suffix=listing && sessionId?'?'+new URLSearchParams({sessionId}):'';
    // DSH registers its API prefix at the origin root, whatever path serves the document.
    const response=await transport(`/api/claude.skills${suffix}`,{method:listing?'GET':'POST',mode:'same-origin',redirect:'error',cache:'no-store',credentials:'same-origin',
      signal:AbortSignal.any([signal,AbortSignal.timeout(action==='install'||action==='preview'?125000:20000)]),
      ...(!listing?{headers:{'Content-Type':'application/json'},body:JSON.stringify(params)}:{})});
    const payload=await response.json().catch(()=>undefined);
    signal.throwIfAborted();
    const value=unwrap(payload);
    if(!response.ok || payload===undefined)throw Error(`DSH ${response.status}`);
    return value;
  }
  return {sessionId,
    async list(signal){
      try{return catalogOf(await request('list',signal));}
      catch(error){
        signal.throwIfAborted();
        const session=host.sessions,remote=host.get?.('remote.skills') as {list?(target:{sessionId:string},signal:AbortSignal):Promise<unknown>}|undefined;
        if(!sessionId||!session?.binding?.(sessionId)||!session.using||!remote?.list)throw error;
        return session.using(sessionId,{source:'skillCatalog',signal},async({binding})=>{
          signal.throwIfAborted();if(binding.session.getSnapshot().openState!=='open')throw error;
          const result=await remote.list!({sessionId},signal);signal.throwIfAborted();return catalogOf(unwrap(result),true);
        });
      }
    },
    async detail(skill,signal){
      const result=await request('detail',signal,{name:skill.name});
      const content=typeof result==='string'?result:obj(result).content;
      if(typeof content!=='string')throw Error('Missing instructions');return content;
    },
    async toggle(skill,enabled,signal){
      if(!skill.canToggle || !skillName.test(skill.name))throw Error('Read only');
      const value=obj(await request('toggle',signal,{name:skill.name,enabled}));
      if(value.name!==skill.name || value.enabled!==enabled)throw Error('DSH did not confirm the requested skill state');
    },
    async preview(input,signal){
      const url=repoURL(input);if(!url)throw Error('Invalid GitHub URL');
      return previewOf(await request('preview',signal,{url}),url);
    },
    async install(preview,item,signal){
      const {url,commit}=preview;
      if(item.conflict || !preview.skills.includes(item)||!repoURL(url)||!skillName.test(item.name)||!/^[a-f0-9]{40}$/i.test(commit))throw Error('Invalid selection or conflict');
      const value=obj(await request('install',signal,{url,commit,path:item.path,name:item.name}));
      if(value.name!==item.name || !text(value.path))throw Error('DSH did not confirm installation');
    },
  };
}
