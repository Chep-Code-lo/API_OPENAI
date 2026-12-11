import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '@nexus/database';
import { decryptSecret } from '@nexus/security';
import { requireAuth } from '../middleware/auth.js';

export function recoveryRoutes(app:FastifyInstance,secret:string) {
  const summary={id:true,session:true,version:true,accountId:true,model:true,routing:true,transport:true,status:true,createdAt:true,expiresAt:true} as const;
  const sweep=setInterval(()=>{
    const where={expiresAt:{lte:new Date()}};
    void Promise.all([prisma.recoveryCheckpoint.deleteMany({where}),prisma.nativeProtocolHistory.deleteMany({where})])
      .catch(()=>app.log.warn('checkpoint_cleanup_unavailable'));
  },300000);
  sweep.unref(); app.addHook('onClose',async()=>{clearInterval(sweep);});
  app.get('/api/v1/recovery/checkpoints',{preHandler:requireAuth},async(req,reply)=>{
    const {offset}=z.object({offset:z.coerce.number().int().min(0).max(2048).default(0)}).parse(req.query);
    reply.header('Cache-Control','no-store');
    return {items:await prisma.recoveryCheckpoint.findMany({where:{ownerId:req.authUser!.id,expiresAt:{gt:new Date()}},select:summary,orderBy:[{createdAt:'desc'},{id:'desc'}],skip:offset,take:25})};
  });
  app.get('/api/v1/recovery/checkpoints/:id/context',{preHandler:requireAuth},async(req,reply)=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params);
    reply.header('Cache-Control','no-store');
    const where={ownerId:req.authUser!.id,expiresAt:{gt:new Date()}};
    const row=await prisma.recoveryCheckpoint.findFirst({where:{...where,id},select:{...summary,keyId:true}});
    if(!row)return reply.code(404).send({message:'Checkpoint unavailable.'});
    const versions=await prisma.recoveryCheckpoint.findMany({where:{...where,keyId:row.keyId,session:row.session,version:{lte:row.version}},select:{version:true,payload:true},orderBy:{version:'desc'},take:16});
    const history=versions.reverse().map(entry=>{
      const {fragments,tools,retries,contentAvailable,response,previous,errorCode,diagnostics}=JSON.parse(decryptSecret(entry.payload,secret));
      return {version:entry.version,fragments,tools,retries,contentAvailable,response,previous,errorCode,diagnostics};
    });
    return {checkpoint:row.id,history,notice:'Review these partial observations and copy relevant progress into a fresh client session. Check the workspace before repeating any action with an unknown outcome.'};
  });
}
