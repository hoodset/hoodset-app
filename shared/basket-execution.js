import {Contract,formatUnits,isAddress,keccak256} from 'ethers';
import {ALLOWED} from '../worker/assets.js';
import {BASKET_ROUTER,BASKET_ROUTER_HASH,minimumBasketShares} from './basket-orders.js';
import {allocateFunding,mintCapacity} from '../client/funding-math.js';
import {adjustedPrice} from '../client/finance.js';
import {openOceanInput,reviewOpenOcean} from './openocean.js';
export const VAULT_HASH='0xff6b4155860a506a2188d2bf92c001ab7362e8303cb304ed65243d64e5adc658';
const vaultABI=['function name() view returns(string)','function symbol() view returns(string)','function assets() view returns(address[])','function totalSupply() view returns(uint256)','function maxSupply() view returns(uint256)','function initialQuantities() view returns(uint256[])','function availableBalances() view returns(uint256[])'];
const assetABI=['function oraclePaused() view returns(bool)','function uiMultiplier() view returns(uint256)','function decimals() view returns(uint8)'];
const same=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
export async function readBasketVault(rpc,address,block){
 if(!isAddress(address||''))throw Error('Enter a valid existing vault address.');
 block??=await rpc.getBlockNumber();
 const [code,routerCode]=await Promise.all([rpc.getCode(address,block),rpc.getCode(BASKET_ROUTER,block)]);
 if(keccak256(code)!==VAULT_HASH||keccak256(routerCode)!==BASKET_ROUTER_HASH)throw Error('Vault or basket router does not match the published runtime.');
 const c=new Contract(address,vaultABI,rpc),at={blockTag:block};
 const [name,symbol,assets,supply,max,initial,available]=await Promise.all([c.name(at),c.symbol(at),c.assets(at),c.totalSupply(at),c.maxSupply(at),c.initialQuantities(at),c.availableBalances(at)]);
 const symbols=assets.map(a=>Object.keys(ALLOWED).find(s=>same(ALLOWED[s],a)));
 if(assets.length<2||assets.length>12||symbols.some(s=>!s)||new Set(symbols).size!==symbols.length||max<supply||initial.length!==assets.length||available.length!==assets.length)throw Error('The vault has an unsupported or incomplete composition.');
 const checks=Object.fromEntries(await Promise.all(symbols.map(async(s,i)=>{const t=new Contract(assets[i],assetABI,rpc);const [paused,multiplier,decimals]=await Promise.all([t.oraclePaused(at),t.uiMultiplier(at),t.decimals(at)]);return [s,{paused,multiplier,decimals:Number(decimals)}];})));
 for(const s of symbols)if(checks[s].paused||checks[s].decimals!==18||checks[s].multiplier<=0n)throw Error(s+': token is paused or its metadata is invalid.');
 return {address:address.toLowerCase(),name,symbol,assets:[...assets],symbols,supply,max,initial:[...initial],available:[...available],checks,block};
}
export async function basketReferencePrices(v,json,clock=Date.now){
 const [registry,data]=await Promise.all([json('https://www.hoodset.space/api/assets'),json('https://www.hoodset.space/api/prices?symbols='+v.symbols.join(','))]);
 const prices={};
 for(const s of v.symbols){const asset=registry.assets?.find(a=>a.tokenSymbol===s);if(!asset)throw Error(s+': canonical asset metadata is missing.');prices[s]=adjustedPrice(asset,data.prices?.find(p=>p.symbol===s)?.quote,v.checks[s],clock());if(!prices[s].ok)throw Error(s+': '+prices[s].error);}
 return prices;
}
export async function prepareBasketExecution({id,order,vault,prices,quote,clock=Date.now}){
 const now=clock();
 if(!order.active||Number(order.expiresAt)*1000<=now)return {skip:'Order completed, cancelled or expired.'};
 if(!same(order.vault,vault.address))throw Error('Order vault changed.');
 const required=minimumBasketShares(order.budget,order.maxPrice);
 if(required!==BigInt(order.minimumShares))throw Error('Order minimum does not match its price cap.');
 if(required>vault.max-vault.supply)return {skip:'The vault has insufficient remaining share capacity.'};
 const plan=allocateFunding(vault,formatUnits(order.budget,6),prices,now);
 const quotes=await Promise.all(vault.symbols.map(async(s,i)=>{
  const mark=prices[s],input={symbol:s,side:'buy',amount:String(plan.allocations[i]),slippageBps:100,taker:BASKET_ROUTER,reference:{symbol:s,at:mark.at,bid18:String(mark.bid18),ask18:String(mark.ask18),usdgUSD18:'1000000000000000000'}};
  const result=await quote(openOceanInput(input));reviewOpenOcean(result,input);return result;
 }));
 // Check references again after the last asynchronous provider request.
 allocateFunding(vault,formatUnits(order.budget,6),prices,clock());
 const minimum=mintCapacity(vault,quotes.map(q=>BigInt(q.minBuyAmount)));
 if(minimum<required)return {skip:'Executable basket price is above your limit.',minimumShares:minimum,requiredShares:required};
 const expiresAt=Math.min(clock()+90000,Number(order.expiresAt)*1000-1000,...quotes.map(q=>q.expiresAt));
 if(expiresAt<=clock()+5000)throw Error('Basket routes expired. Refresh the complete quote.');
 const routes=quotes.map((q,i)=>({amount:String(plan.allocations[i]),minimum:q.minBuyAmount,data:q.transaction.data}));
 return {method:'execute',args:[id,order.revision,minimum,routes,Math.floor(expiresAt/1000)],expiresAt,minimumShares:minimum,requiredShares:required,routes,allocations:plan.allocations,quotes,maxNetPrice:(BigInt(order.budget)*10n**30n+minimum-1n)/minimum};
}
