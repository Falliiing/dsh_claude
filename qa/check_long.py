"""Stress the compiled desktop surface with synthetic long history. No live session or model access."""
from pathlib import Path
from check_slot import ROOT, BUILD, BUNDLE
from playwright.sync_api import sync_playwright, expect
import subprocess, os

SEED=r'''()=>{
  const {catalog,context,bind}=fixture;
  const binding=catalog.get('code-1');
  const nodes=[];
  for(let i=0;i<2500;i++) {
    nodes.push({seq:i*3+1,kind:'user',content:[{type:'text',text:'Review request '+i}]});
    nodes.push({seq:i*3+2,kind:'tool-result',callId:'r'+i,name:'read',call:{argsRaw:JSON.stringify({file_path:'src/sample'+i+'.ts'})},content:[{type:'text',text:'file '+i+'\n'+'export const item = 42;\n'.repeat(48)}]});
    nodes.push({seq:i*3+3,kind:'assistant',turn:i+1,blocks:[{kind:'text',text:'Result for **record '+i+'** · `sample.ts`\n\n- Looks good.\n- Verified.'}]});
  }
  binding.transcript.set({legacy:{nodes,partial:null,runningCalls:[]}});
  context.sessions.fork=async ({sessionId,atSeq})=>{fixture.cut={sessionId,atSeq};bind('fork-1','Branch preview',[],'standard');return 'fork-1'};
  fixture.tokens=async n=>{
    const start=performance.now();
    const base=binding.transcript.getSnapshot().legacy;
    const parts=[{kind:'text',text:'Streaming'}];
    const results=[];
    for(let i=0;i<n;i++){
      const before=performance.now();
      binding.transcript.set({legacy:{...base,partial:{blocks:[{...parts[0],text:'Streaming update '+i}]}}});
      await new Promise(resolve=>requestAnimationFrame(resolve));
      results.push(performance.now()-before);
    }
    return {elapsed:Math.round(performance.now()-start),median:Math.round(results.sort((a,b)=>a-b)[Math.floor(n/2)])};
  };
  fixture.stop=()=>{const base=binding.transcript.getSnapshot().legacy;binding.transcript.set({legacy:{...base,partial:null}})};
  window.addEventListener('contextmenu',e=>{e.preventDefault();e.stopImmediatePropagation()},true);
}'''

def test(page):
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_default_timeout(6000)
    fixture=subprocess.check_output(['node','--input-type=module','-e',BUILD],cwd=ROOT,timeout=30).decode('utf8')
    page.goto((ROOT/'dist/index.html').as_uri(),wait_until='load')
    page.set_content('<!doctype html><style>body{margin:0;--dsh-frame-chrome-top:36px}</style><div id="root"></div>')
    page.add_script_tag(content=fixture)
    page.evaluate(SEED)
    page.add_script_tag(path=str(BUNDLE))
    button=lambda name:page.get_by_role('button',name=name,exact=True)
    option=lambda name:page.get_by_role('menuitem',name=name,exact=True)
    button('Code').click();button('Existing Code task').click()
    thread=page.locator('.thread')
    editor=page.locator('.input-box textarea')
    expect(thread).to_contain_text('record 2499')
    rows=page.locator('[data-timeline-key]')
    expect(rows).to_have_count(64)
    assert thread.evaluate('el=>el.scrollHeight-el.clientHeight-el.scrollTop<5')
    last=thread.locator('.assistant').last
    last.locator('strong').click(button='right')
    expect(option('Copy message')).to_be_visible()
    expect(option('Branch from here')).to_be_visible()
    if os.getenv('CLAUDE_QA_OUT'): page.screenshot(path=str(Path(os.environ['CLAUDE_QA_OUT'])/'message-menu.png'),animations='disabled')
    option('Quote reply').click()
    expect(editor).to_have_value(__import__('re').compile('^> Result'))
    editor.fill('keep me')
    thread.locator('.user').last.click(button='right')
    option('Edit in composer').click()
    expect(editor).to_have_value('keep me\n\nReview request 2499')
    editor.fill('')
    page.evaluate('''()=>{ window.changes=0;new MutationObserver(ms=>changes+=ms.length).observe(document.querySelector('.thread-content'),{subtree:true,childList:true,characterData:true});}''')
    editor.press_sequentially('This should not rebuild the entire conversation.')
    assert page.evaluate('changes')==0
    print('PASS 7,500 records, 64 mounted, 0 history DOM mutations during typing, intercepted message context menu, quote and edit')
    old=rows.first.get_attribute('data-timeline-key')
    thread.evaluate('e=>e.scrollTop=2')
    page.wait_for_function('key=>document.querySelector("[data-timeline-key]").dataset.timelineKey!==key',arg=old)
    expect(rows).to_have_count(64)
    top=thread.evaluate('el=>el.scrollTop')
    assert top>100,top
    perf=page.evaluate('fixture.tokens(60)')
    expect(rows).to_have_count(64)
    assert abs(thread.evaluate('el=>el.scrollTop')-top)<4
    print('PASS scroll anchor, 60 synthetic streaming updates, timings in ms',perf)
    button('Jump to latest').click()
    expect(thread).to_contain_text('Streaming update 59')
    editor.press('Control+f')
    field=page.locator('.thread-find input')
    field.fill('record 1337')
    expect(thread.locator('[data-match=true]')).to_contain_text('record 1337')
    expect(thread.locator('[data-match=true]')).to_be_in_viewport()
    field.press('Escape')
    button('Jump to latest').click()
    page.evaluate('fixture.stop()')
    expect(thread).to_contain_text('record 2499')
    expect(editor).to_have_value('This should not rebuild the entire conversation.')
    page.set_viewport_size({'width':375,'height':667})
    last.locator('.message-more').focus()
    page.keyboard.press('Shift+F10')
    expect(option('Branch from here')).to_be_visible()
    popup=page.locator('.message-popup').bounding_box()
    assert popup['x']>=0 and popup['x']+popup['width']<=375 and popup['y']+popup['height']<=667,popup
    option('Branch from here').click()
    expect(page.locator('.sidebar')).to_have_count(0)
    page.wait_for_function("fixture.active.getSnapshot().key==='fork-1'")
    assert page.evaluate('fixture.cut')=={'sessionId':'code-1','atSeq':7500}
    assert not errors,errors
    assert page.evaluate('fixture.unmount()')==0
    print('PASS Ctrl+F across pages, jump to latest, 375px keyboard menu and exact inclusive branch boundary')

if __name__=='__main__':
    with sync_playwright() as p:
        edge=Path(os.environ['ProgramFiles(x86)'])/'Microsoft/Edge/Application/msedge.exe'
        browser=p.chromium.launch(headless=True,executable_path=str(edge) if edge.exists() else None)
        try:test(browser.new_page(viewport={'width':1440,'height':900}))
        finally:browser.close()
