import {apiGet} from './api'
import {useState,useEffect,useRef} from 'react'
import {Link,useNavigate} from 'react-router-dom'
import {useApp} from './store.jsx'
import {AuthLayout} from './layout.jsx'
import {PasswordInput,Card,PageHeader,EmptyState} from './ui.jsx'
import {ScrollText} from 'lucide-react'
const Field=({l,...p})=><label className="f">{l}<input {...p}/></label>

export function Auth({mode}){
  const {login,register}=useApp(),nav=useNavigate(),reg=mode==='register',staff=mode==='staff'
  const [role,setRole]=useState('agent'),[name,setName]=useState(''),[email,setEmail]=useState(''),[pw,setPw]=useState(''),[pw2,setPw2]=useState(''),[err,setErr]=useState(''),[busy,setBusy]=useState(false)
  const edit=set=>e=>{set(e.target.value);setErr('')}
  const go=async e=>{e.preventDefault();setErr('')
    if(pw.length<6)return setErr('Password must be at least 6 characters.')
    if(reg&&pw!==pw2)return setErr('Passwords do not match.')
    const r=staff?role:'customer';setBusy(true);try{if(reg)await register(name,email,pw);else await login(email,pw,r);nav(r==='customer'?'/portal':'/'+r)}catch(error){setErr(error.message)}finally{setBusy(false)}}
  return <AuthLayout><form className="card" onSubmit={go} noValidate={false}>
    <h1>{reg?'Create account':staff?'Staff log in':'Customer log in'}</h1>
    {reg&&<Field l="Full name" required autoComplete="name" value={name} onChange={edit(setName)}/>}
    {staff&&<div className="seg" role="radiogroup" aria-label="I am a">{['agent','admin'].map(r=><button type="button" key={r} role="radio" aria-checked={role===r} className={role===r?'on':''} onClick={()=>setRole(r)}>{r}</button>)}</div>}
    <Field l="Email" type="email" required autoComplete="email" value={email} onChange={edit(setEmail)}/>
    <PasswordInput label="Password" required autoComplete={reg?'new-password':'current-password'} value={pw} onChange={edit(setPw)}/>
    {reg&&<PasswordInput label="Confirm password" required autoComplete="new-password" value={pw2} onChange={edit(setPw2)}/>}
    <p className="err" role="alert" hidden={!err}>{err}</p>
    <button className="btn" disabled={busy}>{busy?'Please wait…':reg?'Create account':'Log in'}</button>
    <p className="mute">{reg?<>Have an account? <Link to="/login">Log in</Link></>:staff?<Link to="/portal">Go to the customer portal</Link>:<>No account? <Link to="/register">Register</Link> · <Link to="/portal">Continue as guest</Link></>}</p>
    <p className="mute">Use your registered account credentials. Staff accounts must be provisioned by an administrator.</p></form></AuthLayout>
}

function PastChat({c}){
  const [list,setList]=useState(null)
  const open=e=>{if(!e.currentTarget.open||list)return;apiGet(`/conversations/${c.id}/messages?limit=100`).then(d=>setList(d.messages||[])).catch(()=>setList(null))}
  return <details onToggle={open}><summary>Chat at {c.t}</summary>{list?list.map((m,i)=><div key={i}>{m.role==='user'?'You':'AI'}: {m.content}</div>):<div>Loading…</div>}</details>
}

export function Chat(){
  const {msgs,busy,send,clearChat,convos,user,tickets,loadThread}=useApp(),[t,setT]=useState(''),box=useRef()
  // scroll only the message list, never the whole page
  useEffect(()=>{const el=box.current;if(el)el.scrollTop=el.scrollHeight},[msgs,busy])
  const ticketId=[...msgs].reverse().find(m=>m.ticketId)?.ticketId||tickets[0]?.id
  // check for new agent replies every 15 seconds while this page is visible
  useEffect(()=>{if(!ticketId)return;const check=()=>{if(!document.hidden)loadThread(ticketId).catch(console.error)};check();const timer=setInterval(check,15000);return()=>clearInterval(timer)},[ticketId])
  const agentReplies=(tickets.find(x=>x.id===ticketId)?.msgs||[]).slice(1).filter(m=>m.who==='agent')
  const past=convos.filter(c=>c.customer===user.name)
  return <div className="card chat"><div className="row between"><h1>Chat</h1><button type="button" className="btn sm alt" onClick={clearChat} disabled={msgs.length<=1}>New chat</button></div>
    <div className="msgs" ref={box} role="log" aria-live="polite" aria-label="Conversation with the AI agent">{msgs.map((m,i)=><div key={i} className={'b '+m.who}>{m.text}{m.who==='bot'&&m.intent&&<div className="mute">Intent detected: {m.intent}</div>}{m.action&&<div className="act"><strong>{m.action.label}</strong><br/>{m.action.detail}</div>}</div>)}{busy&&<div className="b bot dots">Typing…</div>}</div>
    {agentReplies.length>0&&<div className="agentbox" role="log" aria-label="Replies from our team"><strong>Replies from our team</strong>{agentReplies.map((m,i)=><div key={i}>Agent: {m.text}</div>)}</div>}
    {past.length>0&&<details className="mute pastbox"><summary>Past chats ({past.length})</summary><div className="pastlist">{past.map(c=><PastChat key={c.id} c={c}/>)}</div></details>}
    <div className="chips">{['Where is ORD-1001?','Refund ORD-1001','Refund ORD-1004','Talk to a human'].map(q=><button type="button" key={q} className="chip" disabled={busy} onClick={()=>send(q)}>{q}</button>)}</div>
    <form className="row chatform" onSubmit={e=>{e.preventDefault();if(!t.trim()||busy)return;send(t);setT('')}}><input aria-label="Message" value={t} onChange={e=>setT(e.target.value)} placeholder="Type your message" autoComplete="off"/><button className="btn" disabled={busy||!t.trim()}>Send</button></form></div>
}

export function AiLog(){
  const {log}=useApp(),[q,setQ]=useState(''),rows=log.filter(a=>(a.a+' '+a.d).toLowerCase().includes(q.toLowerCase()))
  return <><PageHeader title="AI action log" subtitle="Everything the AI agent has done on behalf of customers."/>
    <Card><div className="stack"><Field l="Search" placeholder="Search actions" value={q} onChange={e=>setQ(e.target.value)} style={{maxWidth:320}}/>
    {rows.length?<div className="tw"><table><thead><tr><th>Time</th><th>Action</th><th>Details</th></tr></thead><tbody>{rows.map((a,i)=><tr key={i}><td>{a.t}</td><td>{a.a}</td><td>{a.d}</td></tr>)}</tbody></table></div>
    :<EmptyState icon={ScrollText} title={log.length?'No matching actions':'No AI actions yet'} text={log.length?'Try a different search.':'Actions the AI agent takes will show up here.'}/>}</div></Card></>
}
