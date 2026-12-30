import type { CaptureRequest } from '../domain/v2/capture'
import { RECOGNITION_ROUTER_VERSION } from '../recognition/complexityRouter'
import { RECOGNITION_PIPELINE_VERSION } from '../recognition/modelGateway'
import { RECOGNITION_VALIDATOR_VERSION } from '../recognition/qualityValidator'
import { RECOGNITION_REPAIR_VERSION } from '../recognition/repair'
import type { RecognitionResult } from '../recognition/types'
import type { IntakeInput } from './intake'

type CaptureMetadata = Pick<CaptureRequest, 'provider' | 'modelName' | 'promptVersion' | 'pipelineVersion'>

// Keep the stored provider and the deferred executor tied to the same status at submission.
export function planIntakeRecognition(
  input: IntakeInput,
  status: 'checking' | 'connected' | 'unavailable',
  local: RecognitionResult,
  recognizeOnline: () => Promise<RecognitionResult>,
): { metadata: CaptureMetadata; execute: () => Promise<RecognitionResult> } {
  if (input.manualSuggestion) {
    return {
      metadata: { provider: 'manual', modelName: 'manual-entry', promptVersion: null, pipelineVersion: 'manual-entry-v1' },
      execute: async () => local,
    }
  }
  if (status !== 'connected' || (input.sourceType === 'link' && !input.content.trim())) {
    return {
      metadata: { provider: 'local-rules', modelName: 'local-rules', promptVersion: local.promptVersion, pipelineVersion: 'local-rules-v1' },
      execute: async () => local,
    }
  }
  return {
    metadata: {
      provider: 'deepseek', modelName: 'deepseek-v4-flash', promptVersion: local.promptVersion,
      pipelineVersion: `${RECOGNITION_PIPELINE_VERSION}|validator=${RECOGNITION_VALIDATOR_VERSION}|repair=${RECOGNITION_REPAIR_VERSION}|router=${RECOGNITION_ROUTER_VERSION}`,
    },
    execute: recognizeOnline,
  }
}
