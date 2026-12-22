import { createElement, Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Token, MarkedToken } from 'marked';
import { createMarkdownRenderer } from '../markdown';
import { CheckIcon, CopyIcon, CaretRightIcon } from '@phosphor-icons/react';
import { IconButton } from './Controls';
import type { Thought } from '../thought';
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
function content(tokens:Token[], t:Translate, depth=0, offset=0):ReactNode[] {
  if (depth>32) return [tokens.map(token=>token.raw).join('')];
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
  return tokens.map((token,i)=>{
    const node=render(token as MarkedToken);
    return node==null || typeof node==='string' ? node : <Fragment key={offset+i}>{node}</Fragment>;
  });
}

// Show the first text, replacements and the final answer immediately. For
// long appends, one timer presents the latest snapshot instead of re-lexing
// every delta. Its deadline never moves as more tokens arrive.
function useStreamText(text:string,live:boolean) {
  const [shown,setShown]=useState<string>();
  const latest=useRef(text);
  const batch=live && text.length>=4096;
  const append=batch && shown!==undefined && text.startsWith(shown);
  const waiting=append && shown!==text;
  const interval=text.length>=24000?64:32;
  useLayoutEffect(()=>{
    latest.current=text;
    if(batch && !append)setShown(text);
    else if(!batch && shown!==undefined)setShown(undefined);
  },[text,batch,append,shown]);
  useEffect(()=>{
    if(!waiting)return;
    const timer=setTimeout(()=>setShown(latest.current),interval);
    return ()=>clearTimeout(timer);
  },[waiting,shown,interval]);
  return append ? shown : text;
}

export const Markdown = memo(function Markdown({text,t,streaming,live=streaming}:{text:string;t:Translate;streaming:boolean;live?:boolean}) {
  const visible=useStreamText(text,live);
  const render=useMemo(()=>createMarkdownRenderer(live,(tokens,offset)=>content(tokens,t,0,offset)),[t,live]);
  const result=useMemo(()=>{
    try {return render(visible);}
    catch {return <span style={{whiteSpace:'pre-wrap'}}>{visible}</span>;}
  },[render,visible]);
  return <div className="md-body" data-streaming={streaming}>{result}</div>;
});

export function LiveStatus({phase,label}:{phase:Phase;label:string}) {
  return <span className="live-status" role="status" aria-live="polite" aria-atomic="true" data-phase={phase}>
    <span className="live-dots" aria-hidden><i/><i/><i/></span>
    <span className="live-caption">{label}</span>
  </span>;
}

export const ThoughtProcess=memo(function ThoughtProcess({thought,t,expanded}:{thought:Thought;t:Translate;expanded:boolean}) {
  const [choice,setChoice]=useState<boolean>();
  const open=choice??expanded;
  const id=useId();
  return <section className="thought-process" data-live={thought.running}>
    <button className="trace-summary" type="button" aria-expanded={open} aria-controls={id} onClick={()=>setChoice(!open)}>
      {thought.running?<LiveStatus phase="progressThinking" label="Thinking"/>:<span>Thought process</span>}
      <CaretRightIcon className="disclosure" size={11}/>
    </button>
    <div className="thought-body" hidden={!open} id={id}>
      {open && <Markdown text={thought.body} t={t} streaming={false} live={thought.running}/>}
    </div>
  </section>;
});
