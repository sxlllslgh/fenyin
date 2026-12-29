/* STORE only. Immutable Blob parts allow browsers to spill completed PDFs to disk.
 * ZIP64 offsets are emitted only where the regular ZIP fields are too small. */
class PrintArchive {
  constructor(){this.files=[];this.parts=[];this.size=0;}
  static table=Uint32Array.from({length:256},(_,i)=>{let v=i;for(let n=0;n<8;n++)v=(v>>>1)^((v&1)?0xedb88320:0);return v>>>0});
  static header(...fields){
    const buf=new Uint8Array(fields.reduce((n,[len])=>n+len,0)), view=new DataView(buf.buffer);
    let at=0;
    for(const [len,x] of fields){
      if(len===8)view.setBigUint64(at,BigInt(x),true);
      else if(len===4)view.setUint32(at,x,true);
      else view.setUint16(at,x,true);
      at+=len;
    }return buf;
  }
  put(filename,bytes){
    if(typeof bytes==='string')bytes=new TextEncoder().encode('\uFEFF'+bytes);
    const name=new TextEncoder().encode(filename),len=bytes.byteLength,at=this.size;
    if(len>=0xffffffff)throw Error('单个文件超过 4 GiB，请分批导出。');
    const today=new Date(),date=((today.getFullYear()-1980)<<9)|((today.getMonth()+1)<<5)|today.getDate();
    let crc=-1;
    const table=PrintArchive.table,h=PrintArchive.header;
    for(let i=0;i<len;i++)crc=(crc>>>8)^table[(crc^bytes[i])&255];
    const fields=[[2,at>=0xffffffff?45:20],[2,2048],[2,0],[2,0],[2,date],[4,~crc],[4,len],[4,len],[2,name.length]];
    const local=h([4,0x04034b50],...fields,[2,0]);
    this.parts.push(local,name,new Blob([bytes]));
    this.size+=local.length+name.length+len;
    const big=at>=0xffffffff;
    this.files.push(h([4,0x02014b50],[2,45],...fields,[2,big?12:0],[2,0],[2,0],[2,0],[4,0],[4,big?0xffffffff:at]),name,big?h([2,1],[2,8],[8,at]):new Uint8Array());
  }
  finish(){
    const n=this.files.length/3,directory=new Blob(this.files),at=this.size,h=PrintArchive.header,end=[];
    if(n>=65535||directory.size>=0xffffffff||at>=0xffffffff){
      end.push(h([4,0x06064b50],[8,44],[2,45],[2,45],[4,0],[4,0],[8,n],[8,n],[8,directory.size],[8,at]),
               h([4,0x07064b50],[4,0],[8,at+directory.size],[4,1]));
    }
    end.push(h([4,0x06054b50],[2,0],[2,0],[2,Math.min(n,65535)],[2,Math.min(n,65535)],[4,Math.min(directory.size,0xffffffff)],[4,Math.min(at,0xffffffff)],[2,0]));
    return new Blob([...this.parts,directory,...end],{type:'application/zip'});
  }
}
