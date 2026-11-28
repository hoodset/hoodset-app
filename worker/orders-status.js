import config from '../web/data/ladder-orders.json' with {type:'json'};
export async function orderServiceStatus({fetcher=fetch,clock=Date.now}={}){
 const url=config.executorStatusUrl;
 if(!url||!/^https:\/\/[a-z0-9-]+\.up\.railway\.app\/health$/.test(url))return {available:false,reason:'The persistent executor is not connected.'};
 const response=await fetcher(url,{signal:AbortSignal.timeout(12000),redirect:'manual',headers:{Accept:'application/json'}});
 if(!response.ok)throw Error('Order executor is unavailable. Funding and HSET payment stay disabled.');const raw=await response.text();if(raw.length>12000)throw Error('Invalid executor response.');const data=JSON.parse(raw);
 if(data.version!==2||!/^0x[0-9a-fA-F]{40}$/.test(data.executor)||!Number.isFinite(data.lastPollAt)||clock()-data.lastPollAt>90000||data.lastPollAt>clock()+30000)throw Error('Order executor heartbeat is stale or invalid.');
 return {available:true,...data,checkedAt:clock()};
}
