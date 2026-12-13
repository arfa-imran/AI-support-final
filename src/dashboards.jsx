import {useState} from 'react'
import {RotateCcw,LifeBuoy,MessageSquare,ShoppingBag,Inbox,Bot,Users,Plus,CheckCircle2,ArrowRight} from 'lucide-react'
import s from './dash.module.css'
import {useApp,L} from './store.jsx'
import {Badge,Button,Avatar,Input,Modal,EmptyState,PageHeader,useToast,cx} from './ui.jsx'
import {Donut,Bars,AreaChart} from './charts.jsx'
const plural=(n,w)=>n+' '+w+(n===1?'':'s')
const tone=t=>({Approved:'success',Resolved:'success',Delivered:'success',Active:'success',Rejected:'danger',Pending:'warning',Open:'warning',Away:'neutral','In progress':'info',Shipped:'info',Processing:'neutral'}[t]||'neutral')
const note=o=>o.delay>0?o.delay+' days late':o.status==='Delivered'?'Delivered '+o.ago+' days ago':'On time'
const greet=()=>{const h=new Date().getHours();return h<12?'Good morning':h<18?'Good afternoon':'Good evening'}
const byStatus=t=>[['Open','var(--seg-3)'],['In progress','var(--seg-1)'],['Resolved','var(--seg-2)']].map(([label,color])=>({label,color,value:t.filter(k=>k.status===label).length}))

const Panel=({title,hint,action,flush,children})=><section className={s.panel}><header className={s.panelHead}><div><h2>{title}</h2>{hint&&<p>{hint}</p>}</div>{action}</header><div className={flush?s.flush:s.panelBody}>{children}</div></section>
const Kpi=({icon:I,n,l,note,tone})=><div className={s.kpi}><div className={s.kpiTop}><span>{l}</span><i className={tone&&s[tone]}><I size={16} aria-hidden="true"/></i></div><b>{n}</b><small>{note}</small></div>
const Feed=({log,n=6})=>log.length?<ul className={s.feed}>{log.slice(0,n).map((a,i)=><li key={i}><span className={s.pin}/><div><strong>{a.a}</strong><span className={s.muted}>{a.d}</span></div><time>{a.t}</time></li>)}</ul>:<EmptyState icon={Bot} title="No AI activity yet" text="Actions the AI agent takes will show up here."/>
const Requests=({requests,n=5})=>requests.length?<ul className={s.list}>{requests.slice(0,n).map(r=><li key={r.id}><span className={s.cellMain}><span>{r.text}</span><span>{r.customer} · {r.t}</span></span><Badge tone="info">{r.intent}</Badge></li>)}</ul>:<EmptyState icon={MessageSquare} title="No customer requests yet" text="Messages customers send to the AI agent show up here."/>
const Tbl=({head,children})=><table className={s.table}><thead><tr>{head.map((h,i)=><th key={i}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table>
const Orders=()=>{const {orders}=useApp();return <Panel title="Recent orders" action={<L to="/orders">View all</L>} flush><Tbl head={['Order','Item','Status','Delivery']}>{orders.slice(0,5).map(o=><tr key={o.id}><td className={s.nw}><L to={'/orders/'+o.id}><strong>{o.id}</strong></L></td><td>{o.item}</td><td><Badge tone={tone(o.status)}>{o.status}</Badge></td><td className={cx(s.nw,o.delay>0&&s.late)}>{note(o)}</td></tr>)}</Tbl></Panel>}

export function ConversationsPage(){
  const {convos,msgs}=useApp(),all=[{id:'Live',customer:'Customer (current chat)',t:'now',msgs},...convos],[sel,setSel]=useState('Live'),c=all.find(x=>x.id===sel)||all[0]
  return <><PageHeader title="Conversations" subtitle="Every customer chat with the AI agent."/>
    <div className={s.inbox}>
      <Panel title="All conversations" hint={all.length+' chats'} flush>{all.map(x=><button key={x.id} className={cx(s.convo,x.id===c.id&&s.convoOn)} onClick={()=>setSel(x.id)}><strong>{x.customer}</strong><span className={s.muted}>{x.id} · {x.sample?'sample · ':''}{x.t}</span></button>)}</Panel>
      <Panel title={c.customer} hint={c.id}><div className="thread">{c.msgs.map((m,i)=><div key={i} className={'b '+(m.who==='me'?'me':'bot')}>{m.text}{m.who==='bot'&&m.intent&&<div className="mute">Intent detected: {m.intent}</div>}{m.action&&<div className="act"><strong>{m.action.label}</strong><br/>{m.action.detail}</div>}</div>)}</div></Panel></div></>
}

export function AgentDashboard(){
  const {user,tickets,refunds,log,requests,setRefund,patchTicket}=useApp(),toast=useToast()
  const open=tickets.filter(t=>t.status!=='Resolved'),pend=refunds.filter(r=>r.status==='Pending'),done=tickets.length-open.length
  return <>
    <PageHeader title="Dashboard" subtitle={greet()+', '+user.name+'. '+plural(open.length,'open ticket')+' and '+plural(pend.length,'refund')+' need attention.'} actions={<L to="/tickets" className={s.linkBtn}>All tickets <ArrowRight size={15} aria-hidden="true"/></L>}/>
    <div className={s.kpis}>
      <Kpi icon={LifeBuoy} tone="warn" l="Open tickets" n={open.length} note={open.filter(t=>!t.assignee).length+' unassigned'}/>
      <Kpi icon={RotateCcw} tone="info" l="Refunds to review" n={pend.length} note={refunds.length+' requests in total'}/>
      <Kpi icon={CheckCircle2} tone="ok" l="Resolved tickets" n={done} note={tickets.length?Math.round(done/tickets.length*100)+'% of all tickets':'No tickets yet'}/>
      <Kpi icon={Bot} l="AI actions" n={log.length} note={plural(requests.length,'customer chat request')}/></div>
    <div className={cx(s.grid,s.g82)}>
      <Panel title="Ticket queue" hint="Open and in-progress tickets" action={<L to="/tickets">View all</L>} flush>{open.length
        ?<Tbl head={['Ticket','Status','Assigned to','']}>{open.slice(0,8).map(t=><tr key={t.id}><td><span className={s.cellMain}><L to={'/tickets/'+t.id}><strong>{t.id} · {t.subject}</strong></L><span>{t.by}{t.order&&t.order!=='None'?' · '+t.order:''}</span></span></td><td><Badge tone={tone(t.status)}>{t.status}</Badge></td><td>{t.assignee||<span className={s.muted}>Unassigned</span>}</td><td className={s.end}><Button size="sm" variant="secondary" onClick={()=>{patchTicket(t.id,{status:'Resolved'});toast(t.id+' resolved','success')}}>Resolve</Button></td></tr>)}</Tbl>
        :<EmptyState icon={Inbox} title="Queue is empty" text="New tickets from customers show up here."/>}</Panel>
      <div className={s.stack}>
        <Panel title="Refunds to review" action={<L to="/refunds">View all</L>} flush>{pend.length
          ?<ul className={s.list}>{pend.slice(0,4).map(r=><li key={r.id}><span className={s.cellMain}><strong>{r.id} · {r.order}</strong><span>{r.reason}</span></span><span className={s.inline}><Button size="sm" onClick={()=>{setRefund(r.id,'Approved');toast(r.id+' approved','success')}}>Approve</Button><Button size="sm" variant="danger" onClick={()=>{setRefund(r.id,'Rejected');toast(r.id+' rejected','info')}}>Reject</Button></span></li>)}</ul>
          :<EmptyState icon={CheckCircle2} title="Nothing waiting" text="Pending refunds show up here."/>}</Panel>
        <Panel title="Tickets by status"><Donut parts={byStatus(tickets)}/></Panel></div></div>
    <div className={cx(s.grid,s.g82)}><Orders/><Panel title="Recent AI activity" action={<L to="/log">View log</L>} flush><Feed log={log}/></Panel></div></>
}

export function AgentsPage({embedded=false}){
  const {agents,addAgent,toggleAgent,tickets}=useApp(),toast=useToast(),[open,setOpen]=useState(false),[n,setN]=useState(''),[e,setE]=useState('')
  const save=()=>{if(!n.trim()||!/\S+@\S+\.\S+/.test(e))return toast('Enter a name and a valid email','danger');addAgent(n,e);toast(n+' added','success');setN('');setE('');setOpen(false)}
  const add=<Button icon={Plus} size={embedded?'sm':'md'} onClick={()=>setOpen(true)}>Add agent</Button>
  const table=<Tbl head={['Agent','Email','Status','']}>{agents.map(a=><tr key={a.id}><td><span className={s.inline}><Avatar name={a.name}/>{a.name}</span></td><td>{a.email}</td><td><Badge tone={tone(a.status)}>{a.status}</Badge></td><td className={s.end}><Button size="sm" variant="secondary" onClick={()=>toggleAgent(a.id)}>{a.status==='Active'?'Set away':'Set active'}</Button></td></tr>)}</Tbl>
  return <>{embedded?<Panel title="Support team" hint={'Open tickets overall: '+tickets.filter(t=>t.status!=='Resolved').length} action={add} flush>{table}</Panel>
    :<><PageHeader title="Agents" subtitle="Manage your support team." actions={add}/><Panel title="Team members" hint={'Open tickets overall: '+tickets.filter(t=>t.status!=='Resolved').length} flush>{table}</Panel></>}
    <Modal open={open} onClose={()=>setOpen(false)} title="Add support agent" footer={<><Button variant="ghost" onClick={()=>setOpen(false)}>Cancel</Button><Button onClick={save}>Add agent</Button></>}><div className={s.stack}><Input label="Full name" value={n} onChange={x=>setN(x.target.value)}/><Input label="Email" type="email" value={e} onChange={x=>setE(x.target.value)}/></div></Modal></>
}

export function AdminDashboard(){
  const {orders,refunds,tickets,log,agents,requests}=useApp()
  const types=Object.entries(log.reduce((m,a)=>(m[a.a]=(m[a.a]||0)+1,m),{})).map(([label,value])=>({label,value}))
  const active=agents.filter(a=>a.status==='Active').length
  return <>
    <PageHeader title="Overview" subtitle="Orders, refunds, tickets and AI activity across the whole team."/>
    <div className={s.kpis}>
      <Kpi icon={ShoppingBag} l="Orders" n={orders.length} note={orders.filter(o=>o.status==='Delivered').length+' delivered'}/>
      <Kpi icon={RotateCcw} tone="info" l="Pending refunds" n={refunds.filter(r=>r.status==='Pending').length} note={refunds.length+' requests in total'}/>
      <Kpi icon={LifeBuoy} tone="warn" l="Open tickets" n={tickets.filter(t=>t.status!=='Resolved').length} note={plural(tickets.length,'ticket')+' in total'}/>
      <Kpi icon={Users} tone="ok" l="Active agents" n={active} note={'of '+agents.length+' on the team'}/></div>
    <div className={cx(s.grid,s.g82)}>
      <Panel title="Customer requests" action={<span className={s.pill}>Last 7 days · sample data</span>}><AreaChart data={[14,22,18,27,31,19,24]} labels={['Mon','Tue','Wed','Thu','Fri','Sat','Sun']}/></Panel>
      <Panel title="Tickets by status"><Donut parts={byStatus(tickets)}/></Panel></div>
    <div className={cx(s.grid,s.g3)}>
      <Panel title="AI actions by type">{types.length?<Bars items={types}/>:<EmptyState icon={Bot} title="No AI actions yet" text="Chat as a customer to generate some."/>}</Panel>
      <Panel title="Recent AI activity" action={<L to="/log">View log</L>} flush><Feed log={log}/></Panel>
      <Panel title="Customer requests" action={<L to="/conversations">Conversations</L>} flush><Requests requests={requests}/></Panel></div>
    <div className={cx(s.grid,s.g2)}><Orders/><AgentsPage embedded/></div></>
}
export function RoleDashboard(){const {user}=useApp();return user.role==='admin'?<AdminDashboard/>:<AgentDashboard/>}
