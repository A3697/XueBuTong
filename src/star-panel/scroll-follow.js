(function(root){
 'use strict';
 function attach({scroll,rows,limit,target,onChange}){
  let enabled=true,until=0,pointer=false,timer=0,frame=0,measureFrame=0,disposed=false;
  const visible=()=>scroll.isConnected&&scroll.checkVisibility?.({contentVisibilityAuto:true})!==false;
  const wanted=items=>target?.()||items.findLast(row=>row.getClientRects().length);
  function align(){
   if(!enabled||disposed||Date.now()<until||pointer||!visible()||!scroll.clientHeight)return;
   if(!target){scroll.scrollTop=scroll.scrollHeight;return;}
   const row=target()||wanted(Array.from(rows()));if(!row)return;
   const box=scroll.getBoundingClientRect(),rect=row.getBoundingClientRect();
   if(rect.top<box.top+4||rect.bottom>box.bottom-4)scroll.scrollTop+=rect.top-box.top-Math.max(0,(scroll.clientHeight-rect.height)/2);
  }
  function update(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;align();});}
  function set(value){enabled=!!value;until=0;onChange?.(enabled);if(enabled)update();}
  function measure(){
   if(!enabled||disposed||(!pointer&&Date.now()>until)||!visible())return;
   const items=Array.from(rows()),row=wanted(items),idx=items.indexOf(row);if(idx<0)return;
   const box=scroll.getBoundingClientRect(),rect=row.getBoundingClientRect();if(!rect.height)return;
   const direction=rect.top>=box.bottom?-1:rect.bottom<=box.top?1:0;if(!direction)return;
   // Only the nearest `limit` rendered rows can decide whether follow should
   // stop. Reading every row on every wheel/scroll event caused needless layout.
   let distance=0;
   for(let i=idx+direction;i>=0&&i<items.length;i+=direction){
    const candidate=items[i].getBoundingClientRect();if(!candidate.height)continue;
    if(candidate.bottom>box.top&&candidate.top<box.bottom)return;
    if(++distance>=limit){set(false);return;}
   }
  }
  function requestMeasure(){if(measureFrame||disposed)return;measureFrame=requestAnimationFrame(()=>{measureFrame=0;measure();});}
  function gesture(){until=Date.now()+1400;clearTimeout(timer);timer=setTimeout(update,1450);requestMeasure();}
  function wheel(e){if(!e.ctrlKey)gesture();}
  function key(e){if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key))gesture();}
  function down(){pointer=true;gesture();}
  function up(){if(pointer){pointer=false;gesture();}}
  scroll.addEventListener('wheel',wheel,{passive:true});scroll.addEventListener('keydown',key);
  scroll.addEventListener('pointerdown',down);scroll.addEventListener('scroll',requestMeasure,{passive:true});window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
  onChange?.(true);
  return {set,update,get enabled(){return enabled;},get reviewing(){return pointer||Date.now()<until;},dispose(){disposed=true;clearTimeout(timer);cancelAnimationFrame(frame);cancelAnimationFrame(measureFrame);scroll.removeEventListener('wheel',wheel);scroll.removeEventListener('keydown',key);scroll.removeEventListener('pointerdown',down);scroll.removeEventListener('scroll',requestMeasure);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);}};
 }
 root.FusionScrollFollow={attach};
})(globalThis);
