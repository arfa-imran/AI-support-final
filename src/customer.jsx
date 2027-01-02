import {useEffect,useState} from 'react'
import {Link,useNavigate,useParams,useSearchParams} from 'react-router-dom'
import {RotateCcw,LifeBuoy,MessageSquare,Clock,Package,Truck,CheckCircle2,Copy} from 'lucide-react'
import s from './screens.module.css'
import {useApp,POLL_MS,STATUSES} from './store.jsx'
import {Card,Badge,Button,Input,EmptyState,PageHeader,useToast,cx} from './ui.jsx'
const tone=t=>({Approved:'success',Resolved:'success',Delivered:'success',Rejected:'danger',Pending:'warning',Open:'warning','In progress':'info',Shipped:'info',Processing:'neutral'}[t]||'neutral')
const note=o=>o.delay>0?o.delay+' days late':o.status==='Delivered'?'Delivered '+o.ago+' days ago':'On time'
const Track=({status})=>{const i=STATUSES.indexOf(status);return <div className={s.track}>{STATUSES.map((x,k)=><span key={x} className={cx(s.tstep,k<=i&&s.on)}>{k<=i?'✓ ':''}{x}</span>)}</div>}
const STEPS={Pending:[Clock,'We have your order and it is waiting to be processed.'],Processing:[Package,'Your order is being prepared.'],Shipped:[Truck,'Your order is on its way.'],Delivered:[CheckCircle2,'Your order has been delivered.']}
function Progress({order}){
  const now=STATUSES.indexOf(order.status),[picked,setPicked]=useState(null),sel=picked??Math.max(now,0),name=STATUSES[sel]
  useEffect(()=>setPicked(null),[order.status])
  if(now<0)return <p className={s.muted}>This order is {order.status.toLowerCase()}.</p>
  return <><ol className={s.steps} style={{'--done':now/(STATUSES.length-1)}}>{STATUSES.map((x,k)=>{const I=STEPS[x][0];return <li key={x}><button type="button" className={cx(s.step,k<=now&&s.done,k===now&&s.current,k===sel&&s.picked)} aria-pressed={k===sel} aria-current={k===now?'step':undefined} onClick={()=>setPicked(k)}><span className={s.dot}><I size={20} aria-hidden="true"/></span>{x}</button></li>})}</ol>
    <div className={s.stepInfo} role="status"><strong>{name}{sel===now?' · current':sel<now?' · completed':' · upcoming'}</strong><span className={s.muted}>{STEPS[name][1]}</span></div></>
}
const Select=({label,children,...p})=><label className="f">{label}<select {...p}>{children}</select></label>

const Mini=({status})=>{const i=STATUSES.indexOf(status);return <div className={s.mini} role="img" aria-label={'Status: '+status}><div>{STATUSES.map((x,k)=><i key={x} className={cx(k<=i&&s.on)}/>)}</div><span>{i<0?status:'Step '+(i+1)+' of '+STATUSES.length}</span></div>}

export function MyOrders(){
  const {orders,addOrder}=useApp(),toast=useToast(),[item,setItem]=useState(''),[f,setF]=useState('All')
  const rows=orders.filter(o=>f==='All'||o.status===f),count=x=>x==='All'?orders.length:orders.filter(o=>o.status===x).length
  const when=o=>o.status==='Delivered'&&!o.ago?'Delivered today':note(o)
  const place=async e=>{e.preventDefault();if(!item.trim())return;try{await addOrder(item);toast('Order placed','success');setItem('')}catch(err){toast(err.message,'danger')}}
  return <><PageHeader title="My orders" subtitle="Track your purchases and get help with any of them."/>
    <div className={s.toolbar}>{['All',...STATUSES].map(x=><button type="button" key={x} className={cx(s.fchip,f===x&&s.sel)} aria-pressed={f===x} onClick={()=>setF(x)}>{x} ({count(x)})</button>)}</div>
    {rows.length?<div className={s.cards}>{rows.map(o=><div className={cx(s.ocard,s.lift)} key={o.id}>
      <div className={s.ohead}><div className={s.otitle}><strong>{o.item}</strong><div className={s.oid} title={o.id}>#{o.id.slice(-8)}</div></div><Badge tone={tone(o.status)}>{o.status}</Badge></div>
      <Mini status={o.status}/>
      <div className={o.delay>0?s.late:s.muted}>{when(o)}</div>
      <div className={s.ofoot}><Link className={cx(s.linkBtn,s.main)} to={'/portal/orders/'+o.id}>Track order</Link><Link className={s.linkBtn} to={'/portal/refunds?order='+o.id}>Refund</Link><Link className={s.linkBtn} to={'/portal/tickets?order='+o.id}>Help</Link></div></div>)}</div>
    :<div className={s.gapb}><EmptyState title={orders.length?'No '+f.toLowerCase()+' orders':'No orders yet'}/></div>}
    <Card title="Place a new order (demo)"><form className={s.order} onSubmit={place}><input aria-label="What did you order?" placeholder="What did you order?" value={item} onChange={e=>setItem(e.target.value)}/><Button>Place order</Button></form></Card></>
}
export function MyOrderDetail(){
  const {id}=useParams(),{orders,eligible,send}=useApp(),nav=useNavigate(),toast=useToast(),o=orders.find(x=>x.id===id)
  if(!o)return <EmptyState title="Order not found" action={<Link className={s.linkBtn} to="/portal/orders">Back to my orders</Link>}/>
  const [ok,why]=eligible(o)
  const copy=()=>navigator.clipboard.writeText(o.id).then(()=>toast('Order ID copied','success'),()=>toast('Could not copy','danger'))
  const ask=()=>{send('Where is '+o.id+'?');nav('/portal/chat')}
  const when=o.status==='Delivered'?(o.ago?'Delivered '+o.ago+(o.ago===1?' day ago':' days ago'):'Delivered today'):note(o)
  return <><PageHeader title={o.item} subtitle={<button type="button" className={s.copy} onClick={copy} title="Copy order ID">{o.id} <Copy size={14} aria-hidden="true"/></button>} actions={<Badge tone={tone(o.status)}>{o.status}</Badge>}/><div className={s.stack}>
    <Card title="Order progress"><Progress order={o}/><p className={o.delay>0?s.late:s.muted}>{when}{o.totalAmount!=null&&' · Total '+o.totalAmount+' '+(o.currency||'')}</p></Card>
    <Card title="Need something?"><div className={s.tiles}>
      {ok&&<Link className={s.tile} to={'/portal/refunds?order='+o.id}><RotateCcw size={22}/><strong>Request refund</strong><span>{why}</span></Link>}
      <button type="button" className={s.tile} onClick={ask}><MessageSquare size={22}/><strong>Ask the AI</strong><span>Get an answer about this order.</span></button>
      <Link className={s.tile} to={'/portal/tickets?order='+o.id}><LifeBuoy size={22}/><strong>Contact support</strong><span>Open a ticket with our team.</span></Link></div></Card></div></>
}
export function MyRefunds(){
  const {orders,refunds,newRefund,user}=useApp(),toast=useToast(),[sp]=useSearchParams()
  const [picked,setPicked]=useState(sp.get('order')||''),[why,setWhy]=useState(''),[msg,setMsg]=useState(''),[busy,setBusy]=useState(false)
  const ord=orders.find(x=>x.id===picked)||orders[0],mine=refunds.filter(r=>r.by===user.email)
  const submit=async e=>{e.preventDefault();if(!ord||busy)return;setBusy(true);setMsg('')
    try{await newRefund(ord.id,why.trim()||'Customer requested a refund');toast('Refund requested','success');setWhy('')}
    catch(err){setMsg(err.message)}
    finally{setBusy(false)}}
  return <><PageHeader title="Refunds" subtitle="Ask for a refund and follow its progress."/><div className={s.stack}>
    <Card title="Request a refund">{ord?<form className={s.form} onSubmit={submit}>
      <Select label="Which order?" value={ord.id} onChange={e=>setPicked(e.target.value)}>{orders.map(x=><option key={x.id} value={x.id}>{x.item} · {x.totalAmount} {x.currency} · {x.id}</option>)}</Select>
      <p role="status" className={s.muted}>Support staff review every refund request.</p>
      <Input label="Tell us what went wrong (optional)" value={why} onChange={e=>setWhy(e.target.value)}/>
      {msg&&<p role="alert" className={s.bad}>{msg}</p>}
      <div><Button disabled={busy}>{busy?'Sending…':'Request refund'}</Button></div></form>
      :<p className={s.muted}>Place an order first, then you can request a refund.</p>}</Card>
    <Card title="My refund requests">{mine.length?mine.map(r=>{const done=r.status!=='Pending';return <div className={s.ocard} key={r.id} style={{marginBottom:12}}>
      <div className={s.ohead}><div><strong>{r.id}</strong><div className={s.muted}>Order {r.order}</div></div><Badge tone={tone(r.status)}>{r.status}</Badge></div>
      <div className={s.track}><span className={cx(s.tstep,s.on)}>✓ Submitted</span><span className={cx(s.tstep,s.on)}>✓ Under review</span><span className={cx(s.tstep,done&&s.on)}>{done?'✓ '+r.status:'Waiting for decision'}</span></div></div>}):<EmptyState icon={RotateCcw} title="No refund requests yet" text="When you request one, you can follow it here."/>}</Card></div></>
}
export function MyTickets(){
  const {tickets,newTicket,orders,user}=useApp(),nav=useNavigate(),toast=useToast(),[sp]=useSearchParams()
  const [t,setT]=useState(''),[o,setO]=useState(sp.get('order')||''),mine=tickets.filter(x=>x.by===user.email)
  return <><PageHeader title="Help & support" subtitle="Tell us the problem and our team will reply here." actions={<Link className={s.linkBtn} to="/portal/chat"><MessageSquare size={16}/>&nbsp;Chat with AI</Link>}/><div className={s.stack}>
    <Card title="Contact support"><form className={s.form} onSubmit={e=>{e.preventDefault();if(t.trim()){const k=newTicket(t,o,user.email);toast(k.id+' sent to support','success');nav('/portal/tickets/'+k.id)}}}>
      <Input label="What is the problem?" value={t} onChange={e=>setT(e.target.value)}/>
      <Select label="Related order (optional)" value={o} onChange={e=>setO(e.target.value)}><option value="">None</option>{orders.map(x=><option key={x.id} value={x.id}>{x.id} · {x.item}</option>)}</Select><div><Button>Send to support</Button></div></form></Card>
    <Card title="My tickets">{mine.length?mine.map(k=><div className={s.line} key={k.id}><div><Link to={'/portal/tickets/'+k.id}><strong>{k.id}</strong></Link> · {k.subject}<div className={s.muted}>{k.assignee?'Handled by '+k.assignee:'Waiting for an agent'} · {k.msgs.length} message(s)</div></div><Badge tone={tone(k.status)}>{k.status}</Badge></div>):<EmptyState icon={LifeBuoy} title="No tickets yet" text="Contact support above and your conversation will appear here."/>}</Card></div></>
}
export function MyTicketDetail(){
  const {id}=useParams(),{tickets,replyTicket,loadThread,patchTicket,user}=useApp(),k=tickets.find(x=>x.id===id&&x.by===user.email),[txt,setTxt]=useState('')
  useEffect(()=>{const load=()=>{if(!document.hidden)loadThread(id).catch(console.error)};load();const timer=setInterval(load,POLL_MS);return()=>clearInterval(timer)},[id])
  if(!k)return <EmptyState title="Ticket not found" action={<Link className={s.linkBtn} to="/portal/tickets">Back to help</Link>}/>
  return <><PageHeader title={k.subject} subtitle={k.id+' · '+(k.assignee?'Handled by '+k.assignee:'Waiting for an agent')} actions={<Badge tone={tone(k.status)}>{k.status}</Badge>}/>
    <Card title="Conversation with support"><div className={s.thread}>{k.msgs.map((m,i)=><div key={i} className={cx(s.bub,m.who==='customer'?s.mine:s.theirs)}><div className={s.who}>{m.who==='customer'?'You':'Support team'}</div>{m.text}</div>)}</div>
      {k.status==='Resolved'?<div className={s.actions}><span className={s.ok}>This ticket is resolved.</span><Button variant="secondary" onClick={()=>patchTicket(k.id,{status:'Open'})}>Reopen</Button></div>
      :<form className={s.row} onSubmit={e=>{e.preventDefault();if(txt.trim()){replyTicket(k.id,'customer',txt);setTxt('')}}}><Input label="Reply" value={txt} onChange={e=>setTxt(e.target.value)} style={{minWidth:240}}/><Button>Send reply</Button></form>}</Card></>
}
export function MyAccount(){
  const {user,setUser,orders,refunds,tickets}=useApp(),toast=useToast(),[p,setP]=useState(user),set=k=>e=>setP({...p,[k]:e.target.value})
  const mine=tickets.filter(x=>x.by===user.email).length,mr=refunds.filter(x=>x.by===user.email).length
  return <><PageHeader title="My account" subtitle="Your details and delivery information."/><div className={s.stack}>
    <Card title="Details"><form className={s.form} onSubmit={e=>{e.preventDefault();setUser(p);toast('Details saved','success')}}>
      <Input label="Name" value={p.name} onChange={set('name')}/><Input label="Email" value={p.email} readOnly/><Input label="Phone" value={p.phone} onChange={set('phone')}/><Input label="Delivery address" value={p.address} onChange={set('address')}/><div><Button>Save details</Button></div></form></Card>
    <Card title="Your activity"><p className={s.muted}>{orders.length} orders · {mr} refund requests · {mine} support tickets</p></Card></div></>
}
