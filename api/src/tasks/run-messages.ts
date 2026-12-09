/**
 * The read layer of a task run's content.
 *
 * A task run keeps its content on the run itself (`prompt`, `parts`), not in a conversation's messages.
 * Everything that reads a transcript — the export, read_conversation — expects messages, so this is the
 * one place that presents a task run as two: the prompt the task gave, and what the model produced.
 */
import { textPart, type MessagePart } from '@agents/shared/message-parts'

export interface StoredMessageLike {
  seq: number
  role: 'user' | 'assistant'
  parts: MessagePart[]
  runId?: string
}

/**
 * The message a task run gives the model: its task's title, then its prompt. The ONE place it is written, so the
 * run's transcript shows exactly what was sent. A run recorded before it kept its title shows its prompt alone.
 */
export const taskTurnText = (run: { prompt?: string, taskTitle?: string }): string =>
  run.taskTitle !== undefined ? `Planned task "${run.taskTitle}":\n\n${run.prompt ?? ''}` : (run.prompt ?? '')

/**
 * The task's own words beside the text the model reads: the model's text is framed in English, which is not what
 * a person reads in a run or in the conversation continuing it. A data part, so the model never sees it
 * (convertToModelMessages drops data parts), and the UI shows the task's title and prompt in its own words.
 */
export const TASK_PROMPT_PART = 'data-task-prompt'

const taskTurnParts = (run: { prompt?: string, taskTitle?: string }): MessagePart[] => [
  textPart(taskTurnText(run)),
  ...(run.taskTitle !== undefined
    ? [{ type: TASK_PROMPT_PART, data: { title: run.taskTitle, prompt: run.prompt ?? '' } } as MessagePart]
    : [])
]

export const runAsMessages = (run: { id: string, prompt?: string, taskTitle?: string, parts?: unknown[] }): StoredMessageLike[] => [
  { seq: 1, role: 'user', parts: taskTurnParts(run) },
  { seq: 2, role: 'assistant', parts: (run.parts ?? []) as MessagePart[], runId: run.id }
]
