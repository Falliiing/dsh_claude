import {marked,type Token} from 'marked';

// Always lex the whole document. A new line can extend a list, turn prose
// into a table or heading, or close a code fence. Only reuse rendered blocks
// from the unchanged prefix, never the parser's inline token trees.
export function createMarkdownRenderer<T>(live:boolean,render:(tokens:Token[],offset:number)=>T[]) {
  let last:{text:string;blocks:{type:string;raw:string}[];nodes:T[]}|undefined;
  return (text:string):T[]=>{
    const tokens=marked.lexer(text,{gfm:true,breaks:true});
    // A late reference definition can change an earlier link with identical raw text.
    if(!live || Object.keys(tokens.links).length){
      last=undefined;
      return render(tokens,0);
    }
    let prefix=0;
    if(last && text.startsWith(last.text)){
      while(prefix<last.blocks.length && prefix<tokens.length){
        const a=last.blocks[prefix],b=tokens[prefix];
        if(a.type!==b.type || a.raw!==b.raw)break;
        prefix++;
      }
    }
    const nodes=prefix && last ? last.nodes.slice(0,prefix).concat(render(tokens.slice(prefix),prefix)) : render(tokens,0);
    last={text,blocks:tokens.map(({type,raw})=>({type,raw})),nodes};
    return nodes;
  };
}
