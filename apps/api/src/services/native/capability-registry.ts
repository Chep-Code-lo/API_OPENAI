export const nativeFeatures = ['text', 'image_input', 'image_tool_output', 'file_input', 'function_calling', 'parallel_tool_calling', 'reasoning', 'encrypted_reasoning', 'web_search', 'manual_compaction', 'auto_compaction', 'streaming', 'websocket', 'session_resume', 'cancellation'] as const;
export function compatibilityReport(model?: string, providerId?: string) {
  return {
    providerId: providerId ?? null, model: model ?? null, authentication: 'official_api_key',
    transport: 'native_responses_passthrough',
    features: Object.fromEntries(nativeFeatures.map(feature => [feature, {
      status: 'NOT_VERIFIED',
      transportEvidence: 'Implemented passthrough; see Native Compatibility Test Suite for fixture-level assertions. Provider/model entitlement requires a live comparison.',
    }])),
    audio: { status: 'UNSUPPORTED', reason: 'Audio/realtime use separate official APIs, not this Responses transport.' },
    modelCatalog: { status: 'NOT_VERIFIED', reason: 'GET models is preserved as returned; standard API model lists are not a Codex-native catalog.' },
    automaticFallback: false,
  };
}
