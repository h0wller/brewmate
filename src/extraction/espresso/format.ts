/** User-entered facts permit up to three decimals. Do not silently round
 * measured mass, time or TDS to a coarser scale. Derived EY/ratio are separate. */
export function formatReported(value:number,minDigits=1):string {
  return new Intl.NumberFormat('ru-RU',{minimumFractionDigits:minDigits,maximumFractionDigits:3,useGrouping:false}).format(value)
}

/** The stored v1 proposal may land between two representable input values
 * due to binary arithmetic. Display the largest supported three-decimal
 * input at or below that bound, never a rounded-up suggestion. */
export function displayTrialLimit(target:number):number {
  const millis=Math.round(target*1000)
  return (millis/1000<=target?millis:millis-1)/1000
}

export const formatTrialTarget=(target:number)=>formatReported(displayTrialLimit(target))
