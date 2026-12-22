import React from 'react';
export default function Orbit({date = new Date(), mode = 'flight'}) {
  const m = date.getMonth(), day = date.getDate();
  const season = ['winter','spring','summer','autumn'][Math.floor(((m+1)%12)/3)];
  const holiday = (m === 11 && day >= 15) || (m === 0 && day <= 14);
  return <div aria-hidden className={'orbit '+season+' '+mode}>
    {Array.from({length:36},(_,i)=><i key={i} style={{left:(i*37%101)+'%',top:(i*53%99)+'%',animationDelay:-(i*7%21)+'s',animationDuration:(13+i%11)+'s'}}/>)}
    {holiday && <div className="lights">{Array.from({length:24},(_,i)=><b key={i} style={{transform:'translateY('+(3+Math.sin(i*Math.PI/6)**2*10)+'px)'}}/>)}</div>}
  </div>;
}
