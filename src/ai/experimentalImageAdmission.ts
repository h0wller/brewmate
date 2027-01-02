/** Engineering budget for the optional local OCR pilot, not an iPhone memory
 * specification. Inspect bounded format headers before experimental decoding or preparing the selected crop.
 * Header admission is not a full decoder validator or a peak-RAM guarantee. */
export const MAX_OCR_BYTES = 16 * 1024 * 1024
export const MAX_OCR_HEADER_BYTES = 1024 * 1024
const MAX_SIDE = 6000, MAX_PIXELS = 16_000_000
type Decision = {ok:true;width:number;height:number;format:'jpeg'|'png'} |
  {ok:false;reason:'bytes'|'dimensions'|'unsupported'|'invalid'}
const invalid: Decision={ok:false,reason:'invalid'}
function dimensions(width:number,height:number,format:'jpeg'|'png'):Decision {
  if(!width||!height)return invalid
  if(width>MAX_SIDE||height>MAX_SIDE||width*height>MAX_PIXELS)return {ok:false,reason:'dimensions'}
  return {ok:true,width,height,format}
}
function jpeg(bytes:Uint8Array,total:number):Decision {
  let pos=2
  let size:Decision|undefined
  const u16=(i:number)=>bytes[i]*256+bytes[i+1]
  while(pos+1<bytes.length){
    if(bytes[pos++]!==0xff)return invalid
    while(bytes[pos]===0xff)pos++
    const marker=bytes[pos++]
    // A JPEG image must declare exactly one supported frame before its first scan.
    if(marker===0xda) {
      if(pos+2>bytes.length||u16(pos)<6||pos+u16(pos)>bytes.length||pos+u16(pos)>total)return invalid
      return size??invalid
    }
    if(marker===0x00||marker===0xd8||marker===0xd9||marker===0x01||marker>=0xd0&&marker<=0xd7||pos+2>bytes.length)return invalid
    const length=u16(pos)
    if(length<2||pos+length>bytes.length||pos+length>total)return invalid
    // SOF markers other than Huffman table/extension/arithmetic table.
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
      if(size||![0xc0,0xc2].includes(marker)||length<8||bytes[pos+2]!==8)return {ok:false,reason:'unsupported'}
      const channels=bytes[pos+7]
      if((channels!==1&&channels!==3)||length!==8+channels*3)return invalid
      size=dimensions(u16(pos+5),u16(pos+3),'jpeg')
      if(!size.ok)return size
    }
    if(marker===0xdc)return invalid // DNL: deferred or changed line count is not admitted.
    pos+=length
  }
  return invalid
}
function png(bytes:Uint8Array,total:number):Decision {
  if(bytes.length<33)return invalid
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const type=(i:number)=>String.fromCharCode(...bytes.subarray(i,i+4))
  if(v.getUint32(8)!==13||type(12)!=='IHDR')return invalid
  const size=dimensions(v.getUint32(16),v.getUint32(20),'png')
  if(!size.ok)return size
  // Only static PNG admission. APNG acTL must precede IDAT; do not decode
  // potentially unbounded animated frames or walk metadata beyond the budget.
  let pos=33
  while(pos+8<=bytes.length) {
    const length=v.getUint32(pos), kind=type(pos+4), end=pos+12+length
    if(end>total)return invalid
    if(kind==='acTL'||kind==='fcTL'||kind==='fdAT')return {ok:false,reason:'unsupported'}
    if(kind==='IDAT')return size
    if(kind==='IHDR'||kind==='IEND'||end>bytes.length)return invalid
    pos=end
  }
  return invalid
}
export async function inspectExperimentalImage(file:Pick<File,'size'|'slice'>):Promise<Decision> {
  if(!Number.isSafeInteger(file.size)||file.size<=0)return invalid
  if(file.size>MAX_OCR_BYTES)return {ok:false,reason:'bytes'}
  try {
    const bytes=new Uint8Array(await file.slice(0,MAX_OCR_HEADER_BYTES).arrayBuffer())
    if(bytes[0]===0xff&&bytes[1]===0xd8)return jpeg(bytes,file.size)
    if([137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return png(bytes,file.size)
    return {ok:false,reason:'unsupported'}
  } catch {return invalid}
}
