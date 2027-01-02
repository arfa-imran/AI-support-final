import {useEffect,useState} from 'react'
import {useNavigate} from 'react-router-dom'
import s from './screens.module.css'
import {apiGet} from './api.js'
import {useApp} from './store.jsx'
import {Card,Badge,Button,Input,EmptyState,PageHeader} from './ui.jsx'

export function MyParcels(){
  const {send,newTicket,busy}=useApp(),nav=useNavigate()
  const [list,setList]=useState(null),[text,setText]=useState(''),[error,setError]=useState('')
  useEffect(()=>{if(!busy)apiGet('/tracking/parcels').then(d=>setList(d.parcels)).catch(e=>setError(e.message))},[busy])
  const track=value=>{send(value);nav('/portal/chat')}
  const report=async p=>{try{const t=await newTicket(`Problem with parcel ${p.number} (${p.carrierName}): ${p.status}`,null);nav('/portal/tickets/'+t._id)}catch(e){setError(e.message)}}
  return <><PageHeader title="My parcels" subtitle="Paste a courier tracking link or number from Daraz or any online store."/>
    <div className={s.stack}>
      <Card title="Track a parcel"><form className={s.row} onSubmit={e=>{e.preventDefault();if(text.trim())track(text.trim())}}>
        <Input label="Tracking link or courier + number" placeholder="TCS 123456789012" value={text} onChange={e=>setText(e.target.value)} style={{minWidth:260}}/><Button>Track</Button></form></Card>
      {error&&<p role="alert">{error}</p>}
      {list&&!list.length&&<EmptyState title="No parcels yet" text="Parcels with a courier update are saved here."/>}
      {list?.map(p=><Card key={p._id} title={`${p.number} · ${p.carrierName}`}>
        <p><Badge tone={p.status==='Delivered'?'success':'info'}>{p.status}</Badge></p>
        <p>{p.latest}</p>
        <div className={s.row}><Button onClick={()=>track(`Track ${p.carrierName} ${p.number}`)}>Refresh</Button><Button onClick={()=>report(p)}>Report a problem</Button></div>
      </Card>)}
    </div></>
}
