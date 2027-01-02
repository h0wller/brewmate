import { expect, type Locator } from '@playwright/test'

// Synthetic post-recognition boxes, not an optical accuracy measurement.
export const paddleRuntimeRoute='**/local-ocr/paddle-rd-v4/runtime.js*'
export function paddleFixture(transcripts: string[], delayMs=0) {
  return `let reads=0;export async function scan() {
    if(${delayMs})await new Promise(r=>setTimeout(r,${delayMs}));
    const inputs=${JSON.stringify(transcripts)};
    const rows=inputs[Math.min(reads++,inputs.length-1)].split('\\n').filter(Boolean);
    return {image:{width:1000,height:Math.max(500,100+rows.length*70)},items:rows.map((text,i)=>{
      const y=40+i*70;return {text,score:.99,poly:[[30,y],[960,y],[960,y+24],[30,y+24]]};
    })};
  }`
}
export async function acceptPaddleSuggestions(bag:Locator,values:string[]) {
  const suggestions=bag.getByRole('region',{name:'Распознанные данные'})
  for(const value of values)await suggestions.getByRole('button',{name:value,exact:true}).click({timeout:10_000})
}
export async function expectPaddleReview(bag:Locator) {
  await expect(bag.getByRole('status')).toContainText('Проверь предложения',{timeout:70_000})
}
