import { createElement, Fragment, memo, useState, type ReactNode } from 'react';
import { marked, type Token, type MarkedToken } from 'marked';
import { CheckIcon, CopyIcon, TerminalWindowIcon } from '@phosphor-icons/react';
import { ClaudeMark, IconButton } from './Controls';
import type { Translate } from '../locale';
import type { Phase } from '../session';

function CodeBlock({ text, language, t }: {text:string; language?:string; t:Translate}) {
  const [state,setState] = useState<'copy'|'copied'|'failed'>('copy');
  return <div className="md-code">
    <div className="md-code-title"><span>{language?.split(/\s/)[0] || t('code')}</span>
      <IconButton icon={state==='copied'? CheckIcon:CopyIcon} label={t(state)} size={15} onClick={async()=>{
        try { await navigator.clipboard.writeText(text); setState('copied'); } catch { setState('failed'); }
      }}/></div>
    <pre><code>{text}</code></pre>
  </div>;
}

// Render the parser's tokens as React children. Raw HTML remains inert text,
// and a model response never loads an external image automatically.
function content(tokens:Token[], t:Translate, depth=0):ReactNode {
  if (depth>32) return tokens.map(token=>token.raw).join('');
  const children = (nodes:Token[]) => content(nodes,t,depth+1);
  function render(token:MarkedToken):ReactNode {
    switch (token.type) {
      case 'space': case 'def': return null;
      case 'text': return token.tokens ? children(token.tokens) : token.text;
      case 'html': case 'escape': return token.text;
      case 'paragraph': return <p>{children(token.tokens)}</p>;
      case 'heading': return createElement(`h${Math.min(6,token.depth+1)}`,null,children(token.tokens));
      case 'strong': return <strong>{children(token.tokens)}</strong>;
      case 'em': return <em>{children(token.tokens)}</em>;
      case 'del': return <del>{children(token.tokens)}</del>;
      case 'br': return <br/>;
      case 'hr': return <hr/>;
      case 'code': return <CodeBlock text={token.text} language={token.lang} t={t}/>;
      case 'codespan': return <code>{token.text}</code>;
      case 'blockquote': return <blockquote>{children(token.tokens)}</blockquote>;
      case 'checkbox': return <input type="checkbox" checked={token.checked} disabled readOnly/>;
      case 'list_item': return <li>{children(token.tokens)}</li>;
      case 'list': return token.ordered ? <ol start={token.start || 1}>{children(token.items)}</ol> : <ul>{children(token.items)}</ul>;
      case 'link': case 'image': {
        const label = children(token.tokens) || token.text || token.href;
        return /^https?:\/\//i.test(token.href) ? <a href={token.href} target="_blank" rel="noopener noreferrer" title={token.title || token.href}>{label}</a> : label;
      }
      case 'table': return <div className="md-table"><table><thead><tr>{token.header.map((c,i)=><th key={i} style={{textAlign:c.align || 'left'}}>{children(c.tokens)}</th>)}</tr></thead>
        <tbody>{token.rows.map((row,i)=><tr key={i}>{row.map((c,j)=><td key={j} style={{textAlign:c.align || 'left'}}>{children(c.tokens)}</td>)}</tr>)}</tbody></table></div>;
    }
  }
  return tokens.map((token,i)=><Fragment key={i}>{render(token as MarkedToken)}</Fragment>);
}

export const Markdown = memo(function Markdown({text,t,streaming}:{text:string;t:Translate;streaming:boolean}) {
  let result:ReactNode;
  try { result = content(marked.lexer(text,{gfm:true,breaks:true}),t); }
  catch { result = <span style={{whiteSpace:'pre-wrap'}}>{text}</span>; }
  return <div className="md-body" data-streaming={streaming}>{result}</div>;
});

export function LiveStatus({phase, tools, t}:{phase:Phase;tools:string[];t:Translate}) {
  const tool = phase==='progressTool' || phase==='progressPreparing';
  return <div className="live-status" role="status" aria-live="polite" aria-atomic="true" data-phase={phase}>
    <span className="live-emblem" aria-hidden>{tool ? <TerminalWindowIcon size={19}/> : <ClaudeMark size={19}/>}</span>
    <span className="live-caption" key={phase}>{t(phase)}</span>
    {tool && !!tools.length && <span className="live-tool truncate" title={tools.join(', ')}>{tools.join(' · ')}</span>}
    <span className="live-dots" aria-hidden><i/><i/><i/></span>
  </div>;
}
