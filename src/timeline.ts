import type {TimelineEntry} from './activity';

export type Anchor={key:string;index:number};
export const entryKey=(e:TimelineEntry)=>e.kind==='message'?e.message.key:e.key;

// New stream text usually leaves the reader's first row at the same index.
// Older pages may be prepended, so always confirm the key before using it.
export function anchorIndex(entries:TimelineEntry[],anchor:Anchor) {
  const row=entries[anchor.index];
  if(row && entryKey(row)===anchor.key)return anchor.index;
  return Math.max(0,entries.findIndex(entry=>entryKey(entry)===anchor.key));
}

function searchable(entry:TimelineEntry) {
  if(entry.kind==='message')return entry.message.content;
  if(entry.kind==='actions')return entry.actions.map(a=>[a.detail,a.command,a.tool,...a.paths].join(' ')).join('\n');
  return entry.kind==='thought'?'Thought process':'';
}

// A published entry is immutable. Cache one boolean per entry for the active
// query only, without retaining text, removed rows or earlier searches.
export function createTimelineSearch(needle:string) {
  const matches=new WeakMap<TimelineEntry,boolean>();
  return (entries:TimelineEntry[])=>{
    const hits:number[]=[];
    if(!needle)return hits;
    for(let i=0;i<entries.length;i++){
      const entry=entries[i];
      let hit=matches.get(entry);
      if(hit===undefined){
        hit=searchable(entry).toLocaleLowerCase().includes(needle);
        matches.set(entry,hit);
      }
      if(hit)hits.push(i);
    }
    return hits;
  };
}
