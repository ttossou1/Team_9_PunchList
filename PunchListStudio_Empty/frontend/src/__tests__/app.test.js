import {describe,it,expect,vi,beforeEach} from 'vitest';
import {screen,within,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const auth=vi.hoisted(()=>({session:{access_token:'tok'}}));
vi.mock('../supabaseClient',()=>({supabase:{auth:{
  getSession:async()=>({data:{session:auth.session}}),
  onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
  signInWithPassword:async()=>({data:{session:{access_token:'tok'}},error:null}),
  signOut:async()=>({})}}}));
vi.mock('../PdfCanvas',()=>({PdfCanvas:()=>null,SecureImage:()=>null}));

const task=(i,o={})=>({id:'t'+i,title:'Cracked tile '+i,status:'Open',type:'Issue',location_text:'Room '+i,sheet_id:'s1',pin_page:0,pin_x:.3,pin_y:.4,created_at:'2026-11-01T10:00:00Z',color:'#64748b',...o});
const overview={role:'Admin',sheets:[{id:'s1',name:'A101 Floor Plan',pages:1,version:1}],punch_lists:[],tags:[],types:[{name:'Issue'}],locations:[],members:[{id:'u1',name:'Eli R',email:'e@x.com',role:'Admin'}],counts:[{n:2}]};
let routes,calls;
const res=(body,status=200)=>({ok:status<400,status,headers:{get:()=>'application/json'},json:async()=>body});
function setup(over={}){
  calls=[];
  routes={'/auth/me':()=>({id:'u1',name:'Eli R'}),'/projects':()=>[{id:'p1',name:'Demo'}],'/projects/p1/overview':()=>overview,
    '/projects/p1/tasks':()=>[task(1),task(2)],'/projects/p1/bookmarks':()=>[],'/sheets/s1/markups':()=>[],...over};
  vi.stubGlobal('fetch',vi.fn(async(url,opt={})=>{const p=String(url).replace(/^\/api/,'').split('?')[0];calls.push([opt.method||'GET',p,String(url)]);
    const f=routes[p];if(!f)return res({detail:'not mocked '+p},404);const out=await f(opt);return out&&out.__status?res(out.body,out.__status):res(out)}));
}
async function boot(){vi.resetModules();document.body.innerHTML='<div id="root"></div>';return import('../LegacyApp.js')}
const openTab=async n=>userEvent.click(await screen.findByRole('button',{name:new RegExp(n)}));

beforeEach(()=>{localStorage.clear();auth.session={access_token:'tok'};setup()});

describe('auth',()=>{
  it('shows the sign-in form when there is no session',async()=>{auth.session=null;await boot();
    expect(await screen.findByRole('button',{name:/sign in/i})).toBeInTheDocument();expect(screen.getByLabelText('Email')).toBeInTheDocument()});
  it('goes back to sign-in when the API says the session expired',async()=>{setup({'/projects':()=>({__status:401,body:{detail:'expired'}})});await boot();
    expect(await screen.findByRole('button',{name:/sign in/i})).toBeInTheDocument()});
});

describe('loading and error states',()=>{
  it('shows a loading state, then the workspace',async()=>{let go;const gate=new Promise(r=>go=r);
    setup({'/projects':async()=>{await gate;return [{id:'p1',name:'Demo'}]}});await boot();
    expect(await screen.findByRole('status')).toHaveTextContent(/loading/i);
    go();expect(await screen.findByRole('button',{name:'Cracked tile 1, Open'})).toBeInTheDocument();
    expect(screen.queryByText(/Loading your project/)).toBeNull()});
  it('shows an error with Try again when projects fail to load, then recovers',async()=>{let fail=true;
    setup({'/projects':()=>fail?{__status:500,body:{detail:'Database down'}}:[{id:'p1',name:'Demo'}]});await boot();
    expect(await screen.findByRole('alert')).toHaveTextContent('Database down');
    fail=false;await userEvent.click(screen.getByRole('button',{name:'Try again'}));
    expect(await screen.findByRole('button',{name:'Cracked tile 1, Open'})).toBeInTheDocument()});
  it('shows the empty state when no tasks match',async()=>{setup({'/projects/p1/tasks':()=>[]});await boot();await openTab('Tasks');
    expect(await screen.findByText('No matching tasks')).toBeInTheDocument()});
  it('shows the empty bookmarks state',async()=>{await boot();await openTab('Bookmarks');expect(await screen.findByText('No bookmarks yet')).toBeInTheDocument()});
});

describe('task register',()=>{
  it('lists tasks with labelled cells for the mobile card layout',async()=>{await boot();await openTab('Tasks');
    const row=(await screen.findByText('Cracked tile 1')).closest('tr');
    expect(within(row).getByText('Room 1')).toHaveAttribute('data-label','Location');
    expect(row.querySelector('td[data-label="Status"]')).toBeTruthy()});
  it('persists filters per project and restores them on reload',async()=>{await boot();await openTab('Tasks');
    await userEvent.selectOptions(await screen.findByLabelText('Filter by status'),'Closed');
    await waitFor(()=>expect(JSON.parse(localStorage.getItem('pl_filters_p1')).filterStatus).toBe('Closed'));
    await boot();await openTab('Tasks');expect(await screen.findByLabelText('Filter by status')).toHaveValue('Closed')});
  it('sends the filters to the API',async()=>{await boot();await openTab('Tasks');
    await userEvent.selectOptions(await screen.findByLabelText('Filter by status'),'Closed');
    await waitFor(()=>expect(calls.some(c=>c[1]==='/projects/p1/tasks'&&c[2].includes('status=Closed'))).toBe(true))});
  it('lists bookmarked tasks',async()=>{setup({'/projects/p1/bookmarks':()=>[task(1)]});await boot();await openTab('Bookmarks');
    expect(await screen.findByText('Cracked tile 1')).toBeInTheDocument()});
});

describe('accessibility',()=>{
  it('marks the current page in the nav and labels icon buttons',async()=>{await boot();await openTab('Tasks');
    expect(screen.getByRole('navigation',{name:'Main'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:/Tasks/})).toHaveAttribute('aria-current','page');
    expect(screen.getByRole('button',{name:'Sign out'})).toBeInTheDocument();expect(screen.getByRole('button',{name:'Create project'})).toBeInTheDocument()});
  it('gives pins an accessible name',async()=>{await boot();
    expect(await screen.findByRole('button',{name:'Cracked tile 1, Open'})).toBeInTheDocument()});
  it('lets keyboard users place a pin',async()=>{await boot();
    await userEvent.click(await screen.findByRole('button',{name:/Place issue/}));
    const layer=screen.getByRole('group',{name:/Drawing sheet/});layer.focus();await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('button',{name:'Create task'})).toBeInTheDocument()});
  it('announces errors to screen readers',async()=>{await boot();await userEvent.click(await screen.findByRole('button',{name:/Place issue/}));
    screen.getByRole('group',{name:/Drawing sheet/}).focus();await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('button',{name:/Create task/}));
    expect(await screen.findByRole('alert')).toHaveTextContent(/title/i)});
});

describe('helpers',()=>{
  it('formats and escapes values',async()=>{const m=await boot();
    expect(m.qs({a:1,b:'',c:null,d:'x y'})).toBe('a=1&d=x+y');
    expect(m.fmt('2026-11-01T10:00:00Z')).toBe('2026-11-01 10:00');
    expect(m.initials('Cracked tile')).toBe('CT');expect(m.initials('solo')).toBe('SO');
    expect(m.safeHex('#12abEF')).toBe('#12abEF');expect(m.safeHex('red;x')).toBe('#64748b');
    expect(m.statusClass('Closed')).toBe('closed');expect(m.statusClass('In Review/Pending')).toBe('review');expect(m.statusClass('Open')).toBe('open')});
  it('falls back to empty filters on corrupt storage',async()=>{const m=await boot();localStorage.setItem('pl_filters_x','{bad');
    expect(m.loadFilters('x').filterStatus).toBe('');
    m.saveFilters('x',{filterStatus:'Open',showArchive:true});expect(m.loadFilters('x')).toMatchObject({filterStatus:'Open',showArchive:true})});
});
