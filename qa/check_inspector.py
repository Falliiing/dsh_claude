"""Isolated contract tests for the published conversation inspector. Never contacts a DSH server."""
from pathlib import Path
import os
import subprocess
from playwright.sync_api import expect, sync_playwright
from check_slot import BUILD, ROOT, BUNDLE


# Seed after mounting the in-memory services, before injecting the actual client bundle.
SEED = r'''() => {
  const {context,services,catalog,observable,ok,rows}=fixture;
  const id='code-1', binding=catalog.get(id), cwd='C:\\demo', rel='src/status.ts', path=cwd+'\\src\\status.ts';
  const route={provider:'codex',model:'build'};
  const state=rows.getSnapshot();
  rows.set({...state,byId:{...state.byId,[id]:{...state.byId[id],cwd}}});
  const counters={
    tokenUsage:observable({uncachedInputTokens:20000,cacheReadTokens:80000,cacheWriteTokens:0,outputTokens:8500}),
    contextPressure:observable({pressureTokens:48000,projectedTokens:50000,contextWindow:128000}),
    modelSelection:observable({lastUsed:route,next:route})
  };
  const prior=binding.session.projections.faceOf;
  binding.session.projections.faceOf=name=>counters[name]||prior(name);
  binding.directory.store.set({status:'ready',current:route,groups:[{id:'codex',name:'Codex',models:[{id:'build',name:'Codex Build'}]}]});
  const event=(type,seq,data={})=>({type:'event',event:{type,seq,time:1000+seq*300,data:{turn:1,step:1,...data}}});
  binding.eventSource=observable({hasMore:false,revision:1,entries:[event('turn/start',1),event('step/start',2),
    event('request/context',3,{...route,contextWindow:128000}),event('assistant/message',4,{message:{source:route}}),
    event('tool/call',5,{callId:'plan'}),event('tool/result',6),event('tool/call',7,{callId:'source'}),event('tool/result',8),
    event('tool/call',9,{callId:'patch'}),event('tool/result',10),event('tool/call',11,{callId:'verify'}),event('tool/result',12),
    event('tool/call',13,{callId:'web'}),event('tool/result',14),event('step/end',15),event('step/start',16,{step:2}),
    event('assistant/message',17,{step:2,message:{source:route},usage:{inputTokens:300,cacheReadTokens:640,cacheWriteTokens:20,outputTokens:40,totalTokens:1000}}),
    event('step/end',18),event('workspace/changes',19),event('turn/end',20)]});
  const action=(seq,callId,name,args,output,meta)=>({kind:'tool-result',seq,time:1000+seq*300,callTime:900+seq*300,callId,
    name,call:{name,argsRaw:JSON.stringify(args)},content:[{type:'text',text:output}],isError:false,subCalls:[],meta});
  const old=Array.from({length:70},(_,i)=>action(-100+i,'folder-'+i,'glob',{pattern:'src/*.ts'},'src/status.ts'));
  const nodes=[...old,{kind:'user',seq:1,content:[{type:'text',text:'Add a readable status label and check the tests.'}]},
    {kind:'assistant',seq:4,turn:1,step:1,blocks:[{kind:'reasoning',text:'hidden-marker-123'},{kind:'text',text:'I will check the status formatter and update its tests.'}]},
    action(6,'plan','todo_write',{todos:[{content:'Inspect status label',status:'completed'},{content:'Check the preview',status:'in_progress'}]},'Updated task list'),
    action(8,'source','read',{file_path:rel,offset:2},'Read status formatter'),
    action(10,'patch','edit',{file_path:rel},'Updated status formatter'),
    action(12,'verify','pwsh',{description:'Run formatter tests',command:'npm test',workdir:cwd},'All checks passed'),
    action(14,'web','web_search',{queries:['TypeScript string literals']},'TypeScript reference',{sources:[{url:'https://example.org/reference',title:'TypeScript reference',snippet:'String literal types'}]}),
    {kind:'assistant',seq:17,turn:1,step:2,blocks:[{kind:'text',text:'Updated `status.ts`. All formatter tests passed.'}],providerMetadata:route}];
  const tail={turn:1,seq:20,time:7000,closing:{finalNode:{seq:17}},tokenUsage:{uncachedInputTokens:300,outputTokens:40,totalTokens:1000,cacheReadTokens:640,cacheWriteTokens:20,routes:[route]}};
  binding.transcript.set({legacy:{nodes,partial:null,runningCalls:[],turnTimings:new Map([[1,{startTime:1000,endTime:7000}]]),turnEnds:new Map([[1,20]])},nodes:{values:()=>[{kind:'turn-tail',data:tail}]}});
  fixture.run=running=>{
    const old=binding.transcript.getSnapshot();
    binding.session.set({...binding.session.getSnapshot(),running});
    const args={file_path:'src/pending.ts'};
    const runningCalls=running?[{name:'read',callId:'live',phase:'start',time:Date.now(),turn:2,step:1,argsRaw:JSON.stringify(args)}]:[];
    binding.transcript.set({...old,legacy:{...old.legacy,runningCalls}});
  };
  const mock=fixture.inspector={reads:0,saves:0,version:1,source:'export const status = "Ready";\n',diffs:0,observed:0,unexpected:[]};
  const check=(session,file)=>{if(session!==id||file!==path)throw Error('Wrong session/file: '+session+' '+file);};
  const stat=()=>({version:'v'+mock.version,absolutePath:path,bytes:new TextEncoder().encode(mock.source).length});
  services['remote.workspaceFiles']={
    async stat(session,file){check(session,file);return ok(stat());},
    async readBytes(session,file){check(session,file);mock.reads++;return ok({...stat(),offset:0,eof:true,data:new TextEncoder().encode(mock.source)});}
  };
  services.fileActions={canSaveAs:true,async save(source,mode){
    if(mode!=='saveAs'||source.name!=='status.ts')throw Error('Unrequested save');
    mock.source=await (await source.read(new AbortController().signal)).text();mock.saves++;mock.version++;
    return {status:'saved',path};
  }};
  services['remote.web']={listProviders:async()=>ok({search:[{id:'test',title:'Fixture Search'}],fetch:[]})};
  const task={id:'j1',owner:id,label:'Run preview checks',kind:'pwsh',status:'running',startedAt:Date.now()-4500,progress:'2/4',output:{total:9,earliest:0}};
  services.jobs={state:observable({rows:{[id]:[task,{...task,id:'j2',label:'foreign-job-marker',owner:'other'}]},
    observed:{j1:{jobId:'j1',text:'Checking status.ts',streaming:true,gapBefore:false}}}),watchRows:()=>()=>{},
    observe:(session,jobId)=>{if(session!==id||jobId!=='j1')throw Error('Foreign job');mock.observed++;return ()=>mock.observed--;}};
  services.webTerminals.watch=(_,fn)=>{fn([{id:'terminal-1',state:'running',title:'Local shell',control:'user',origin:'user',shell:{name:'PowerShell'}}]);return ()=>{};};
  context.sessions.list=observable({projectionsBySession:{[id]:{values:{subagentCatalog:[{id:'child',mode:'continuable',label:'Review code',name:'review',createdAt:1000}]}}},
    byId:{child:{running:false,projectionValues:{modelSelection:{lastUsed:{provider:'codex',model:'build'}},subagentTiming:{settledMs:500,lastTurnCompleted:true,lastTurnEndedAt:4500}}}}});
  window.fetch=async (url,options)=>{
    const u=new URL(String(url),'https://fixture.invalid/');
    if(u.origin==='https://fixture.invalid'&&u.searchParams.get('sessionId')===id&&u.searchParams.get('seq')==='19'){
      if(u.pathname==='/api/changes.summary')return Response.json({turn:1,cwd,total:1,added:2,deleted:1,files:[{path:rel,display:rel,added:2,deleted:1}]});
      if(u.pathname==='/api/changes.diff'&&u.searchParams.get('index')==='0'){
        mock.diffs++;return Response.json({kind:'text',path:rel,display:rel,before:true,after:true,coarse:false,
          hunks:[{oldStart:1,newStart:1,oldLines:1,newLines:2,lines:['-export const status = 0;','+// Public status label','+export const status = "Ready";']}]});
      }
    }
    mock.unexpected.push(String(url));throw Error('Unexpected request');
  };
}'''


def check(page):
    page.set_default_timeout(5000)
    errors, requests = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    def block(route):
        requests.append(route.request.url)
        route.abort()
    page.route('http://**/*', block)
    page.route('https://**/*', block)
    fixture = subprocess.check_output(['node', '--input-type=module', '-e', BUILD], cwd=ROOT, timeout=30).decode('utf8')
    page.goto((ROOT / 'dist' / 'index.html').as_uri(), wait_until='load')
    page.set_content('<!doctype html><style>body{margin:0;--dsh-frame-chrome-top:36px}</style><div id="root"></div>')
    page.add_script_tag(content=fixture)
    page.evaluate(SEED)
    page.add_script_tag(path=str(BUNDLE))
    button = lambda name: page.get_by_role('button', name=name, exact=True)
    panel = page.locator('.inspector')
    tab = lambda name: panel.locator('nav').get_by_role('button', name=name, exact=True)
    def capture(name):
        if os.getenv('CLAUDE_QA_OUT'):
            page.screenshot(path=str(Path(os.environ['CLAUDE_QA_OUT']) / ('inspector-' + name + '.png')), animations='disabled')
    def check_fit(scope):
        assert scope.evaluate('el=>el.scrollWidth<=el.clientWidth+2 && el.getBoundingClientRect().right<=innerWidth+2 && el.getBoundingClientRect().left>=-2'), scope.bounding_box()
    expect(page.locator('.welcome')).to_be_visible()
    button('Code').click()
    expect(page.locator('.usage-totals')).not_to_contain_text('108.5K')
    button('Existing Code task').click()
    expect(page.locator('.thread')).to_contain_text('All formatter tests passed.')
    expect(page.locator('.thread')).not_to_contain_text('hidden-marker-123')
    expect(page.locator('.usage-totals')).to_contain_text('108.5K')
    expect(page.locator('.usage-totals')).to_contain_text('80%')
    expect(page.locator('.context-meter')).to_contain_text('39.1%')
    expect(page.locator('.turn-footer')).to_contain_text('+2')
    expect(page.locator('.turn-footer')).to_contain_text('−1')
    expect(page.locator('.turn-footer')).to_contain_text('6s')
    expect(page.locator('.turn-footer')).to_contain_text('1K')
    for key, value in [('.turn-footer','1,000'),('.context-meter','128,000'),('.usage-totals','108,500')]:
        page.locator(key).click()
        expect(page.locator('.usage-popover')).to_contain_text(value)
        page.keyboard.press('Escape')
        expect(page.locator('.usage-popover')).to_have_count(0)
    group=page.locator('.thread .trace-group').filter(has_text='status.ts').last
    expect(group.locator('.trace-files')).to_contain_text(r'C:\demo\src\status.ts')
    group.locator('.trace-summary').click()
    cmd=group.locator('.trace-step').filter(has_text='Run formatter tests')
    cmd.locator('summary').click()
    expect(cmd.locator('.trace-command')).to_contain_text('npm test')
    expect(cmd.locator('.trace-output')).to_contain_text('All checks passed')
    expect(cmd.locator('.trace-dir')).to_contain_text(r'C:\demo')
    sources=page.locator('.thread .trace-sources').last
    sources.locator('summary').click()
    expect(sources.locator('a')).to_have_attribute('href','https://example.org/reference')
    expect(sources).to_contain_text('TypeScript reference')
    group.locator('.trace-summary').click()
    print('PASS grouped tools, paths, command/result, source links, exact totals, context and per-turn usage')
    button('Conversation details').click()
    expect(tab('Activity')).to_have_attribute('aria-pressed','true')
    expect(panel.locator('.trace-plan')).to_contain_text('Check the preview')
    more=panel.locator('.inspect-more')
    expect(more).to_be_visible()
    more.click()
    expect(panel.locator('.trace-step')).to_have_count(75)
    page.evaluate('fixture.run(true)')
    expect(page.locator('.thread [data-live=true]')).to_contain_text('pending.ts')
    expect(panel).to_contain_text('pending.ts')
    panel.locator('.inspect-body').evaluate('el=>el.scrollTop=0')
    capture('activity')
    page.evaluate('fixture.run(false)')
    expect(page.locator('.thread [data-live=true]')).to_have_count(0)
    tab('Usage').click()
    usage=panel.locator('.usage-details')
    expect(usage).to_contain_text('Codex Build')
    expect(usage.locator('.usage-row').filter(has_text='Model calls').locator('dd')).to_have_text('2')
    expect(usage.locator('.usage-row').filter(has_text='Tool calls').locator('dd')).to_have_text('5')
    capture('usage')
    tab('Jobs').click()
    expect(panel).not_to_contain_text('foreign-job-marker')
    expect(panel.locator('[data-kind=agent]')).to_contain_text('Review code')
    expect(panel.locator('[data-kind=terminal]')).to_contain_text('Local shell')
    assert page.evaluate('fixture.inspector.observed')==0
    panel.locator('[data-kind=job] .background-toggle').click()
    expect(panel.locator('.background-output')).to_contain_text('Checking status.ts')
    page.wait_for_function('fixture.inspector.observed===1')
    capture('jobs')
    tab('Files').click()
    page.wait_for_function('fixture.inspector.observed===0')
    assert page.evaluate('fixture.inspector.diffs')==0
    panel.locator('.file-change-head button[aria-expanded]').click()
    expect(panel.locator('.diff-line[data-sign="+"]')).to_have_count(2)
    expect(panel.locator('.diff-line[data-sign="-"]')).to_have_count(1)
    expect(panel.locator('.inspect-diff')).to_contain_text('Public status label')
    check_fit(panel)
    check_fit(page.locator('.composer'))
    capture('files')
    assert page.evaluate('fixture.inspector.reads')==0
    panel.locator('.file-change-head .icon-button').click()
    editor=page.locator('.file-editor')
    field=editor.locator('.editor-source')
    expect(field).to_have_value('export const status = "Ready";\n')
    field.fill('export const status = "Done";\n')
    capture('editor')
    button('Save to computer').click()
    expect(editor.locator('.editor-status')).to_contain_text('Saved')
    assert page.evaluate('fixture.inspector.source')=='export const status = "Done";\n'
    field.fill('unsaved draft')
    page.evaluate('fixture.inspector.version++')
    button('Save to computer').click()
    expect(editor.get_by_role('alert')).to_contain_text('source changed')
    expect(field).to_have_value('unsaved draft')
    assert page.evaluate('fixture.inspector.saves')==1
    editor.get_by_role('button',name='Close',exact=True).click()
    button('Discard changes').click()
    expect(editor).to_have_count(0)
    button('Close details').click()
    print('PASS activity, live tool, model calls, per-session job output, lazy diff, editor save and conflict protection')
    page.locator('.web-toggle').click()
    web=page.locator('.web-options')
    expect(web).to_contain_text('Fixture Search')
    web.locator('input[type=search]').fill('a & b')
    expect(web.locator('a')).to_have_attribute('href','https://www.bing.com/search?q=a%20%26%20b')
    web.locator('.primary').click()
    expect(page.locator('.web-toggle')).to_have_attribute('aria-pressed','true')
    page.locator('.input-box textarea').fill('Look up current documentation')
    button('Send message').click()
    expect(page.locator('.web-toggle')).to_have_attribute('aria-pressed','false')
    assert 'web_search' in page.evaluate("fixture.events.filter(e=>e[0]==='send').at(-1)[3]")
    page.set_viewport_size({'width':375,'height':812})
    check_fit(page.locator('.composer'))
    capture('mobile')
    button('Conversation details').click()
    expect(page.locator('dialog.inspector-drawer')).to_be_visible()
    tab('Files').click()
    panel.locator('.file-change-head button[aria-expanded]').click()
    expect(panel.locator('.inspect-diff')).to_be_visible()
    check_fit(panel)
    capture('mobile-files')
    page.keyboard.press('Escape')
    expect(panel).to_have_count(0)
    assert not page.evaluate('fixture.inspector.unexpected')
    assert not requests, requests
    assert page.evaluate('fixture.unmount()')==0
    assert not errors, errors
    print('PASS search request, independent browser query, 375px drawer and cleanup without external requests')


if __name__=='__main__':
    with sync_playwright() as p:
        edge=Path(os.environ['ProgramFiles(x86)'])/'Microsoft/Edge/Application/msedge.exe'
        browser=p.chromium.launch(headless=True,executable_path=str(edge) if edge.exists() else None)
        try:
            check(browser.new_page(viewport={'width':1440,'height':900},color_scheme='light'))
        finally:
            browser.close()
