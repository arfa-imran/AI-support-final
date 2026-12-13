import {useEffect,useRef,useState} from 'react'
import {Link,NavLink,Outlet,useLocation,useNavigate} from 'react-router-dom'
import {Home,LayoutDashboard,ShoppingBag,RotateCcw,LifeBuoy,MessageSquare,ScrollText,User,Users,Menu,X,PanelLeftClose,PanelLeftOpen,LogOut,ChevronDown,Bell,Search} from 'lucide-react'
import s from './layout.module.css'
import {useApp,resetDemo} from './store.jsx'
import {Avatar,Dropdown,ThemeToggle,EmptyState,PageHeader,useToast,cx} from './ui.jsx'
export const Brand=({to='/'})=><Link to={to} className={s.brand}><svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="10" className={s.mk}/><path d="M9 12.5A3.5 3.5 0 0112.5 9h7a3.5 3.5 0 013.5 3.5v4a3.5 3.5 0 01-3.5 3.5H16l-4 3v-3a3.5 3.5 0 01-3-3.5z" className={s.mkp}/><circle cx="21.5" cy="21.5" r="3" className={s.mkd}/></svg><span>Support Agent</span></Link>
export function AuthLayout({children}){
  return <div className={s.auth}><header className={s.authTop}><Brand to="/login"/><div className={s.right}><ThemeToggle/><Link to="/portal" className={s.authLink}>Customer portal</Link></div></header><main className={cx(s.authMain,'authmain')}>{children}</main></div>
}
export const home=r=>r==='customer'?'/portal':'/'+r
const nav=role=>{
  const b=home(role)
  if(role==='customer')return [[b,'Submit a ticket',Home],[b+'/tickets','My tickets',LifeBuoy],[b+'/orders','Orders',ShoppingBag],[b+'/refunds','Refunds',RotateCcw],[b+'/chat','AI chat',MessageSquare],[b+'/profile','Profile',User]]
  return [[b,'Dashboard',LayoutDashboard,'Workspace'],[b+'/orders','Orders',ShoppingBag,'Workspace'],[b+'/refunds','Refunds',RotateCcw,'Workspace'],[b+'/tickets','Support Tickets',LifeBuoy,'Workspace'],[b+'/conversations','Conversations',MessageSquare,'Workspace'],[b+'/log','AI Action Log',ScrollText,'Automation'],...(role==='admin'?[[b+'/agents','Agents',Users,'Administration']]:[]),[b+'/profile','Profile',User,'Account']]
}
export function DashboardShell(){
  const {user,logout,tickets,refunds}=useApp(),toast=useToast(),go=useNavigate(),{pathname}=useLocation()
  const [open,setOpen]=useState(false),[min,setMin]=useState(false),[q,setQ]=useState('')
  const items=nav(user.role),b=home(user.role),groups=[...new Set(items.map(i=>i[3]))]
  const openT=tickets.filter(t=>t.status!=='Resolved').length,pendR=refunds.filter(r=>r.status==='Pending').length,todo=openT+pendR
  const count={[b+'/tickets']:openT,[b+'/refunds']:pendR}
  const closeBtn=useRef(),menuBtn=useRef()
  useEffect(()=>{setOpen(false)},[pathname])
  useEffect(()=>{const k=e=>{if(e.key==='Escape'&&open){setOpen(false);menuBtn.current?.focus()}};document.addEventListener('keydown',k);return()=>document.removeEventListener('keydown',k)},[open])
  useEffect(()=>{if(!open||matchMedia('(min-width:1024px)').matches)return;closeBtn.current?.focus();const o=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=o}},[open])
  const crumbs=pathname.split('/').filter(Boolean).slice(1)
  const label=p=>(items.find(i=>i[0].endsWith('/'+p))||[])[1]||p
  const search=e=>{e.preventDefault();go(b+'/tickets'+(q.trim()?'?q='+encodeURIComponent(q.trim()):''))}
  return <div className={cx(s.shell,min&&s.min)}><a href="#main" className={s.skip}>Skip to content</a>
    <aside className={cx(s.side,open&&s.open)} aria-label="Primary">
      <div className={s.sideTop}><Brand to={b}/><button type="button" ref={closeBtn} className={cx(s.icon,s.mobile)} onClick={()=>setOpen(false)} aria-label="Close menu"><X size={18}/></button></div>
      <nav className={s.sideBody} aria-label="Main">{groups.map(g=><div className={s.grp} key={g}><div className={s.grpLbl}>{g}</div>
        {items.filter(i=>i[3]===g).map(([to,name,I])=><NavLink key={to} to={to} end={to===b} title={min?name:undefined} className={({isActive})=>cx(s.link,isActive&&s.on)}><I size={18} aria-hidden="true"/><span className={s.lbl}>{name}</span>{count[to]>0&&<span className={cx(s.cnt,s.lbl)}>{count[to]}</span>}</NavLink>)}</div>)}</nav>
      <div className={s.sideFoot}><div className={s.me}><Avatar name={user.name} size={34}/><div className={cx(s.meTxt,s.lbl)}><b>{user.name}</b><span>{user.role}</span></div></div>
        <button type="button" className={cx(s.collapse,s.desk)} onClick={()=>setMin(!min)} aria-label={min?'Expand sidebar':'Collapse sidebar'}>{min?<PanelLeftOpen size={18}/>:<PanelLeftClose size={18}/>}<span className={s.lbl}>Collapse</span></button></div></aside>
    {open&&<div className={s.drawerScrim} onClick={()=>setOpen(false)} aria-hidden="true"/>}
    <div className={s.col}><header className={s.top}><button type="button" ref={menuBtn} className={cx(s.icon,s.mobile)} onClick={()=>setOpen(true)} aria-label="Open menu" aria-expanded={open}><Menu size={18}/></button>
      <nav aria-label="Breadcrumb" className={s.crumbs}><ol><li>{user.role==='admin'?'Admin':'Agent'} workspace</li>{(crumbs.length?crumbs:['']).map((c,i,a)=><li key={i} aria-current={i===a.length-1?'page':undefined}>{c?label(c):'Dashboard'}</li>)}</ol></nav>
      <form className={s.search} role="search" onSubmit={search}><Search size={16} aria-hidden="true"/><input aria-label="Search tickets" placeholder="Search tickets" value={q} onChange={e=>setQ(e.target.value)}/></form>
      <div className={s.right}><ThemeToggle/><Link to={b+'/tickets'} className={s.round} aria-label={todo===0?'Nothing needs attention':todo+(todo===1?' item needs':' items need')+' attention'}><Bell size={18} aria-hidden="true"/>{todo>0&&<span className={s.dotBadge} aria-hidden="true">{todo}</span>}</Link>
        <Dropdown label="Account menu" trigger={<><Avatar name={user.name}/><span className={s.uname}>{user.name}</span><ChevronDown size={16} aria-hidden="true"/></>} items={[{label:'Profile',icon:User,onClick:()=>go(b+'/profile')},{label:'Log out',icon:LogOut,onClick:()=>{logout();go('/portal');toast('You have been logged out','info')}},{label:'Reset demo data',icon:RotateCcw,onClick:resetDemo}]}/></div></header>
      <main id="main" className={s.main}><div key={pathname} className={s.page}><Outlet/></div></main></div></div>
}
export const Soon=({title})=><><PageHeader title={title} subtitle="This module is planned for a later task."/><EmptyState title="Coming soon" text="The layout and navigation are ready. The page content will be added next."/></>
export function CustomerLayout(){
  const {user,logout}=useApp(),toast=useToast(),go=useNavigate(),{pathname}=useLocation()
  const items=nav('customer').filter(i=>!i[0].endsWith('/profile')),bar=useRef()
  useEffect(()=>{bar.current?.querySelector('[aria-current=page]')?.scrollIntoView({inline:'center',block:'nearest'})},[pathname])
  const menu=user.guest?[{label:'Log in',icon:LogOut,onClick:()=>go('/login')},{label:'Create account',icon:User,onClick:()=>go('/register')},{label:'Staff login',icon:Users,onClick:()=>go('/staff/login')},{label:'Reset demo data',icon:RotateCcw,onClick:resetDemo}]
   :[{label:'Profile',icon:User,onClick:()=>go('/portal/profile')},{label:'Log out',icon:LogOut,onClick:()=>{logout();go('/portal');toast('You have been logged out','info')}},{label:'Reset demo data',icon:RotateCcw,onClick:resetDemo}]
  return <div className={s.cwrap}><a href="#main" className={s.skip}>Skip to content</a>
    <header className={s.cTop}><div className={s.cBar}><Brand to="/portal"/>
      <nav aria-label="Customer portal" className={s.cNav} ref={bar}>{items.map(([to,name])=><NavLink key={to} to={to} end={to==='/portal'} className={({isActive})=>cx(s.cLink,isActive&&s.cOn)}>{name}</NavLink>)}</nav>
      <div className={s.right}><ThemeToggle/><Dropdown label="Account menu" trigger={<><Avatar name={user.name}/><span className={s.uname}>{user.name}</span><ChevronDown size={16} aria-hidden="true"/></>} items={menu}/></div></div></header>
    <main id="main" className={s.cMain}><div key={pathname} className={s.page}><Outlet/></div></main></div>
}
