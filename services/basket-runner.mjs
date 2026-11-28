import {Contract,keccak256} from 'ethers';
import {BASKET_ABI,BASKET_BUILD,BASKET_SERVICE,BASKET_ROUTER} from '../shared/basket-orders.js';
import {readBasketVault,basketReferencePrices,prepareBasketExecution} from '../shared/basket-execution.js';
const same=(a,b)=>String(a||'').toLowerCase()===String(b||'').toLowerCase();
export function createBasketRunner({rpc,executor,json,artifact,quote,clock=Date.now}){
 const health={engine:null,mode:'awaiting-engine',acceptingPayments:false,watching:0,lastCheckAt:null,lastReason:'',error:''};
 let config,contract,scan=1n,cursor=0;const watch=new Set(),nextCheck=new Map();
 async function configure(){
  health.acceptingPayments=false;
  try{
   const c=await json('https://www.hoodset.space/data/basket-orders.json');
   if(c.version!==1||c.chainId!==4663)throw Error('Invalid Basket Orders manifest.');
   if(!c.engine){config=null;contract=null;health.engine=null;health.mode='awaiting-engine';return;}
   if(!same(c.executor,executor)||!same(c.router,BASKET_ROUTER)||c.servicePayment?.status!=='approved'||!same(c.servicePayment?.recipient,BASKET_SERVICE.recipient)||!same(c.servicePayment?.token,BASKET_SERVICE.token)||c.servicePayment?.amount!==String(BASKET_SERVICE.amount)||c.servicePayment?.credits!==100||c.servicePayment?.ledger!=='basket-orders')throw Error('Basket service tariff or executor mismatch.');
   if(keccak256(await rpc.getCode(c.engine))!==artifact.runtimeHash)throw Error('Basket engine runtime mismatch.');
   const engine=new Contract(c.engine,BASKET_ABI,rpc),[build,worker,recipient,amount,credits]=await Promise.all([engine.BUILD_ID(),engine.serviceExecutor(),engine.serviceRecipient(),engine.PACKAGE_HSET(),engine.PACKAGE_CREDITS()]);
   if(build!==BASKET_BUILD||!same(worker,executor)||!same(recipient,BASKET_SERVICE.recipient)||amount!==BASKET_SERVICE.amount||credits!==100n)throw Error('Basket onchain configuration mismatch.');
   if(!same(config?.engine,c.engine)){watch.clear();nextCheck.clear();scan=1n;cursor=0;}
   contract=engine;config=c;health.engine=c.engine.toLowerCase();health.error='';health.mode=c.executorActive?'ready':'inactive';
  }catch(e){config=null;contract=null;health.mode='unavailable';health.error=String(e.shortMessage||e.message).slice(0,180);}
 }
 function availability(canSend){health.acceptingPayments=!!contract&&config?.executorActive===true&&canSend;if(health.acceptingPayments)health.mode='running';else if(contract)health.mode='inactive';}
 async function next(block){
  if(!contract||!health.acceptingPayments)return null;
  const end=await contract.nextId({blockTag:block.number});
  for(let n=0;n<5&&scan<end;n++,scan++){const o=await contract.orders(scan,{blockTag:block.number});if(o.automatic&&o.active&&Number(o.expiresAt)>block.timestamp)watch.add(String(scan));}
  const ids=[...watch];health.watching=ids.length;
  for(let i=0;i<Math.min(ids.length,3);i++){
   const key=ids[(cursor+i)%ids.length];if((nextCheck.get(key)||0)>clock())continue;nextCheck.set(key,clock()+75000);health.lastCheckAt=clock();
   try{
    const id=BigInt(key),o=await contract.orders(id,{blockTag:block.number});
    if(!o.active||!o.automatic||Number(o.expiresAt)<=block.timestamp){watch.delete(key);continue;}
    if(await contract.executionCredits(o.owner,{blockTag:block.number})===0n){health.lastReason='Waiting for Basket Orders execution credits.';continue;}
    const v=await readBasketVault(rpc,o.vault,block.number),prices=await basketReferencePrices(v,json,clock);
    const p=await prepareBasketExecution({id,order:o,vault:v,prices,quote,clock});
    if(p.skip){health.lastReason=p.skip;continue;}
    health.lastReason='Complete quote satisfies the basket limit.';cursor=(cursor+i+1)%Math.max(1,ids.length);
    return {engine:config.engine,contract,id,prepared:p};
   }catch(e){health.lastReason=String(e.shortMessage||e.message).replace(/https?:\/\/\S+/g,'[endpoint]').slice(0,180);}
  }
  cursor=(cursor+3)%Math.max(1,ids.length);return null;
 }
 return {health,configure,availability,next};
}
