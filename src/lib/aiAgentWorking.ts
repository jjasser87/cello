/**
 * Visible Agent working state while a turn is in progress.
 *
 * The helper must show that the AI is working: the request was sent,
 * the model is thinking, or tools are running.
 */

export type AiAgentWorkingPhase = 'sent' | 'thinking' | 'tools'

export type AiAgentProgress = {
  phase: AiAgentWorkingPhase
  toolNames?: string[]
}

export function agentWorkingLabel(progress: AiAgentProgress | null): string {
  if (!progress) return ''
  if (progress.phase === 'sent') return 'Request sent'
  if (progress.phase === 'thinking') return 'AI is thinking…'
  const names = (progress.toolNames ?? []).filter(Boolean)
  if (names.length === 1) return `Running tools: ${names[0]}`
  if (names.length > 1) return `Running tools: ${names.join(', ')}`
  return 'Running tools…'
}
