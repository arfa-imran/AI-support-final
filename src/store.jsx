import {createContext,useContext,useEffect,useState} from 'react'
import {Link} from 'react-router-dom'
import {apiGet,apiPost,apiPatch,setToken,getToken,normalizeOrder,normalizeRefund,normalizeTicket} from './api.js'
const C=createContext(); export const useApp=()=>useContext(C)
export const useBase=()=>{const {user}=useApp();return user.role==='customer'?'/portal':'/'+user.role}
export const L=({to,...p})=><Link to={useBase()+to} {...p}/>
const GUEST={role:'customer',email:'',name:'Guest',phone:'',address:'',guest:true}; export const STATUSES=['Pending','Processing','Shipped','Delivered']
// mirrors backend ALLOWED_STATUS_TRANSITIONS
export const NEXT_STATUS={Pending:['Processing'],Processing:['Shipped','Delivered'],Shipped:['Delivered']}
const now=()=>new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
export const POLL_MS=15000
const statusMap={Open:'open','In progress':'in_progress',Resolved:'resolved',Processing:'processing',Shipped:'shipped',Delivered:'delivered',Cancelled:'cancelled',Pending:'pending',Approved:'approved',Rejected:'rejected'}
export function Provider({children}){
 const [user,setUser]=useState(()=>{try{return JSON.parse(sessionStorage.getItem('sa:user'))||GUEST}catch{return GUEST}})
 const [orders,setOrders]=useState([]),[refunds,setRefunds]=useState([]),[tickets,setTickets]=useState([]),[log,setLog]=useState([]),[msgs,setMsgs]=useState([{who:'bot',text:'Hi, I can check an order or help create a support ticket. What do you need?'}]),[convos,setConvos]=useState([]),[requests,setRequests]=useState([]),[agents]=useState([]),[busy,setBusy]=useState(false),[conversationId,setConversationId]=useState(null)
 const [threads,setThreads]=useState({})
 const addAgentMessages=list=>setMsgs(m=>{const fresh=list.filter(r=>!m.some(x=>x.mid===r.id));return fresh.length?[...m,...fresh.map(r=>({mid:r.id,who:'agent',text:r.text}))]:m})
 const loadThread=async id=>{const d=await apiGet(`/tickets/${id}/messages?limit=100`);setThreads(x=>({...x,[id]:(d.messages||[]).map(m=>({id:m._id,who:(m.senderRole||m.sender?.role)==='customer'?'customer':'agent',text:m.body}))}))}
 const refresh=async()=>{if(!getToken())return;const results=await Promise.allSettled(['/orders','/refunds','/tickets','/ai-actions','/conversations'].map(p=>apiGet(p+'?limit=100')));results.forEach(x=>{if(x.status==='rejected')console.error(x.reason)});const [o,r,t,l,c]=results.map(x=>x.value);if(o)setOrders((o.orders||[]).map(normalizeOrder));if(r)setRefunds((r.refunds||[]).map(normalizeRefund));if(t)setTickets((t.tickets||[]).map(normalizeTicket));if(l)setLog((l.aiActionLogs||[]).map(x=>({t:new Date(x.createdAt).toLocaleString(),a:x.actionName,d:x.outputSummary?.detail||x.inputSummary?.detail||x.targetId||''})));if(c)setConvos((c.conversations||[]).map(x=>({id:x._id,customer:x.customer?.name||x.customer?.email||'Customer',t:new Date(x.updatedAt).toLocaleTimeString(),msgs:[]})))
  return results.some(x=>x.reason?.status===429)}
 useEffect(()=>{sessionStorage.setItem('sa:user',JSON.stringify(user))},[user]);useEffect(()=>{if(getToken())refresh().catch(console.error)},[])
 // auto-update: poll while the tab is visible, back off for 5 min if rate limited
 useEffect(()=>{if(user.guest)return;let busyNow=false,pauseUntil=0,last=Date.now()
  const tick=async()=>{if(document.hidden||busyNow||Date.now()<pauseUntil||Date.now()-last<5000)return;busyNow=true;last=Date.now();try{if(await refresh())pauseUntil=Date.now()+300000}catch(e){console.error(e)}finally{busyNow=false}}
  const timer=setInterval(tick,POLL_MS);window.addEventListener('focus',tick);document.addEventListener('visibilitychange',tick)
  return()=>{clearInterval(timer);window.removeEventListener('focus',tick);document.removeEventListener('visibilitychange',tick)}},[user.guest,user.role])
 const login=async(email,password,role='customer')=>{const d=await apiPost('/auth/login',{email,password});if(d.user.role!==role)throw new Error(`This account has the ${d.user.role} role, not ${role}.`);setToken(d.token);setUser({...d.user,guest:false});await refresh();return d.user}
 const register=async(name,email,password)=>{const d=await apiPost('/auth/register',{name,email,password});setToken(d.token);setUser({...d.user,guest:false});await refresh();return d.user}
 const logout=()=>{setToken(null);sessionStorage.removeItem('sa:user');setUser(GUEST);setOrders([]);setRefunds([]);setTickets([]);setLog([])}
 const addOrder=async item=>{await apiPost('/orders',{items:[{name:item,quantity:1,unitPrice:25}],currency:'USD'});await refresh()}
 const setStatus=async(id,status)=>{await apiPatch(`/orders/${id}/status`,{status:statusMap[status]||status.toLowerCase()});setOrders(list=>list.map(x=>x.id===id?{...x,status}:x));await refresh()}
 const eligible=()=>[true,'Refund eligibility is reviewed by support staff.']
 const newRefund=async(order,reason)=>{const o=orders.find(x=>x.id===order);if(!o)throw new Error('Order not found');await apiPost('/refunds',{orderId:order,amount:o.totalAmount||0,reason});await refresh()}
 const setRefund=async(id,status)=>{await apiPatch(`/refunds/${id}/status`,{status:statusMap[status]||status.toLowerCase()});await refresh()}
 const newTicket=async(subject,order)=>{const p={subject,description:subject,priority:'medium',category:'general'};if(order&&order!=='None')p.orderId=order;const d=await apiPost('/tickets',p);await refresh();return d.ticket}
 const patchTicket=async(id,p)=>{const b={};if(p.status)b.status=statusMap[p.status]||p.status.toLowerCase();if(p.subject)b.subject=p.subject;if(p.description)b.description=p.description;await apiPatch(`/tickets/${id}`,b);await refresh()}
 const replyTicket=async(id,who,text)=>{await apiPost(`/tickets/${id}/messages`,{body:text,messageType:'reply',isInternal:false});await loadThread(id);await refresh()}
 const addAgent=()=>{throw new Error('Agent creation is not exposed by the backend API yet.')};const toggleAgent=()=>{throw new Error('Agent status management is not exposed by the backend API yet.')}
 const send=async text=>{if(!text.trim()||busy)return;setMsgs(m=>[...m,{who:'me',text}]);setBusy(true);try{let cid=conversationId;if(!cid){const c=await apiPost('/conversations',{channel:'web',title:text.slice(0,80)});cid=c.conversation?._id||c._id;setConversationId(cid)}await apiPost(`/conversations/${cid}/messages`,{content:text,role:'user',senderRole:'customer'});if(!/https?:\/\/|www\./i.test(text)&&/human|agent|complaint|ticket|support/i.test(text)){const t=await newTicket(text,null);setMsgs(m=>[...m,{who:'bot',text:'I created a support ticket for your request.',ticketId:t._id,action:{label:'Ticket created',detail:t._id}}])}else{const d=await apiPost(`/conversations/${cid}/reply`,{});setMsgs(m=>[...m,{who:'bot',text:d.conversationMessage.content}])}setRequests(q=>[{id:Date.now(),text,intent:'Customer message',t:now(),customer:user.name},...q]);await refresh()}catch(e){setMsgs(m=>[...m,{who:'bot',text:`Sorry, the request failed: ${e.message}`}])}finally{setBusy(false)}}
 const clearChat=()=>{setConversationId(null);setMsgs([{who:'bot',text:'Hi, I can check an order or help create a support ticket. What do you need?'}])}
 const v={convos,requests,eligible,agents,addAgent,toggleAgent,user,setUser,login,register,logout,orders,addOrder,setStatus,refunds,newRefund,setRefund,tickets:tickets.map(t=>threads[t.id]?{...t,msgs:[...t.msgs,...threads[t.id]]}:t),loadThread,addAgentMessages,newTicket,patchTicket,replyTicket,log,msgs,busy,send,clearChat,refresh};return <C.Provider value={v}>{children}</C.Provider>
}
