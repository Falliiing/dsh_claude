"""Mount the published DSH client against isolated in-memory service contracts."""
from pathlib import Path
import os
import subprocess
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / ('release' if not os.getenv('CLAUDE_QA_STAGE') else '') / 'client.js'
BUILD = """
import {build} from 'vite';
const result = await build({configFile:false,logLevel:'silent',publicDir:false,
  define:{'process.env.NODE_ENV':'\"production\"'},
  build:{write:false,lib:{entry:'qa/slot-fixture.jsx',name:'qa',formats:['iife']}}});
process.stdout.write([result].flat()[0].output[0].code);
"""

def check(page):
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.set_default_timeout(3500)
    fixture = subprocess.check_output(['node','--input-type=module','-e',BUILD], cwd=ROOT).decode('utf8')
    page.goto((ROOT / 'dist' / 'index.html').as_uri(),wait_until='load')
    page.set_content('<!doctype html><style>body{margin:0;color-scheme:dark;--dsh-frame-chrome-top:36px}</style><div id="root"></div>')
    page.add_script_tag(content=fixture)
    # Stand in for the Host's owner-only Skills route before the client captures fetch.
    page.evaluate('''()=>{
      const inv={modelInvocable:true,userInvocable:true}, skills=[
        {name:'file-trim',description:'Remove whitespace',source:'custom',provider:'claude-code-managed',invocation:inv},
        {name:'text-help',description:'Handle text',source:'user-dsh',provider:'filesystem',path:'D:/sample/text/SKILL.md',invocation:inv},
        {name:'automatic',description:'Only for models',source:'runtime',provider:'registered',invocation:{userInvocable:false,modelInvocable:true}}];
      window.skillCalls=[];
      window.fetch=async (url,init={})=>{
        const method=init.method||'GET';let body=null;try{body=init.body?JSON.parse(init.body):null;}catch{}
        window.skillCalls.push([String(url),method]);
        if(method==='POST'&&body&&body.action==='detail')return Response.json({ok:true,value:{name:body.name,content:'# Steps Do things'}});
        return Response.json({ok:true,value:{skills,complete:true,readOnly:false}});
      };
    }''')
    page.add_script_tag(path=str(BUNDLE))
    button = lambda name: page.get_by_role('button',name=name,exact=True)
    editor = page.locator('.input-box textarea')
    desktop = page.locator('.dsh-claude')
    expect(desktop).to_be_visible()
    expect(page.locator('.welcome h1')).to_be_visible()
    assert page.locator('.app').bounding_box()['y'] == 36
    assert page.locator('.app').bounding_box()['height'] == 758
    expect(button('Select model')).to_have_text('Fast')
    expect(button('Effort')).to_have_text('High')
    page.evaluate('fixture.active.set({})')
    expect(button('Select model')).to_have_text('First model')
    button('Select model').click()
    expect(page.get_by_role('menuitemradio',name='Catalog · First model')).to_be_visible()
    page.keyboard.press('Escape')
    page.evaluate("fixture.active.set({key:'code-1'})")
    expect(button('Select model')).to_have_text('Fast')
    button('Code').click()
    button('Existing Code task').click()
    expect(page.locator('.thread')).to_contain_text('Existing response')
    editor.fill('preserved code draft')
    button('Chat').click()
    expect(editor).to_have_value('')
    expect(page.locator('.thread')).to_have_count(0)
    button('Select model').click()
    page.get_by_role('menuitemradio',name='Provider · Other').click()
    assert page.evaluate('fixture.events') == []
    editor.fill('new message')
    button('Send message').click()
    expect(page.locator('.thread .user')).to_have_text('new message')
    assert page.evaluate('fixture.events') == [['create','new-1','a','chat'], ['model','new-1','other'], ['send','new-1','submit-new-1','new message'], ['open','new-1']]
    button('Code').click()
    expect(editor).to_have_value('preserved code draft')
    expect(page.locator('.thread')).to_contain_text('Existing response')
    button('Artifacts').click()
    page.locator('summary').click()
    expect(page.locator('pre')).to_contain_text('const example')
    button('Go back').click()
    button('Chat').click()
    expect(page.locator('.thread .user')).to_have_text('new message')
    editor.fill('reject this')
    button('Send message').click()
    expect(page.get_by_role('alert')).to_contain_text('test refusal')
    expect(editor).to_have_value('reject this')
    page.evaluate("fixture.pending.set(new Map([['new-1',{}]]))")
    expect(button('Send message')).to_be_disabled()
    page.locator('.feedback').get_by_role('button',name='Return to DSH').click()
    expect(desktop).to_be_hidden()
    page.evaluate('fixture.pending.set(new Map())')
    button('Claude Desktop').click()
    expect(desktop).to_be_visible()
    expect(editor).to_have_value('reject this')
    # Plugins, Skills and Scheduled tasks now open inside the Claude window.
    button('Plugins').click()
    expect(desktop).to_be_visible()
    expect(page.locator('.management-page .manage-row')).to_have_count(1)
    assert page.evaluate('fixture.panel.getSnapshot().activePanelId') is None
    page.locator('.manage-row-head').click()
    page.get_by_role('button',name='Disable',exact=True).click()
    page.locator('.manage-confirm').get_by_role('button',name='Confirm',exact=True).click()
    expect(page.locator('.manage-notice')).to_contain_text('applied')
    assert page.evaluate("fixture.events.filter(e=>e[0]==='plugin')")==[['plugin','demo',False]]
    button('Skills').click()
    expect(page.locator('.skills-page .skill-row')).to_have_count(3)
    page.locator('.skills-toolbar select').select_option('custom')
    expect(page.locator('.skills-page .skill-row')).to_have_count(1)
    page.locator('.skills-toolbar select').select_option('')
    page.get_by_role('button',name='text-help',exact=True).click()
    expect(page.locator('.skill-detail')).to_contain_text('Do things')
    page.locator('.skill-detail header button').click()
    expect(page.locator('.skill-detail')).to_have_count(0)
    page.get_by_role('button',name='Use file-trim',exact=True).click()
    expect(editor).to_have_value('/file-trim reject this')
    assert page.evaluate('window.skillCalls[0][0]').startswith('/api/claude.skills?sessionId=new-1')
    print('PASS skills: catalog, source filter, detail and /name inserted into the current draft')
    button('Code').click()
    button('Scheduled').click()
    expect(page.locator('.management-page .manage-row')).to_have_count(1)
    page.locator('.manage-row-head').click()
    page.get_by_role('button',name='Run now',exact=True).click()
    page.locator('.manage-confirm').get_by_role('button',name='Confirm',exact=True).click()
    expect(page.locator('.manage-notice')).to_contain_text('queued')
    assert page.evaluate("fixture.events.filter(e=>e[0]==='schedule-run')")==[['schedule-run','t1']]
    assert page.evaluate('fixture.panel.getSnapshot().activePanelId') is None
    # The title bar terminal opens inside the Claude window, never a DSH tab.
    button('Terminal').click()
    dock=page.locator('.embedded-dock')
    expect(dock).to_be_visible()
    expect(page.locator('.embedded-terminal .xterm')).to_be_visible()
    expect(desktop).to_be_visible()
    assert page.evaluate('fixture.panel.getSnapshot().activePanelId') is None
    assert page.evaluate('fixture.services.sidebarRight.tabsIn().length')==0
    dock.locator('header button').last.click()
    expect(dock).to_have_count(0)
    print('PASS embedded terminal opens in the window without leaving for a DSH tab')
    button('Chat').click()
    expect(desktop).to_be_visible()
    button('Account menu').click()
    expect(page.get_by_role('menuitem',name='Log out')).to_be_visible()
    page.keyboard.press('Escape')
    button('Projects').click()
    page.locator('.collection-row').filter(has_text='Beta').click()
    expect(page.locator('.environment-active')).to_contain_text('Beta')
    editor.fill('second project')
    button('Chat').click()
    button('Code').click()
    expect(editor).to_have_value('second project')
    from interactions import check_interactions
    check_interactions(page)
    assert page.evaluate('fixture.unmount()') == 0
    assert not errors, errors
    print('PASS published desktop slot: existing Code, fresh Chat, model staging, refusal, drafts, artifacts, handoff, project switch and unload')

if __name__ == '__main__':
    with sync_playwright() as playwright:
        edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
        browser = playwright.chromium.launch(headless=True,executable_path=str(edge) if edge.exists() else None)
        try:
            check(browser.new_page(viewport={'width':1198,'height':794},color_scheme='dark'))
        finally:
            browser.close()
