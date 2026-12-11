import type { FastifyRequest } from 'fastify';
// Parse for authorization/affinity only; forward original JSON bytes to upstream.
export const nativeRequestBodies = new WeakMap<FastifyRequest, Buffer>();
export const nativeRequestAccounts = new WeakMap<FastifyRequest, string>();
