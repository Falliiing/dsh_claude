"""Exercise the standalone build in an isolated browser without DSH account or model calls."""
from pathlib import Path
import os
import re
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
URL = (ROOT / 'dist' / 'index.html').as_uri()
OUT = os.getenv('CLAUDE_QA_OUT')


def check(page, width, height):
    errors, requests = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda request: requests.append(request.url) if request.url.startswith(('http:', 'https:')) else None)
    page.set_default_timeout(4000)
    page.goto(URL, wait_until='load')
    page.evaluate('document.fonts.ready')
    button = lambda label: page.get_by_role('button', name=label, exact=True)
    def sidebar():
        if width < 768:
            button('Open navigation').click()
    def capture(label):
        if OUT and width in (1198, 1022, 375):
            page.screenshot(path=str(Path(OUT) / f'{width}-{label}.png'))
    app = page.locator('.app')
    expect(app).to_have_attribute('data-theme', 'light')
    expect(app).to_have_attribute('data-view', 'home')
    expect(button('Chat')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('.welcome h1')).to_be_visible()
    expect(button('Send message')).to_be_disabled()
    textarea = page.locator('.input-box textarea')
    if width == 1198:
        assert page.locator('.sidebar').bounding_box()['width'] == 288
        box = page.locator('.input-box').bounding_box()
        assert abs(box['width'] - 658) < 1 and abs(box['height'] - 105) <= 2, box
    capture('Chat')
    textarea.fill('Chat draft')
    for mode, value in [('Code',''), ('Chat','Chat draft'), ('Code','Code draft'), ('Chat','Chat draft')]:
        button(mode).click()
        expect(button(mode)).to_have_attribute('aria-pressed', 'true')
        expect(textarea).to_have_value(value)
        if mode == 'Code' and not value:
            expect(button('Choose environment')).to_be_visible()
            capture('Code')
            textarea.fill('Code draft')
        rect = textarea.bounding_box()
        assert 0 <= rect['x'] < rect['x'] + rect['width'] <= width and rect['y'] + rect['height'] <= height
        assert app.evaluate('e => e.scrollWidth<=e.clientWidth && e.scrollHeight<=e.clientHeight')
    if width >= 768:
        button('Go back').click()
        expect(textarea).to_have_value('Code draft')
        button('Go forward').click()
        expect(textarea).to_have_value('Chat draft')
    button('Add content').click()
    page.get_by_role('menuitem',name='Add instructions').click()
    editor = page.locator('.instructions-dialog textarea')
    editor.fill('one')
    button('Save instructions').click()
    button('Edit instructions').click()
    expect(editor).to_have_value('one')
    page.keyboard.press('Escape')
    button('Send message').click()
    expect(page.get_by_role('alert')).to_contain_text('Offline preview')
    expect(textarea).to_have_value('Chat draft')
    button('Close').click()
    sidebar()
    button('Account menu').click()
    capture('Account')
    page.get_by_role('menuitem', name='Setup', exact=True).click()
    settings = page.locator('.settings-dialog')
    expect(settings).to_be_visible()
    expect(settings.locator('.settings-group button')).to_have_count(10)
    expect(settings.locator('.settings-nav [aria-current]')).to_have_text('Code')
    assert settings.locator('.segmented button').evaluate_all('els => els.every(e => e.scrollWidth<=e.clientWidth+1 && e.clientHeight<=36)')
    if width == 1022:
        assert settings.locator('.settings-nav').bounding_box()['width']==216
    capture('Settings')
    button('Thinking').click()
    page.get_by_role('switch', name='Auto memory').click()
    page.get_by_role('combobox', name='Output style').select_option('learning')
    page.get_by_role('textbox', name='Branch prefix').fill('feature')
    button('Edit Personal instructions').click()
    editor.fill('local notes')
    button('Save').click()
    button('Edit settings.json').click()
    expect(editor).to_have_value(re.compile('.*local notes.*', re.S))
    editor.fill('{"theme":"bad"}')
    button('Save').click()
    expect(page.get_by_role('alert')).to_contain_text('Invalid preference')
    page.keyboard.press('Escape')
    expect(settings).to_be_visible()
    search = page.get_by_role('searchbox', name='Search settings')
    search.fill('branch')
    expect(settings.locator('.settings-group button')).to_have_count(1)
    search.fill('')
    for label in ('Account', 'Usage', 'Your Claude', 'Notifications', 'Privacy', 'Plugins', 'Desktop app', 'Developer', 'Appearance'):
        settings.get_by_role('button', name=label, exact=True).click()
        expect(settings.locator('.settings-nav [aria-current]')).to_have_text(label)
        assert settings.locator('.settings-pane').evaluate('e => e.scrollWidth <= e.clientWidth + 1'), label
    page.get_by_role('combobox', name='Theme', exact=True).select_option('dark')
    page.get_by_role('combobox', name='Language').select_option('zh')
    expect(settings.locator('h1')).to_have_text('设置')
    page.get_by_role('combobox', name='语言').select_option('en')
    page.keyboard.press('Escape')
    expect(page.locator('dialog[open]')).to_have_count(0)
    page.reload(wait_until='load')
    expect(app).to_have_attribute('data-theme', 'dark')
    expect(textarea).to_have_value('')
    textarea.press('Control+,')
    settings.get_by_role('button',name='Code',exact=True).click()
    expect(button('Thinking')).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_role('switch',name='Auto memory')).to_be_checked()
    expect(page.get_by_role('textbox',name='Branch prefix')).to_have_value('feature')
    expect(page.get_by_role('combobox',name='Output style')).to_have_value('learning')
    button('Close').click()
    textarea.press('Control+k')
    expect(page.get_by_text('No matching sessions')).to_be_visible()
    page.keyboard.press('Escape')
    for label, view in [('Projects','projects'), ('Artifacts','artifacts'), ('View all','history'), ('Plugins','plugins'), ('New','home')]:
        sidebar()
        page.locator('.sidebar').get_by_role('button',name=label,exact=True).click()
        expect(app).to_have_attribute('data-view',view)
    sidebar()
    button('Account menu').click()
    page.locator('.account-bar [role=menuitem]').nth(1).click()
    expect(page.locator('.language-window')).to_be_visible()
    page.locator('[data-language="zh"]').click()
    page.reload(wait_until='load')
    expect(app).to_have_attribute('lang','zh')
    expect(page.locator('.modes [data-mode="chat"]')).to_have_attribute('aria-label','对话')
    assert not errors, errors
    assert not requests, requests
    print(f'PASS {width}x{height}: navigation, drafts, settings, persistence and keyboard')


if __name__ == '__main__':
    with sync_playwright() as playwright:
        edge = Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
        browser = playwright.chromium.launch(headless=True, executable_path=str(edge) if edge.is_file() else None)
        try:
            for w,h in [(1198,794),(1022,702),(1440,900),(860,720),(768,800),(390,844),(375,667),(360,640)]:
                page = browser.new_page(viewport={'width':w,'height':h},color_scheme='dark',reduced_motion='reduce')
                check(page,w,h)
                page.close()
        finally:
            browser.close()
