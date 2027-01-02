const API_URL = import.meta.env.VITE_API_URL || '/api/v1';
const TOKEN_KEY = 'sa:token';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = token => token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY);
export async function api(path, options = {}) {
 const headers={'Content-Type':'application/json',...(options.headers||{})}; const token=getToken(); if(token) headers.Authorization=`Bearer ${token}`;
 const response=await fetch(`${API_URL}${path}`,{...options,headers}); const data=await response.json().catch(()=>({}));
 if(!response.ok) throw Object.assign(new Error(data.message||`Request failed (${response.status})`),{status:response.status}); return data;
}
export const apiGet=path=>api(path);
export const apiPost=(path,body)=>api(path,{method:'POST',body:JSON.stringify(body)});
export const apiPatch=(path,body)=>api(path,{method:'PATCH',body:JSON.stringify(body)});
export const normalizeOrder=o=>({id:o._id,item:(o.items||[]).map(i=>i.name).join(', ')||'Order',status:({pending:'Pending',confirmed:'Processing',processing:'Processing',shipped:'Shipped',delivered:'Delivered',cancelled:'Cancelled'})[o.status]||o.status,delay:0,ago:Math.max(0,Math.floor((Date.now()-new Date(o.updatedAt||o.createdAt).getTime())/86400000)),totalAmount:o.totalAmount,currency:o.currency,customer:o.user?.email||''});
export const normalizeRefund=r=>({id:r._id,order:typeof r.order==='object'?r.order?._id:r.order,reason:r.reason,by:r.user?.email||'',status:r.status?.[0]?.toUpperCase()+r.status?.slice(1),amount:r.amount,currency:r.currency});
export const normalizeTicket=t=>({id:t._id,order:typeof t.order==='object'?t.order?._id:(t.order||'None'),subject:t.subject,by:t.user?.email||'',status:({open:'Open',in_progress:'In progress',pending_customer:'In progress',resolved:'Resolved',closed:'Resolved'})[t.status]||t.status,assignee:t.assignedTo?.name||'',msgs:[{who:'customer',text:t.description}]});
