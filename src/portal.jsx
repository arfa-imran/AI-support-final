import {useId,useState} from 'react'
import {Link,useNavigate,useParams,useSearchParams} from 'react-router-dom'
import {Bot,Check,LifeBuoy,MessageSquare,Plus,Send} from 'lucide-react'
import s from './portal.module.css'
import {useApp} from './store.jsx'
import {Badge,Button,Input,EmptyState,PageHeader,useToast,cx} from './ui.jsx'
const tone=t=>({Resolved:'success',Open:'warning','In progress':'info'}[t]||'neutral')
const CATS=['Order issue','Refund','Delivery','Account','Other']
const WHO={customer:['You','me'],ai:['AI agent','ai'],agent:['Support team','team']}
const STEPS=[['Submitted','We have your ticket'],['AI review','Instant first reply'],['Team reply','An agent follows up'],['Resolved','Sorted out']]
const stageOf=k=>k.status==='Resolved'?3:k.msgs.some(m=>m.who==='agent')?2:k.ai==='pending'?0:1
const mineOf=(tickets,user)=>tickets.filter(x=>x.by===user.email).slice().reverse()
const Panel=({title,hint,action,flush,children})=><section className={s.panel}><header className={s.pHead}><div><h2>{title}</h2>{hint&&<p>{hint}</p>}</div>{action}</header><div className={flush?s.flush:s.pBody}>{children}</div></section>
const Sel=({label,children,...p})=>{const id=useId();return <div className={s.field}><label htmlFor={id}>{label}</label><select id={id} {...p}>{children}</select></div>}
const Area=({label,error,...p})=>{const id=useId();return <div className={s.field}><label htmlFor={id}>{label}</label><textarea id={id} aria-invalid={!!error} aria-describedby={error?id+'e':undefined} {...p}/>{error&&<span id={id+'e'} className={s.err}>{error}</span>}</div>}

function TicketRow({k}){
  const last=k.msgs[k.msgs.length-1],[who]=WHO[last.who]||['Support team']
  return <li><Link to={'/portal/tickets/'+k.id} className={s.tk}>
    <span className={s.tkTop}><span className={s.tkId}>{k.id} · {k.category||'General'}</span><Badge tone={tone(k.status)}>{k.status}</Badge></span>
    <strong>{k.subject}</strong>
    <span className={s.tkPrev}>{who}: {last.text}</span>
    <span className={s.tkMeta}>{k.assignee?'Handled by '+k.assignee:k.msgs.some(m=>m.who==='agent')?'Support team replied':'Waiting for a reply from our team'}{k.created?' · '+k.created:''}</span></Link></li>
}

function NewTicketForm(){
  const {orders,newTicket,user}=useApp(),nav=useNavigate(),toast=useToast(),[sp]=useSearchParams()
  const [cat,setCat]=useState('Order issue'),[o,setO]=useState(sp.get('order')||''),[sub,setSub]=useState(''),[msg,setMsg]=useState(''),[err,setErr]=useState({})
  const submit=e=>{e.preventDefault()
    const er={}
    if(!sub.trim())er.sub='Add a short subject so we know what this is about.'
    if(msg.trim().length<10)er.msg='Please describe the problem in a sentence or two.'
    setErr(er);if(Object.keys(er).length)return
    const k=newTicket(sub,o,user.email,{category:cat,message:msg,auto:true})
    toast(k.id+' submitted','success');nav('/portal/tickets/'+k.id)}
  return <form className={s.form} onSubmit={submit} noValidate>
    <div className={s.field}><span className={s.lbl} id="catlbl">What do you need help with?</span><div className={s.cats} role="group" aria-labelledby="catlbl">{CATS.map(c=><button type="button" key={c} className={s.cat} aria-pressed={cat===c} onClick={()=>setCat(c)}>{c}</button>)}</div></div>
    <Sel label="Related order (optional)" value={o} onChange={e=>setO(e.target.value)}><option value="">No specific order</option>{orders.map(x=><option key={x.id} value={x.id}>{x.id} · {x.item}</option>)}</Sel>
    <Input label="Subject" value={sub} error={err.sub} onChange={e=>{setSub(e.target.value);setErr({...err,sub:''})}} placeholder="e.g. My headphones have not arrived"/>
    <Area label="Describe the problem" value={msg} error={err.msg} onChange={e=>{setMsg(e.target.value);setErr({...err,msg:''})}} placeholder="Tell us what happened and what you would like us to do."/>
    <div className={s.submitRow}><Button size="lg" icon={Send}>Submit ticket</Button><p className={s.fine}>You get an instant reply from our AI agent. A team member follows up in this ticket.</p></div></form>
}

export function CustomerPortal(){
  const {user,tickets}=useApp(),mine=mineOf(tickets,user),h=new Date().getHours(),hi=h<12?'Good morning':h<18?'Good afternoon':'Good evening'
  return <>
    <section className={s.intro}><div><h1>{hi}, {user.name}</h1><p>Tell us what went wrong. You will get a reply right here, and you can follow the whole conversation any time.</p></div>
      <ol className={s.how}>{['Submit a ticket','AI replies instantly','Team follows up here'].map((x,i)=><li key={x}><b>{i+1}</b>{x}</li>)}</ol></section>
    <div className={s.cols}>
      <Panel title="Submit a ticket" hint="The more detail you give, the faster we can help."><NewTicketForm/></Panel>
      <div className={s.side}>
        <Panel title="Your tickets" action={mine.length>0&&<Link to="/portal/tickets" className={s.more}>View all</Link>} flush>{mine.length?<ul className={s.tickets}>{mine.slice(0,4).map(k=><TicketRow key={k.id} k={k}/>)}</ul>:<EmptyState icon={LifeBuoy} title="No tickets yet" text="Once you submit one, replies from our AI agent and team appear here."/>}</Panel>
        <Panel title="Need an answer right now?"><p className={s.fine}>The AI agent can check an order or start a refund in seconds.</p><Link className={s.ghostBtn} to="/portal/chat"><MessageSquare size={16} aria-hidden="true"/>Chat with AI</Link></Panel></div></div></>
}

export function MyTickets(){
  const {tickets,user}=useApp(),[f,setF]=useState('All'),mine=mineOf(tickets,user),tabs=['All','Open','In progress','Resolved']
  const n=t=>t==='All'?mine.length:mine.filter(k=>k.status===t).length,rows=mine.filter(k=>f==='All'||k.status===f)
  return <><PageHeader title="My tickets" subtitle="Every conversation with our AI agent and support team." actions={<Link className={s.primaryBtn} to="/portal"><Plus size={16} aria-hidden="true"/>New ticket</Link>}/>
    <section className={s.panel}><div className={s.tabs} role="group" aria-label="Filter tickets">{tabs.map(t=><button type="button" key={t} className={s.cat} aria-pressed={f===t} onClick={()=>setF(t)}>{t} ({n(t)})</button>)}</div>
      {rows.length?<ul className={s.tickets}>{rows.map(k=><TicketRow key={k.id} k={k}/>)}</ul>:<EmptyState icon={LifeBuoy} title={mine.length?'No '+f.toLowerCase()+' tickets':'No tickets yet'} text={mine.length?'Try another filter.':'Submit a ticket and the conversation will appear here.'} action={!mine.length&&<Link className={s.primaryBtn} to="/portal">Submit a ticket</Link>}/>}</section></>
}

export function MyTicketDetail(){
  const {id}=useParams(),{tickets,replyTicket,patchTicket,user}=useApp(),k=tickets.find(x=>x.id===id&&x.by===user.email),[txt,setTxt]=useState('')
  if(!k)return <EmptyState title="Ticket not found" text="It may belong to a different account." action={<Link className={s.ghostBtn} to="/portal/tickets">Back to my tickets</Link>}/>
  const stage=stageOf(k),typing=k.ai==='pending'&&Date.now()-(k.ts||0)<6000
  return <><PageHeader title={k.subject} subtitle={k.id+(k.created?' · opened '+k.created:'')} actions={<Badge tone={tone(k.status)}>{k.status}</Badge>}/>
    <div className={s.detail}>
      <section className={s.panel}><header className={s.pHead}><div><h2>Conversation</h2><p>{k.assignee?'Handled by '+k.assignee:'Replies from our AI agent and team appear below'}</p></div></header>
        <div className={s.thread} role="log" aria-live="polite" aria-label="Ticket conversation">{k.msgs.map((m,i)=>{const [name,kind]=WHO[m.who]||WHO.agent
          return <div key={i} className={cx(s.msg,s[kind])}><span className={s.meta}>{kind==='ai'&&<Bot size={13} aria-hidden="true"/>}{name}{m.t?' · '+m.t:''}</span><div className={s.bub}>{m.text}</div></div>})}
          {typing&&<div className={cx(s.msg,s.ai)} aria-label="AI agent is typing"><span className={s.meta}><Bot size={13} aria-hidden="true"/>AI agent</span><div className={cx(s.bub,s.typingDots)}><i/><i/><i/></div></div>}</div>
        {k.status==='Resolved'
          ?<div className={s.composer}><p className={s.fine}>This ticket is resolved. Not fixed? Reopen it and we will pick it up again.</p><div><Button variant="secondary" onClick={()=>patchTicket(k.id,{status:'Open'})}>Reopen ticket</Button></div></div>
          :<form className={s.composer} onSubmit={e=>{e.preventDefault();if(txt.trim()){replyTicket(k.id,'customer',txt.trim());setTxt('')}}}><Area label="Reply" rows={3} value={txt} onChange={e=>setTxt(e.target.value)} placeholder="Add more details or answer our team"/><div><Button icon={Send} disabled={!txt.trim()}>Send reply</Button></div></form>}</section>
      <div className={s.side}>
        <Panel title="Progress"><ol className={s.steps}>{STEPS.map(([a,b],i)=><li key={a} className={cx(s.step,i<=stage&&s.done,i===stage+1&&s.now,i<stage&&s.lined)}><span className={s.dot}>{i<=stage&&<Check size={14} aria-hidden="true"/>}</span><div><b>{a}</b><span>{b}</span></div></li>)}</ol></Panel>
        <Panel title="Details"><dl className={s.kv}><dt>Status</dt><dd><Badge tone={tone(k.status)}>{k.status}</Badge></dd><dt>Category</dt><dd>{k.category||'General'}</dd><dt>Order</dt><dd>{k.order==='None'?'None':<Link to={'/portal/orders/'+k.order}>{k.order}</Link>}</dd><dt>Handled by</dt><dd>{k.assignee||'Not assigned yet'}</dd></dl></Panel></div></div></>
}
