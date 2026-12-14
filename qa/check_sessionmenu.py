"""Session menu integration tests with an isolated, in-memory DSH slot fixture."""
import os
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from check_slot import BUILD, BUNDLE, ROOT


def check(page):
    failures=[]
    page.on('pageerror', lambda exc: failures.append(str(exc)))
    page.set_default_timeout(4000)
    fixture=subprocess.check_output(['node','--input-type=module','-e',BUILD],cwd=ROOT).decode('utf8')
    page.goto((ROOT/'dist/index.html').as_uri())
    page.set_content('<!doctype html><style>body{margin:0;--dsh-frame-chrome-top:36px}</style><div id="root"></div>')
    page.add_script_tag(content=fixture)
    page.add_script_tag(path=str(BUNDLE))
    button=lambda label: page.get_by_role('button',name=label,exact=True)
    popup=page.locator('.session-popup[open]')
    item=lambda label: popup.get_by_role('menuitem',name=label,exact=True)
    row=page.locator('.sidebar .session-row').filter(has_text='Existing Code task')
    more=row.locator('.session-actions')
    title=row.locator('.nav-item')
    expect(row).to_be_visible()
    expect(more).to_be_visible()
    page.evaluate('''()=>{
      window.leaks=0;
      document.addEventListener('contextmenu',e=>{if(!e.defaultPrevented)window.leaks++});
      window.consumeContext=e=>{e.preventDefault();e.stopImmediatePropagation()};
      window.addEventListener('contextmenu',window.consumeContext,true);
    }''')
    # A shell swallowing contextmenu should not prevent pointer-based invocation.
    row.locator('.truncate').click(button='right')
    for label in ['Fork','Pin','Rename','Move to group','Archive','Delete']:
        expect(item(label)).to_be_visible()
    expect(popup).to_have_count(1)
    assert page.evaluate('fixture.events')==[]
    page.keyboard.press('Escape')
    expect(popup).to_have_count(0)
    page.evaluate("window.removeEventListener('contextmenu',window.consumeContext,true)")
    for target in [title,more]:
        target.focus()
        page.keyboard.press('Shift+F10')
        expect(popup).to_have_count(1)
        page.keyboard.press('End')
        expect(item('Delete')).to_be_focused()
        page.keyboard.press('Escape')
        expect(popup).to_have_count(0)
        expect(target).to_be_focused()
    more.click()
    expect(popup).to_have_count(1)
    more.click()
    expect(popup).to_have_count(0)
    row.click(button='right',position={'x':4,'y':8})
    expect(item('Open in')).to_be_visible()
    page.locator('.input-box textarea').click()
    expect(popup).to_have_count(0)
    assert page.evaluate('window.leaks')==0
    row.click(button='right')
    item('Fork').click()
    expect(page.locator('.session-title')).to_have_text('Forked task')
    assert page.evaluate('fixture.events.filter(e=>e[0]==="fork")')==[['fork','code-1']]
    button('Code').click()
    row.click(button='right')
    for label in ['Fork','Pin','Rename','Move to section','Archive','Delete']:
        expect(item(label)).to_be_visible()
    item('Open in').click()
    page.keyboard.press('ArrowLeft')
    expect(item('Fork')).to_be_visible()
    page.keyboard.press('Escape')
    page.set_viewport_size({'width':375,'height':667})
    button('Open navigation').click()
    row.click(button='right')
    expect(item('Fork')).to_be_visible()
    rect=popup.bounding_box()
    assert rect['x']>=0 and rect['x']+rect['width']<=375,rect
    assert rect['y']>=36 and rect['y']+rect['height']<=667,rect
    page.keyboard.press('Escape')
    expect(popup).to_have_count(0)
    expect(row).to_be_visible()
    page.set_viewport_size({'width':360,'height':350})
    more.focus()
    page.keyboard.press('Shift+F10')
    page.keyboard.press('End')
    expect(item('Delete')).to_be_focused()
    expect(item('Delete')).to_be_in_viewport()
    page.keyboard.press('Escape')
    assert page.evaluate('fixture.unmount()')==0
    assert not failures,failures
    print('PASS session row, menu button, intercepted contextmenu, Chat/Code, keyboard paths, outside click and drawer sizing')


if __name__=='__main__':
    with sync_playwright() as driver:
        edge=Path(os.environ['ProgramFiles(x86)'])/'Microsoft/Edge/Application/msedge.exe'
        browser=driver.chromium.launch(headless=True,executable_path=str(edge) if edge.exists() else None)
        try:
            check(browser.new_page(viewport={'width':1198,'height':794}))
        finally:
            browser.close()
