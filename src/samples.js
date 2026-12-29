/* Embedded originals for the interactive demo and calibration. */
async function samplePDF(which){
  const {PDFDocument,StandardFonts,rgb}=PDFLib;
  const doc=await PDFDocument.create(),heavy=await doc.embedFont(StandardFonts.HelveticaBold),regular=await doc.embedFont(StandardFonts.Helvetica);
  const K=n=>rgb(n,n,n),blue=rgb(.105,.27,.85),cyan=rgb(.04,.77,.77),gold=rgb(1,.71,.21);
  const cal=which!=='example',W=595.28,H=841.89;
  doc.catalog.getOrCreateViewerPreferences().setPrintScaling('None');
  doc.setTitle(cal?'FenYin / Paper path':'Field notes / Motion');
  for(let i=1;i<=(cal?(which==='both'?4:2):8);i++){
    const p=doc.addPage([W,H]);
    const rect=(x,y,width,height,color)=>p.drawRectangle({x,y,width,height,color});
    const t=(text,x,y,size,color=K(.1),bold=false)=>p.drawText(String(text),{font:bold?heavy:regular,x,y,size,color});
    const circle=(x,y,size,color)=>p.drawCircle({x,y,size,color});
    if(cal){
      rect(42,H-93,W-84,2,K(.1));
      p.drawSvgPath("M0 0 L17 28 H-17 Z",{x:W/2,y:H-38,color:K(.12)});
      t('TOP',W/2-14,H-84,13,K(.1),true);
      t('FENYIN    /    PAPER PATH',43,694,14,K(.3),true);
      t(i,32,396,260,K(.04),true);t(which==='both'?'DUPLEX':'SIMPLEX',45,342,32,K(.15),true);
      t('Print at 100%    /    Keep the original order    /    Do not skip blank pages',46,293,12);
      [50,545].forEach(x=>[53,238].forEach(y=>{rect(x-9,y,18,.6,K(0));rect(x,y-9,.6,18,K(0))}));
      rect(156,143,283.465,1,K(.14));for(let j=0;j<=10;j++)rect(156+28.3465*j,143,.6,8,K(0));
      t('100 mm',276,119,11);continue;
    }
    if(i===8)continue;
    if(i===1){
      rect(0,0,W,H,blue);
      t('FIELD NOTES     /     01',46,762,15,K(1),true);
      t('Motion',40,590,103,K(1),true);
      t('A study in shape and colour',48,530,23,K(1));
      for(let j=0;j<9;j++)circle(68+j*58,80+j*j*3,146-j*9,[cyan,K(1),gold][j%3]);
      continue;
    }
    const names=['','','Contents','Volume','Spectrum','Observations','Distribution','Appendix'];
    const special=i===4;
    if(special)rect(0,0,W,H,rgb(.91,.955,1));
    t('FIELD NOTES      /      MOTION',44,786,11,K(.3),true); t('0'+i,532,785,11,K(.25),true);
    rect(44,767,506,1.4,K(.15)); t(names[i],42,687,50,K(.09),true);
    const copy=(y,n,width=493)=>{
      for(let j=0;j<n;j++)rect(45,y-j*15,width*((j%5===4)?.54:1-.018*(j*7%6)),5,K(.32));
    };
    if(i===2){
      for(let j=0;j<5;j++){rect(46,536-j*102,503,.8,K(.62));t('0'+(j+3),46,557-j*102,16,K(.28));t(names[j+3],143,557-j*102,27,K(.08),true);}
    }else if(special){
      for(let j=0;j<4;j++)for(let k=0;k<4;k++)circle(105+j*129,157+k*129,54,[blue,cyan,gold,K(.14)][(j+k*3)%4]);
    }else if(i===6){
      const cv=new OffscreenCanvas(1000,520),ctx=cv.getContext('2d');
      ctx.fillStyle='#eff4ff';ctx.fillRect(0,0,1000,520);
      for(let j=0;j<12;j++){ctx.fillStyle=['#1647d9','#05ad9f','#ffab26'][j%3];ctx.fillRect(58+j*75,460,50,-(100+(j*112)%284));}
      const img=await doc.embedPng(await (await cv.convertToBlob()).arrayBuffer());
      p.drawImage(img,{x:45,y:371,width:505,height:263});
      t('02    /    OBSERVATIONS',45,302,13,K(.15),true);copy(264,10);
    }else if(i===3||i===5){
      copy(630,5);
      const bars=[95,120,180,153,210,132,173,209,130,148,92,136];
      bars.forEach((b,j)=>rect(47+42*j,290,30,b,i===3?[cyan,blue,gold][j%3]:K(.16+j%3*.23)));
      rect(43,285,507,1,K(.2));copy(223,9);
    }else{
      for(let j=0;j<11;j++){if(!(j%2))rect(44,595-j*42,506,42,K(.93)); t('A'+(j+1),55,609-j*42,13,K(.2),true);for(let k=0;k<4;k++)t(((k+3)*(j+4)*.752).toFixed(2),155+k*106,609-j*42,13)}
    }
    rect(44,65,506,1,K(.45));t('PRINT SERIES    /    DEMONSTRATION',45,40,9,K(.32),true);
  }
  return await doc.save();
}
