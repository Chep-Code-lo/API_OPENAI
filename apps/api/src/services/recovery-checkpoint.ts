import { createHmac, randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { prisma } from '@nexus/database';
import { redactSecrets, encryptSecret, decryptSecret } from '@nexus/security';
import { nativeRequestAccounts } from './native/protocol.js';

type Obj = Record<string, unknown>;
type Fragment = { kind: string; text: string };
type Trace = {
  ownerId: string; keyId: string; routing: string; session: string; request: string;
  model: string | null; visible: boolean; fragments: Fragment[]; tools: Record<string,string>;
  status?: string; transport?: string; retries: number; response?: string; previous?: string; saved?: string;
  diagnostics?: {provider: string; affinity: string; transport: string; history?: string; firstTextDeltaMs?: number; upstreamCode?: string};
};
const traces = new WeakMap<FastifyRequest, Trace>();
const record = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const digest = (key: string, value: string) => createHmac('sha256',key).update(value).digest('hex');
function visibleText(value: string) {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|auth\.json|ENCRYPTION_MASTER_KEY|TUNNEL_TOKEN|(?:access|refresh|id)[_-]?token|api[_-]?key\s*[:=]|password\s*[:=]|authorization\s*:/i.test(value)) return '[sensitive content omitted]';
  return redactSecrets(value.slice(0, 5000)).replace(/\b[A-Za-z0-9_+/=-]{32,}\b/g,'[redacted]').slice(0,1000);
}
function collect(t: Trace, values: unknown, secret: string) {
  const items = Array.isArray(values) ? values.slice(-32) : typeof values === 'string' ? [{role:'user',content:values}] : [];
  for (const raw of items) {
    const item = record(raw);
    if (typeof item.call_id === 'string') {
      const id = digest(secret,item.call_id);
      if (Object.keys(t.tools).length < 32 || id in t.tools) {
        if (item.type === 'function_call' || item.type === 'custom_tool_call') t.tools[id] ??= 'PENDING';
        if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') t.tools[id] = 'RESULT_RECEIVED';
      }
    }
    if (!t.visible) continue;
    const role = item.role;
    const add = (kind:string, v: unknown) => {
      if (typeof v === 'string' && v.trim()) t.fragments.push({kind,text:visibleText(v)});
    };
    if (role === 'user' || role === 'assistant') {
      if (Array.isArray(item.content)) {
        for (const part of item.content.slice(-8)) if (['input_text','output_text','text'].includes(String(record(part).type))) add(role,record(part).text);
      } else add(role,item.content);
    } else if (item.type === 'reasoning' && Array.isArray(item.summary)) {
      for (const part of item.summary.slice(-2)) if (record(part).type === 'summary_text') add('public_summary',record(part).text);
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') add('tool_result',item.output);
  }
  t.fragments=t.fragments.slice(-12);
}
export async function beginCheckpoint(req: FastifyRequest,key:{id:string;ownerId:string;automatic:boolean},secret:string) {
  const body=record(req.body);
  const header=req.headers['thread-id'] ?? req.headers['session-id'];
  const session=typeof header === 'string' && header.length<=1000 ? header : randomUUID();
  const trace: Trace={ownerId:key.ownerId,keyId:key.id,routing:key.automatic?'auto':'manual',session:digest(secret,key.id+':'+session),request:digest(secret,req.id),model:typeof body.model==='string' && /^[\w.:-]{1,150}$/.test(body.model)?body.model:null,visible:body.store!==false,fragments:[],tools:{},retries:0};
  if (typeof body.previous_response_id==='string') trace.previous=digest(secret,body.previous_response_id);
  if(typeof header !== 'string' && trace.previous) {
    try {
      const parent=await prisma.recoveryCheckpoint.findFirst({where:{ownerId:key.ownerId,keyId:key.id,responseRef:trace.previous,expiresAt:{gt:new Date()}},select:{session:true}});
      if(parent)trace.session=parent.session;
    } catch { req.log.warn({requestId:req.id},'checkpoint_lineage_unavailable'); }
  }
  collect(trace,body.input ?? body.messages,secret);
  traces.set(req,trace);
}
export function checkpointEvent(req:FastifyRequest,secret:string,status:string,transport:string,output?:unknown,response?:unknown) {
  const t=traces.get(req); if(!t)return;
  t.transport=transport;
  if(status==='retry') {t.retries++;return;}
  t.status=status==='completed' && t.retries?'automatically_recovered':status;
  if(typeof response==='string')t.response=digest(secret,response);
  if(output)collect(t,output,secret);
}
export function nativeDiagnostics(req:FastifyRequest, values: Partial<NonNullable<Trace['diagnostics']>>) {
  const trace=traces.get(req);
  if (trace) trace.diagnostics={provider:'native',affinity:'unknown',transport:'http',...trace.diagnostics,...values};
}
export function recoveryStatus(code:number,message:string) {
  if (/out of credits|insufficient_quota|exhausted its provider quota/i.test(message))return 'quota_exhausted';
  if (/network|connection failed/i.test(message))return 'network_failure';
  if (/stream interrupted|disconnected|cancelled/i.test(message))return 'interrupted';
  if(code===409 || /cannot replay|persisted response replay|could not be verified|checkpoint/i.test(message))return 'new_client_session_required';
  if(code===429)return 'rate_limited';
  if(code===401 || code===403)return 'authorization_required';
  if(code===404)return 'reference_unavailable';
  if(code===501)return 'unsupported_recovery';
  if(code===408 || code===504)return 'timeout';
  if(code>=500)return 'upstream_or_transport_failure';
  return 'request_failed';
}
let active=0;
export async function saveCheckpoint(req: FastifyRequest, secret:string,statusCode:number) {
  const t=traces.get(req);
  if(!t || t.saved || active>=6)return t?.saved;
  active++;
  try {
    const status=req.gatewayError || statusCode>=400 ? recoveryStatus(statusCode,req.gatewayError?.message ?? '') : t.status ?? 'outcome_unknown';
    const now=new Date();
    const result=await prisma.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(707245119)`;
      const scope={keyId:t.keyId,session:t.session};
      const duplicate=await tx.recoveryCheckpoint.findUnique({where:{keyId_session_request:{...scope,request:t.request}}});
      if(duplicate)return duplicate.id;
      await tx.recoveryCheckpoint.deleteMany({where:{expiresAt:{lte:now}}});
      const prev=await tx.recoveryCheckpoint.findFirst({where:scope,orderBy:{version:'desc'}});
      const signatures=t.fragments.map(f=>digest(secret,JSON.stringify(f)));
      const recent:string[]=prev ? JSON.parse(decryptSecret(prev.payload,secret)).recent ?? [] : [];
      const payload=encryptSecret(JSON.stringify({
        errorCode:req.gatewayError?.code?.slice(0,64),
        diagnostics:t.diagnostics,
        recent:[...new Set([...recent,...signatures])].slice(-64),
        fragments:t.fragments.filter((_,i)=>!recent.includes(signatures[i]!)),
        tools:t.tools,contentAvailable:t.visible,retries:t.retries,response:t.response,previous:t.previous,
      }),secret);
      const row=await tx.recoveryCheckpoint.create({data:{...scope,ownerId:t.ownerId,request:t.request,version:(prev?.version??0)+1,accountId:nativeRequestAccounts.get(req),model:t.model,routing:t.routing,transport:t.transport,status,responseRef:t.response,payload,expiresAt:new Date(+now+86400000)}});
      await tx.$executeRaw`DELETE FROM "RecoveryCheckpoint" WHERE id IN (SELECT id FROM "RecoveryCheckpoint" ORDER BY "createdAt" DESC,id DESC OFFSET 2048)`;
      return row.id;
    },{timeout:5000});
    t.saved=result;
    return result;
  }catch {req.log.warn({requestId:req.id},'checkpoint_write_unavailable');}
  finally{active--;}
}
