import {Interface,ContractFactory,isAddress} from 'ethers';
import {decimal} from '../client/finance.js';
import {ORDER_SERVICE} from './ladder-orders.js';
import {USDG} from '../worker/assets.js';
export const BASKET_ROUTER='0x256aa32b5d9c709e1588d21ff80a31b0f6446672';
export const BASKET_ROUTER_HASH='0x03fdafa385dbfe67235011d471822273e3a2c84fac5ab305058959db602df5a2';
export const BASKET_BUILD="0xc3e43a0df398da4533f4c5949b10c5d40abd6c8c1c7da041420c8298edda9f28";
export const BASKET_SERVICE=ORDER_SERVICE;
export const BASKET_ABI=[
 'function BUILD_ID() view returns(bytes32)',
 'function ROUTER() view returns(address)',
 'function ROUTER_RUNTIME_HASH() view returns(bytes32)',
 'function serviceExecutor() view returns(address)',
 'function serviceRecipient() view returns(address)',
 'function PACKAGE_HSET() view returns(uint256)',
 'function PACKAGE_CREDITS() view returns(uint256)',
 'function totalEscrow() view returns(uint256)',
 'function nextId() view returns(uint256)',
 'function orders(uint256) view returns(address owner,address vault,uint256 budget,uint256 maxPrice,uint256 minimumShares,uint64 expiresAt,bool active,bool automatic,uint256 revision)',
 'function fills(uint256) view returns(uint256 spent,uint256 shares,uint64 blockNumber)',
 'function ownedCount(address) view returns(uint256)',
 'function ownedId(address,uint256) view returns(uint256)',
 'function automaticCount(address) view returns(uint256)',
 'function executionCredits(address) view returns(uint256)',
 'function executionsUsed(address) view returns(uint256)',
 'function buyCredits(uint16)',
 'function open(address vault,uint256 budget,uint256 maxPrice,uint64 expiresAt,bool automatic) returns(uint256)',
 'function cancel(uint256 id)',
 'function execute(uint256 id,uint256 revision,uint256 minimumShares,(uint256 amount,uint256 minimum,bytes data)[] routes,uint256 deadline)',
 'event CreditsPurchased(address indexed account,address indexed recipient,uint256 hset,uint256 credits)',
 'event Opened(uint256 indexed id,address indexed owner,address indexed vault,uint256 budget,uint256 maxPrice,uint256 minimumShares,uint64 expiresAt,bool automatic)',
 'event Filled(uint256 indexed id,address indexed owner,address indexed vault,uint256 spent,uint256 shares,uint256 unspent,uint256[] componentRefunds)',
 'event Cancelled(uint256 indexed id,address indexed owner,uint256 returnedUSDG)',
 'event ExecutionCharged(address indexed account,uint256 indexed id,uint256 credits)'
];
export const BASKET_IFACE=new Interface(BASKET_ABI);
export function basketServiceReady(config,health,now=Date.now()){
 const same=(a,b)=>String(a||'').toLowerCase()===String(b||'').toLowerCase();
 return isAddress(config?.engine||'')&&config.executorActive===true&&config.chainId===4663&&config.servicePayment?.status==='approved'&&config.servicePayment?.ledger==='basket-orders'&&config.servicePayment?.amount===String(BASKET_SERVICE.amount)&&health?.available===true&&Number.isFinite(health.checkedAt)&&now-health.checkedAt<90000&&health.checkedAt<=now+30000&&Number.isFinite(health.lastPollAt)&&now-health.lastPollAt<90000&&health.lastPollAt<=now+30000&&same(health.executor,config.executor)&&same(health.basket?.engine,config.engine)&&health.basket?.mode==='running'&&health.basket?.acceptingPayments===true;
}
export function minimumBasketShares(budget,maxPrice){
 budget=BigInt(budget);maxPrice=BigInt(maxPrice);
 if(budget<1000000n||budget>1000000000000n||maxPrice<=0n||maxPrice>10n**30n)throw Error('Use 1–1,000,000 USDG and a positive price up to 1 trillion USDG per share.');
 return (budget*10n**30n+maxPrice-1n)/maxPrice;
}
export function basketOrderPlan(input,now=Date.now()){
 if(!isAddress(input.vault||''))throw Error('Choose an existing HOODSET vault address.');
 const budget=decimal(input.budget,6),maxPrice=decimal(input.maxPrice,18),minimumShares=minimumBasketShares(budget,maxPrice),days=Number(input.days);
 if(!Number.isInteger(days)||days<1||days>90)throw Error('Expiry must be 1–90 days.');
 return {vault:input.vault.toLowerCase(),budget,maxPrice,minimumShares,expiresAt:Math.floor(now/1000)+days*86400,automatic:input.automatic!==false};
}
export async function basketDeployment(artifact,executor){
 if(!isAddress(executor)||!artifact.bytecode||artifact.contractName!=='HoodsetBasketOrders')throw Error('Verified Basket Orders build is required.');
 return new ContractFactory(artifact.abi,artifact.bytecode).getDeployTransaction(executor,BASKET_SERVICE.recipient);
}
export function basketTransaction(r){
 if(!isAddress(r.engine||''))throw Error('Basket engine is missing.');
 let data;
 if(r.kind==='basketOrder.approval'||r.kind==='basketOrder.hsetApproval')return {to:r.kind==='basketOrder.approval'?USDG:BASKET_SERVICE.token,data:new Interface(['function approve(address,uint256)']).encodeFunctionData('approve',[r.engine,r.amount]),value:0n};
 if(r.kind==='basketOrder.credits')data=BASKET_IFACE.encodeFunctionData('buyCredits',[1]);
 else if(r.kind==='basketOrder.open'){if(typeof r.automatic!=='boolean')throw Error('Explicit automatic execution consent is required.');data=BASKET_IFACE.encodeFunctionData('open',[r.vault,r.budget,r.maxPrice,r.expiresAt,r.automatic]);}
 else if(r.kind==='basketOrder.cancel')data=BASKET_IFACE.encodeFunctionData('cancel',[r.id]);
 else throw Error('Unknown Basket Orders transaction.');
 return {to:r.engine,data,value:0n};
}
export function basketOrderReceipt(receipt,r){
 const same=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
 const approval=r.kind==='basketOrder.approval'||r.kind==='basketOrder.hsetApproval',target=approval?(r.kind==='basketOrder.approval'?USDG:BASKET_SERVICE.token):r.engine;
 if(receipt.status!==1||!same(receipt.from,r.account)||!same(receipt.to,target))throw Error('Basket order receipt belongs to another request.');
 if(approval){const abi=new Interface(['event Approval(address indexed owner,address indexed spender,uint256 value)']);const matches=receipt.logs.flatMap(l=>{if(!same(l.address,target))return [];try{const e=abi.parseLog(l);return e&&same(e.args.owner,r.account)&&same(e.args.spender,r.engine)&&e.args.value===BigInt(r.amount)?[e]:[];}catch{return [];}});if(matches.length!==1)throw Error('Exact token permission could not be verified.');return {kind:r.kind,hash:receipt.hash,block:receipt.blockNumber};}
 const expected=r.kind==='basketOrder.open'?'Opened':r.kind==='basketOrder.cancel'?'Cancelled':r.kind==='basketOrder.credits'?'CreditsPurchased':null;
 if(!expected)return {kind:r.kind,hash:receipt.hash,block:receipt.blockNumber};
 const events=receipt.logs.flatMap(l=>{if(!same(l.address,r.engine))return [];try{const p=BASKET_IFACE.parseLog(l);return p?.name===expected?[p]:[];}catch{return [];}});
 if(events.length!==1)throw Error('Expected exactly one matching Basket Orders event.');
 const e=events[0].args;
 if(expected==='Opened'&&(!same(e.owner,r.account)||!same(e.vault,r.vault)||e.budget!==BigInt(r.budget)||e.maxPrice!==BigInt(r.maxPrice)||e.minimumShares!==minimumBasketShares(r.budget,r.maxPrice)||Number(e.expiresAt)!==r.expiresAt||e.automatic!==r.automatic))throw Error('Created order differs from the reviewed budget, vault or limit.');
 if(expected==='Cancelled'&&(!same(e.owner,r.account)||e.id!==BigInt(r.id)||e.returnedUSDG!==BigInt(r.amount)))throw Error('Cancellation does not match the returned budget.');
 if(expected==='CreditsPurchased'&&(!same(e.account,r.account)||!same(e.recipient,BASKET_SERVICE.recipient)||e.hset!==BASKET_SERVICE.amount||e.credits!==100n))throw Error('Basket credits do not match the reviewed payment.');
 return {kind:r.kind,hash:receipt.hash,block:receipt.blockNumber,id:e.id===undefined?null:String(e.id)};
}
