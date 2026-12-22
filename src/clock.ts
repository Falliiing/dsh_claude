import {createContext,useContext,useEffect,useState} from 'react';

// All visible tools and jobs share one second tick. The desktop host may
// hide just the skin, or the entire document may be in the background.
export const SurfaceActive = createContext(true);
const listeners = new Set<(now:number)=>void>();
let timer:ReturnType<typeof setInterval>|undefined;
function tick() {
  const now=Date.now();
  for(const update of listeners)update(now);
}

export function useClock(enabled=true) {
  const visible=useContext(SurfaceActive);
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(!visible || !enabled)return;
    listeners.add(setNow);
    setNow(Date.now());
    if(listeners.size===1)timer=setInterval(tick,1000);
    return ()=>{
      listeners.delete(setNow);
      if(!listeners.size){clearInterval(timer);timer=undefined;}
    };
  },[visible,enabled]);
  return now;
}
