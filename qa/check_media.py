"""Exercise the actual compiled plugin with in-memory uploads and terminals. No network."""
from pathlib import Path
from base64 import b64encode
from check_slot import ROOT, BUNDLE, BUILD
from playwright.sync_api import sync_playwright, expect
import os
import subprocess
import sys


def test_files(page, sources):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(4500)
    fixture = subprocess.check_output(['node','--input-type=module','-e',BUILD],cwd=ROOT).decode('utf8')
    page.goto((ROOT/'dist/index.html').as_uri())
    page.set_content('<!doctype html><style>body{margin:0;--dsh-frame-chrome-top:36px}</style><div id="root"></div>')
    page.add_script_tag(content=fixture)
    page.add_script_tag(path=str(BUNDLE))
    button=lambda label: page.get_by_role('button',name=label,exact=True)
    item=lambda label: page.get_by_role('menuitem',name=label,exact=True)
    editor=page.locator('.input-box textarea')
    def capture(name):
        if os.getenv('CLAUDE_QA_OUT'):
            page.screenshot(path=str(Path(os.environ['CLAUDE_QA_OUT'])/(name+'.png')),animations='disabled')
    images=[sources/'img1.png',sources/'img2.png']
    page.evaluate('''images=>{
      window.inputFiles=images.map((data,i)=>new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))], 'img'+(i+1)+'.png',{type:'image/png'}));
      window.leaked=[];
      for(const type of ['paste','drop','dragover','dragenter'])document.addEventListener(type,e=>{if((e.dataTransfer??e.clipboardData)?.files?.length) leaked.push(type)});
      window.attach=(target,type,idx,text='')=>{
        const data=new DataTransfer();
        if(text)data.setData('text/plain',text);
        data.items.add(inputFiles[idx]);
        const node=document.querySelector(target);
        const opts={bubbles:true,cancelable:true};
        node.dispatchEvent(type==='paste'?new ClipboardEvent('paste',{...opts,clipboardData:data}):new DragEvent(type,{...opts,dataTransfer:data}));
      };
    }''',[b64encode(path.read_bytes()).decode('ascii') for path in images])
    expect(editor).to_be_visible()
    page.evaluate("attach('.input-box textarea','paste',0)")
    expect(page.locator('.draft-media img')).to_have_count(1)
    expect(button('Send message')).to_be_enabled()
    button('Preview image img1.png').click()
    expect(page.locator('dialog.image-lightbox img')).to_be_visible()
    page.keyboard.press('Escape')
    button('Code').click()
    expect(page.locator('.draft-media')).to_have_count(0)
    editor.fill('AB')
    editor.evaluate('e=>e.setSelectionRange(1,1)')
    page.evaluate("attach('.input-box textarea','paste',0,' caption ')")
    expect(editor).to_have_value('A caption B')
    page.evaluate("attach('.input-box','dragenter',1);attach('.input-box','dragover',1)")
    expect(page.locator('.file-drop')).to_be_visible()
    page.evaluate("attach('.input-box','drop',1)")
    expect(page.locator('.file-drop')).to_have_count(0)
    expect(page.locator('.draft-media img')).to_have_count(2)
    assert page.locator('.draft-filename').all_text_contents()==['img1.png','img2.png']
    assert page.locator('.draft-media img').evaluate_all('els=>els.every(e=>getComputedStyle(e).objectFit==="contain" && e.clientHeight>10)')
    assert page.evaluate('leaked')==[]
    assert page.evaluate('fixture.events')==[]
    button('Account menu').click()
    item('Language').click()
    page.locator('[data-language="zh"]').click()
    button('本地计算机').click()
    capture('computer')
    item('远程桌面 3389').click()
    expect(page.get_by_label('端口',exact=True)).to_have_value('3389')
    page.get_by_label('主机名或 IP 地址',exact=True).fill('desktop.example.org')
    expect(page.locator('.machine-line')).to_contain_text('desktop.example.org:3389')
    assert page.locator('.machine-dialog a').get_attribute('download').endswith('.rdp')
    capture('rdp')
    button('连接').click()
    expect(page.locator('.machine-dialog')).to_have_count(0)
    assert page.evaluate('fixture.events.at(-1).at(-1)')=='mstsc.exe /v:desktop.example.org:3389 /prompt\r'
    button('本地计算机').click()
    item('SSH').click()
    expect(page.get_by_label('端口',exact=True)).to_have_value('22')
    page.get_by_label('主机名或 IP 地址',exact=True).fill('bad name')
    expect(button('连接')).to_be_disabled()
    page.get_by_label('主机名或 IP 地址',exact=True).fill('server.example.org')
    page.get_by_label('用户名',exact=True).fill('tester')
    button('连接').click()
    expect(page.locator('.dsh-claude')).to_be_hidden()
    assert page.evaluate('fixture.events.at(-1).at(-1)')=='ssh -p 22 tester@server.example.org\r'
    button('Claude Desktop').click()
    expect(editor).to_have_value('A caption B')
    print('PASS clipboard, drop, single-consumer events, draft isolation, preview, local, SSH and RDP terminal handoff')
    editor.fill('请查看这两张截图和附带的文档。')
    page.locator('input[type=file]').set_input_files([{'name':'说明.pdf','mimeType':'application/pdf','buffer':b'%PDF-1.4\n%%EOF'}])
    expect(page.locator('.draft-media .media-file')).to_contain_text('说明.pdf')
    capture('draft')
    page.evaluate("fixture.hang='说明.pdf'")
    button('发送消息').click()
    expect(page.locator('.upload-status')).to_contain_text('3/3')
    expect(page.locator('.upload-status')).to_contain_text('%')
    capture('upload')
    button('取消上传').click()
    expect(editor).to_be_editable()
    expect(page.locator('.draft-tile')).to_have_count(3)
    assert page.evaluate("fixture.events.filter(e=>e[0]==='send').length")==0
    page.evaluate("fixture.hang=null;fixture.rejectFile='说明.pdf'")
    button('重试').click()
    expect(page.get_by_role('alert')).to_contain_text('file rejected')
    expect(page.get_by_role('alert')).to_contain_text('说明.pdf')
    expect(editor).to_have_value('请查看这两张截图和附带的文档。')
    page.evaluate('fixture.rejectFile=null;fixture.delayEcho=true')
    button('重试').click()
    expect(page.locator('.thread .message-media img')).to_have_count(2)
    expect(page.locator('.draft-tile')).to_have_count(0)
    expect(page.locator('.thread .media-file')).to_contain_text('说明.pdf')
    assert page.evaluate("fixture.events.filter(e=>e[0]==='create').length")==1
    page.evaluate('fixture.delayEcho=false;fixture.commit()')
    expect(page.locator('.thread .message-media img')).to_have_count(2)
    expect(page.locator('.thread .user')).to_contain_text('请查看这两张截图')
    page.wait_for_function('''()=>Array.from(document.querySelectorAll('.message-media img')).map(img=>img.naturalWidth).join(',')==='167,811' ''')
    capture('history')
    button('对话').click()
    expect(page.locator('.draft-media img')).to_have_count(1)
    expect(editor).to_have_value('')
    button('发送消息').click()
    expect(page.locator('.thread .user .message-media img')).to_have_count(1)
    expect(page.locator('.thread .user p')).to_have_count(0)
    page.evaluate('fixture.imageFail=true')
    button('代码').click()
    expect(page.locator('.message-media .media-failure')).to_have_count(2)
    button('重试 img1.png').click()
    expect(page.locator('.thread .message-media img')).to_have_count(1)
    page.evaluate('fixture.imageFail=false')
    button('对话').click()
    button('代码').click()
    expect(page.locator('.thread .message-media img')).to_have_count(2)
    button('预览图片 img2.png').click()
    expect(page.locator('dialog.image-lightbox img')).to_be_visible()
    page.keyboard.press('Escape')
    print('PASS cancellation, mixed refusal, reuse of new session, early receipt, image-only chat, history reload, retry and original dimensions')
    names=['中文.txt','data.csv','data.json','data.zip','文档.docx','表格.xlsx','演示.pptx','example.py','scan.tiff','empty.txt','archive.bin']
    page.locator('input[type=file]').set_input_files([{'name':n,'mimeType':'application/octet-stream','buffer':b'' if n=='empty.txt' else b'sample file'} for n in names])
    expect(page.locator('.draft-tile')).to_have_count(len(names))
    button('发送消息').click()
    expect(page.locator('.draft-tile')).to_have_count(0)
    expect(page.locator('.thread .user').last.locator('.media-file')).to_have_count(len(names))
    assert page.evaluate("fixture.events.filter(e=>e[0]==='upload').slice(-11).map(e=>e[2])")==names
    page.evaluate('fixture.limits.set({maxImagesPerMessage:1})')
    page.locator('input[type=file]').set_input_files(images)
    expect(page.get_by_role('alert')).to_contain_text('图片数量')
    expect(page.locator('.draft-tile')).to_have_count(0)
    page.evaluate('fixture.limits.set(undefined)')
    page.locator('input[type=file]').set_input_files({'name':'invalid.png','mimeType':'image/png','buffer':b'bad'})
    expect(page.locator('.media-failure')).to_be_visible()
    button('发送消息').click()
    expect(page.get_by_role('alert')).to_contain_text('invalid.png')
    expect(editor).to_be_editable()
    button('移除附件 invalid.png').click()
    page.set_viewport_size({'width':375,'height':667})
    page.locator('input[type=file]').set_input_files(images)
    expect(page.locator('.draft-media img')).to_have_count(2)
    expect(button('本地计算机')).to_be_visible()
    assert page.locator('.composer').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    page.emulate_media(reduced_motion='reduce')
    assert page.locator('.draft-media').evaluate('e=>e.getAnimations({subtree:true}).length')==0
    button('移除附件 img1.png').click()
    expect(page.locator('.draft-media img')).to_have_count(1)
    assert not errors,errors
    assert page.evaluate('fixture.unmount()')==0
    print('PASS 11 ordinary file cards and dispatch, image limits, invalid/empty files, narrow screen, reduced motion and cleanup')


if __name__=='__main__':
    sources=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT.parent/'img'
    with sync_playwright() as p:
        edge=Path(os.environ['ProgramFiles(x86)'])/'Microsoft/Edge/Application/msedge.exe'
        browser=p.chromium.launch(headless=True,executable_path=str(edge) if edge.exists() else None)
        try:
            test_files(browser.new_page(viewport={'width':1198,'height':794}),sources)
        finally:
            browser.close()
