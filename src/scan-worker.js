'use strict';
// The editor owns a dedicated worker. Transfer the current page once, then
// send just the rectangles for each completed gesture.
let current = null;
onmessage = ({data:m})=>{
  try{
    if(m.edit){
      if(m.raster)current={raster:m.raster,opts:m.opts};
      const result=PrintManual.validate(current.raster,m.rects,current.opts);
      postMessage({result,revision:m.revision});
      return;
    }
    const result=PrintRegions.analyze(m.raster,m.opts);
    if(m.opts.savedRects?.length){
      result.custom={rects:m.opts.savedRects,...(m.opts.uncertain
        ?{ok:false,error:'无法确认打印批注的范围，请恢复自动识别或指定整页打印。'}
        :PrintManual.validate(m.raster,m.opts.savedRects,m.opts))};
    }
    postMessage({result});
  }catch(err){postMessage({error:String(err.message||err),revision:m.revision})}
};
