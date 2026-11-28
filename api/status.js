import{apiResponse}from'../server/vercel-handler.js';
export default{fetch(request){return apiResponse(request,new URL(request.url).searchParams.get('section')==='orders'?'orders-status':'status');}};
