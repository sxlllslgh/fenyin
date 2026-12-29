/* PDF.js preview only. A press profile can display pure K ink with a slight
 * tint. Neutralize just that case for the detector, without relaxing the RGB
 * threshold for genuinely coloured hairlines or modifying any output stream. */
;(()=>{
  const kOnly=(src,i)=>src[i]===0&&src[i+1]===0&&src[i+2]===0;
  const neutral=(dest,p,white)=>{
    const g=white?255:Math.min(254,Math.round(.2126*dest[p]+.7152*dest[p+1]+.0722*dest[p+2]));
    dest[p]=dest[p+1]=dest[p+2]=g;
  };
  for(const type of [CmykICCBasedCS,DeviceCmykCS]){
    const proto=type.prototype;
    const item=proto.getRgbItem,hex=proto.getRgbHex,buffer=proto.getRgbBuffer;
    proto.getRgbItem=function(src,i,dest,p){
      item.call(this,src,i,dest,p);
      if(kOnly(src,i))neutral(dest,p,src[i+3]===0);
    };
    proto.getRgbHex=function(src,i){
      if(kOnly(src,i))return ColorSpace.prototype.getRgbHex.call(this,src,i);
      return hex.call(this,src,i);
    };
    proto.getRgbBuffer=function(src,i,count,dest,p,bits,alpha){
      buffer.call(this,src,i,count,dest,p,bits,alpha);
      for(let q=0;q<count;q++,i+=4,p+=3+alpha){
        if(kOnly(src,i))neutral(dest,p,src[i+3]===0);
      }
    };
  }
})();
