'use strict';
// pdf-lib's pinned parser calls slice() on the input for each stream. Give it
// read-only views backed by the existing buffer, without a second image copy.
class InputBytes extends Uint8Array {
  static get [Symbol.species](){return Uint8Array}
  slice(start,end){return this.subarray(start,end)}
}
onmessage=async({data:m})=>{
  try{
    if(m.sample){
      const bytes=await samplePDF(m.sample);
      postMessage({file:new Blob([bytes],{type:'application/pdf'})});return;
    }
    const session=await PrintExport.open(new InputBytes(await m.source.arrayBuffer()));
    if(session.count!==m.infos.length)throw Error('两种 PDF 解析器识别的页数不一致。为防止错页，已停止导出。');
    const zip=m.single?null:new PrintArchive();
    if(zip){
      zip.put('00-打印说明.txt',m.guide);
      zip.put('00-页序核对.csv',m.list);
    }
    let prior=0,goal=m.jobs.reduce((s,p)=>s+p.pages.length,0),last=0;
    for(const job of m.jobs){
      const progress=done=>{
        if(performance.now()-last>80||!done){
          last=performance.now();
          postMessage({progress:(prior+done)/goal,label:job.name});
        }
      };
      progress(0);
      const data=await session.make(job,m.infos,progress);
      if(m.single){postMessage({file:new Blob([data],{type:'application/pdf'})});return}
      zip.put(job.name,data);
      prior+=job.pages.length;
    }
    postMessage({file:zip.finish()});
  }catch(err){postMessage({error:String(err.message||err)})}
};
