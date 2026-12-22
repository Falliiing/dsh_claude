import { readFileSync } from 'node:fs';
import type { Context } from '@deepseek-ai/cordis';

type HeadScript = { kind: 'script'; placement: 'head'; text: string };

// The shell owns the lifetime of the boot screen. Its spinner disappears both
// when the app mounts and when the shell replaces it with a failure message.
const loading = '[data-dsh-boot]:has([data-dsh-boot-spinner])';
const mark = '[data-dsh-boot] [data-dsh-boot-spinner]';

function splashScript(svg: string): string {
  const css = `
    ${loading} { background: light-dark(#fff, #262624); }
    /* Keep the native status available to screen readers, out of the grid. */
    ${loading} > :has(> [data-dsh-boot-spinner]) > :not([data-dsh-boot-spinner]) {
      position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
    }
    ${mark} {
      position: relative; width: 36px; height: 36px; border: 0; border-radius: 0; animation: none;
      mask: url("data:image/svg+xml;base64,${svg}") center / contain no-repeat;
    }
    ${mark}::after { content: none; }
    ${mark}::before {
      content: ''; position: absolute; inset: -12%; border-radius: 50%; background: #d97757;
    }
    @media (forced-colors: active) {
      ${mark}::before { forced-color-adjust: none; background: CanvasText; }
    }`;
  // Reveal the uneven tips from the centre, without spinning or scaling the logo.
  const motion = `
    @media (prefers-reduced-motion: no-preference) {
      ${mark}::before { animation: dsh-claude-unfold 520ms cubic-bezier(.22,.8,.32,1) both; }
      @keyframes dsh-claude-unfold {
        from { transform: scale(.26); opacity: .45; }
        to { transform: scale(1); opacity: 1; }
      }
    }`;

  // This runs before the client bundle (and readPrefs). Only fixed values are
  // interpolated into CSS; a disabled desktop keeps the native startup screen.
  return `(() => {
    let prefs;
    try { prefs = JSON.parse(localStorage.getItem('dsh.claude.desktop.prefs.v2')); } catch {}
    if (prefs?.startup === false || !CSS.supports('selector(:has(*))') || !CSS.supports('mask-size', 'contain')) return;
    const scheme = prefs?.theme === 'dark' ? 'dark' : prefs?.theme === 'system' ? 'light dark' : 'light';
    const style = document.createElement('style');
    style.textContent = '${loading} { color-scheme: ' + scheme + '; }'
      + ${JSON.stringify(css)} + (prefs?.reduceMotion === true ? '' : ${JSON.stringify(motion)});
    document.head.append(style);
  })();`;
}

export function registerSplash(ctx: Context): void {
  ctx.inject?.(['webServer'], scope => {
    let text: string;
    try {
      text = splashScript(readFileSync(new URL('../../../src/claude.svg', import.meta.url), 'base64'));
    } catch {
      scope.logger('claude-code').warn('开屏图标不可用，保留 DSH 启动画面。');
      return;
    }
    // Desktop awaits external bootstrap scripts in order. Style the existing
    // loading state before that wait, not in the later React overlay.
    scope.on('webserver/index-inject', (table: HeadScript[], peer?: { principal?: { kind: string } }) => {
      if (peer?.principal?.kind === 'owner') table.push({ kind: 'script', placement: 'head', text });
    }, { prepend: true });
  });
}
