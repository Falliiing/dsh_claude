import {useState,useSyncExternalStore} from 'react';
import {CaretRightIcon,FlaskIcon,PlayIcon,StopIcon} from '@phosphor-icons/react';
import type {Runtime} from '../session';
import {sameTestDirectory,testPresets,testsReadOnly,type TestPreset,type TestRunnerService,type TestStatus} from '../testRunner';
import {Picker} from './Controls';
import {useClock} from '../clock';

const messages={
  idle:['',''],
  opening:['准备终端…','Opening terminal…'],
  running:['测试中','Running'],
  passed:['通过','Passed'],
  failed:['失败','Failed'],
  canceled:['已停止','Stopped'],
  unavailable:['无法打开当前会话的 Windows 终端。','Cannot open a Windows terminal in this session.'],
  wrongDirectory:['终端目录已变化，未执行测试。','Terminal directory changed. No tests started.'],
  interrupted:['终端连接中断，无法确认结果。','Terminal interrupted. Result unavailable.'],
  timeout:['终端启动或测试运行超时。','Terminal or test run timed out.'],
} satisfies Record<TestStatus['phase'],string[]>;

function Output({state,zh,busy}:{state:TestStatus;zh:boolean;busy:boolean}) {
  const now=useClock(busy);
  if(!state.run)return null;
  const {phase,started,ended,exitCode,truncated,output,run}=state;
  const elapsed=Math.max(0,((ended??now)-(started??now))/1000);
  return <div className="runner-result" data-phase={phase}>
    <p role="status">{messages[phase][zh?0:1]}{exitCode!==undefined && <> · {zh?'退出码':'Exit'} {exitCode}</>} · {elapsed.toFixed(1)} s</p>
    <code>{testPresets.find(p=>p.id===run.preset)?.command}</code>
    {truncated && <p>{zh?'仅显示最新的部分输出。':'Only the latest output is shown.'}</p>}
    {output && <pre tabIndex={0} aria-label={zh?'测试输出':'Test output'}>{output}</pre>}
  </div>;
}

function Panel({runtime,service,zh,cwd,sessionId}:{runtime:Runtime;service:TestRunnerService;zh:boolean;cwd:string;sessionId:string}) {
  const state=useSyncExternalStore(service.subscribe,service.getSnapshot);
  const [open,setOpen]=useState(false);
  const [preset,setPreset]=useState<TestPreset>(state.run?.preset??'npm');
  const [blocked,setBlocked]=useState(false);
  const permission=runtime.permission??runtime.defaultPermission;
  const readOnly=testsReadOnly(permission);
  const busy=state.phase==='opening'||state.phase==='running';
  const same=!state.run || sameTestDirectory(cwd,state.run.cwd);
  const command=testPresets.find(p=>p.id===preset)?.command;
  return <div className="test-runner">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <FlaskIcon size={16}/><span className="spacer">{zh?'项目测试':'Project tests'}</span>
      {same && (busy || state.exitCode!==undefined) && <small data-phase={state.phase}>{messages[state.phase][zh?0:1]}</small>}
      <CaretRightIcon size={13} className="disclosure"/>
    </button>
    {open && <div className="runner-body">
      <div className="runner-controls">
        <Picker aria-label={zh?'测试运行器':'Test runner'} value={preset} disabled={busy}
          onChange={e=>{setPreset(e.currentTarget.value as TestPreset);setBlocked(false);}}>
          {testPresets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </Picker>
        {busy?<button type="button" className="soft-button" onClick={service.stop}><StopIcon size={14}/>{zh?'停止':'Stop'}</button>:
          <button type="button" className="primary" disabled={readOnly} onClick={()=>setBlocked(!service.start({sessionId,cwd,preset}))}>
            <PlayIcon size={14} weight="fill"/>{zh?'运行测试':'Run tests'}
          </button>}
      </div>
      <code>{busy && state.run?state.run.cwd:cwd}</code>
      {!busy && <><code>{command}</code>
        <p>{readOnly?(zh?'只读或计划模式下无法运行测试。':'Tests are disabled in read-only or plan mode.'):
          zh?'仅在信任的项目中运行。测试使用独立用户终端，可能修改文件，最长运行 30 分钟。':
          'Run trusted projects only. Tests run in a dedicated user terminal, may change files and time out after 30 minutes.'}</p></>}
      {blocked && !busy && <p role="alert">{zh?'当前会话不可用，请重新打开后再试。':'Reopen this session and try again.'}</p>}
      {(same || busy) && <Output state={state} zh={zh} busy={busy}/>}
    </div>}
  </div>;
}

export function TestRunner({runtime,zh}:{runtime:Runtime;zh:boolean}) {
  const sessionId=runtime.current?.id;
  const cwd=runtime.current?.cwd || runtime.workspaces.find(w=>sessionId && w.sessionIds.includes(sessionId))?.path;
  const service=runtime.embedded?.tests;
  if(!service || !sessionId || sessionId!==runtime.embedded?.sessionId || !cwd || !sameTestDirectory(cwd,cwd))return null;
  return <Panel key={sessionId} {...{runtime,service,zh,cwd,sessionId}}/>;
}
