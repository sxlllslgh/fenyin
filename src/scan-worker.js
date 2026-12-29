'use strict';
onmessage = ({data:m})=>{
  try{
    const result=PrintRegions.analyze(m.raster,m.opts);
    postMessage({result});
  }catch(err){postMessage({error:String(err.message||err)})}
};
