import s from './dash.module.css'
const COL=['var(--seg-1)','var(--seg-2)','var(--seg-3)','var(--seg-4)']
export function Donut({parts}){
  const total=parts.reduce((a,p)=>a+p.value,0),R=52,C=2*Math.PI*R;let off=0
  return <div className={s.donutWrap}><svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label={'Total '+total+': '+parts.map(p=>p.label+' '+p.value).join(', ')}>
    <circle cx="70" cy="70" r={R} fill="none" stroke="var(--subtle)" strokeWidth="16"/>
    {total>0&&parts.map((p,i)=>{const len=p.value/total*C,gap=parts.filter(x=>x.value>0).length>1?3:0,vis=Math.max(0,len-gap);if(!p.value)return null;const el=<circle key={p.label} cx="70" cy="70" r={R} fill="none" stroke={p.color||COL[i%4]} strokeWidth="16" strokeDasharray={`${vis} ${C-vis}`} strokeDashoffset={-off} transform="rotate(-90 70 70)"/>;off+=len;return el})}
    <text x="70" y="68" textAnchor="middle" fontSize="26" fontWeight="700" fill="var(--text)">{total}</text><text x="70" y="86" textAnchor="middle" fontSize="11" fill="var(--text-2)">total</text></svg>
    <ul className={s.legend}>{parts.map((p,i)=><li key={p.label}><span className={s.dot} style={{background:p.color||COL[i%4]}}/>{p.label}: <strong>{p.value}</strong></li>)}</ul></div>
}
export function Bars({items}){
  const max=Math.max(1,...items.map(i=>i.value))
  return <div className={s.bars}>{items.map(i=><div className={s.bar} key={i.label}><span>{i.label}</span><div className={s.track}><div className={s.fill} style={{width:i.value/max*100+'%'}}/></div><strong>{i.value}</strong></div>)}</div>
}

export function AreaChart({data,labels,h=240}){
  const w=640,px=34,pt=14,pb=30,max=Math.max(...data)*1.15,x=i=>px+i*((w-px*1.4)/(data.length-1)),y=v=>h-pb-(v/max)*(h-pt-pb)
  const line=data.map((v,i)=>(i?'L':'M')+x(i)+' '+y(v)).join(' ')
  return <svg viewBox={`0 0 ${w} ${h}`} className={s.chart} role="img" aria-label={'Customer requests: '+data.map((v,i)=>labels[i]+' '+v).join(', ')}>
    <defs><linearGradient id="areaFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--primary)" stopOpacity=".22"/><stop offset="1" stopColor="var(--primary)" stopOpacity="0"/></linearGradient></defs>
    {[0,1,2,3].map(i=>{const v=max*i/3;return <g key={i}><line x1={px} x2={w-px*.4} y1={y(v)} y2={y(v)} stroke="var(--border)"/><text x={px-8} y={y(v)+4} textAnchor="end" fontSize="11" fill="var(--text-2)">{Math.round(v)}</text></g>})}
    <path d={line+` L${x(data.length-1)} ${h-pb} L${x(0)} ${h-pb}Z`} fill="url(#areaFill)"/>
    <path d={line} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
    {data.map((v,i)=><g key={i}><circle cx={x(i)} cy={y(v)} r="4" fill="var(--surface)" stroke="var(--primary)" strokeWidth="2"/><text x={x(i)} y={h-8} textAnchor="middle" fontSize="12" fill="var(--text-2)">{labels[i]}</text></g>)}
  </svg>
}
