import type {Terminals,TerminalView} from './embedded';

// Only the user can choose a preset. Never build a command from project metadata,
// filenames, test output or a model response.
export const testPresets = [
  { id:'npm', name:'npm', command:'npm.cmd test' },
  { id:'node', name:'Node.js', command:'node --test' },
  { id:'pytest', name:'pytest', command:'python -m pytest' },
  { id:'unittest', name:'unittest', command:'python -m unittest discover' },
  { id:'cargo', name:'Cargo', command:'cargo test' },
  { id:'go', name:'Go', command:'go test ./...' },
  { id:'dotnet', name:'.NET', command:'dotnet test' },
] as const;

export type TestPreset = typeof testPresets[number]['id'];
export type TestRun = Readonly<{sessionId:string; cwd:string; preset:TestPreset}>;

export function testsReadOnly(permission?:string) {
  return permission==='plan' || permission==='read-only';
}

export function sameTestDirectory(a:string|undefined, b:string|undefined):boolean {
  if(!a || !b || /[\u0000-\u001f]/.test(a+b))return false;
  const normalize=(s:string)=>s.replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
  return /^[a-z]:[\\/]/i.test(a) && /^[a-z]:[\\/]/i.test(b) && normalize(a)===normalize(b);
}

/** Exit the private shell with the runner's status. The host supplies the
 * authoritative exit code, even when tests print misleading terminal output.
 */
export function testLine(id:TestPreset, shell:string):string {
  const command=testPresets.find(item=>item.id===id)?.command;
  if(!command)throw Error('Unknown test command');
  if(/(?:^|[\\/])cmd\.exe$/i.test(shell))return (id==='npm'?'call ':'')+command+' & exit';
  if(/(?:^|[\\/])(?:powershell|pwsh)\.exe$/i.test(shell))
    return '$LASTEXITCODE = 1; '+command+'; if ($?) { exit 0 }; exit $LASTEXITCODE';
  throw Error('Unsupported shell');
}

type Phase='idle'|'opening'|'running'|'passed'|'failed'|'canceled'|'unavailable'|'wrongDirectory'|'interrupted'|'timeout';
export type TestStatus={
  phase:Phase; run?:TestRun; started?:number; ended?:number; exitCode?:number; output:string; truncated:boolean;
};
export type TestRunnerService={
  getSnapshot():TestStatus;
  subscribe(fn:()=>void):()=>void;
  start(run:TestRun):boolean;
  stop():void;
};
const bySession=new WeakMap<object,TestRunnerService>();
const outputLimit=32768;

// Host frames contain terminal escape sequences. Keep a bounded, plain-text
// tail in memory and never interpret terminal links or HTML as UI.
function outputText(value:string) {
  return value.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b\[[0-?]*[ -/]*[@-~]/g,'')
    .replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
}

/** A test owns one disposable terminal. Neither switching inspector tabs nor
 * closing a React component should attach a second view, replay or cancel it.
 */
export function createTestRunner(owner:object,sessionId:string,terminals:Terminals,current:()=>boolean,permission?:()=>string|undefined):TestRunnerService {
  const known=bySession.get(owner);
  if(known)return known;
  const listeners=new Set<()=>void>();
  let status:TestStatus={phase:'idle',output:'',truncated:false};
  let cancel:(()=>void)|undefined;
  function publish(next:TestStatus) {
    status=next;
    for(const notify of listeners)notify();
  }
  function start(input:TestRun) {
    const run={...input};
    if(cancel || !sessionId || run.sessionId!==sessionId || !current() || testsReadOnly(permission?.()) ||
      !sameTestDirectory(run.cwd,run.cwd) || !testPresets.some(p=>p.id===run.preset))return false;
    const key='claude-test-'+crypto.randomUUID();
    const lifetime=new AbortController();
    const {signal}=lifetime;
    let terminal:TerminalView|undefined,unmount:(()=>void)|undefined,unsubscribe:(()=>void)|undefined;
    let sent=false,revision=-1,output='',truncated=false,foreign=false;
    let repaint:ReturnType<typeof setTimeout>|undefined;
    let deadline=setTimeout(()=>finish('timeout'),16000);
    function finish(phase:Phase,exitCode?:number) {
      if(signal.aborted)return;
      lifetime.abort();
      clearTimeout(repaint);clearTimeout(deadline);
      unsubscribe?.();unmount?.();
      // The key is allocated here, never borrowed from another terminal.
      if(terminal && !foreign) {
        try { terminals.close(sessionId,key,key,terminal.id); }
        catch { phase='interrupted'; }
      }
      cancel=undefined;
      publish({...status,phase,output,truncated,exitCode,ended:Date.now()});
    }
    function capture(model:TerminalView) {
      const render=model.state.getSnapshot().render;
      if(!render || render.revision<=revision)return;
      revision=render.revision;
      const frame=render.frame;
      if(sent) {
        const raw=frame.type==='output'?frame.data:frame.screen;
        if(raw.length>outputLimit)truncated=true;
        const text=outputText(raw.slice(-outputLimit));
        output=(frame.type==='snapshot'?'':output)+text;
        if(output.length>outputLimit){output=output.slice(-outputLimit);truncated=true;}
        if(!repaint)repaint=setTimeout(()=>{
          repaint=undefined;
          if(!signal.aborted)publish({...status,output,truncated});
        },100);
      }
      model.acknowledge(revision);
    }
    async function open() {
      const {shells,selectedShell}=await terminals.launchShells(sessionId,signal);
      if(signal.aborted)return;
      const supported=shells.filter(s=>/(?:^|[\\/])(?:cmd|powershell|pwsh)\.exe$/i.test(s.path));
      const shell=supported.find(s=>s.path===selectedShell)??supported[0];
      if(!shell || !current() || testsReadOnly(permission?.()))return finish('unavailable');
      const line=testLine(run.preset,shell.path);
      const model=terminal=terminals.view(sessionId,key,key,undefined,shell.path);
      function inspect() {
        if(signal.aborted)return;
        try {
          const {info,phase,writable}=model.state.getSnapshot();
          if(info && (info.id!==model.id || info.control!=='user' || info.origin!=='user' || info.shell?.path!==shell!.path)) {
            foreign=true;
            return finish('interrupted');
          }
          capture(model);
          if(info?.state==='exited') {
            const code=info.exitCode;
            if(!sent || typeof code!=='number' || !Number.isInteger(code))return finish('interrupted');
            return finish(code===0?'passed':'failed',code);
          }
          if(info?.state==='failed' || ['failed','disconnected','closed','closing'].includes(phase))
            return finish(sent?'interrupted':'unavailable');
          if(sent || phase!=='connected' || !writable)return;
          if(info?.state!=='running' || !current() || testsReadOnly(permission?.()))return finish('unavailable');
          if(!sameTestDirectory(info.cwd,run.cwd))return finish('wrongDirectory');
          sent=true;
          clearTimeout(deadline);
          deadline=setTimeout(()=>finish('timeout'),30*60*1000);
          model.write(line+'\r',true);
          if(!signal.aborted)publish({...status,phase:'running'});
        } catch { finish('interrupted'); }
      }
      unmount=model.mount();
      unsubscribe=model.state.subscribe(inspect);
      inspect();
    }
    cancel=()=>finish('canceled');
    publish({phase:'opening',run,started:Date.now(),output:'',truncated:false});
    void open().catch(()=>finish('unavailable'));
    return true;
  }
  const service:TestRunnerService={
    getSnapshot:()=>status,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    start,stop(){if(current())cancel?.();},
  };
  bySession.set(owner,service);
  return service;
}
