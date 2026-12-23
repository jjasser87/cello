import { useState } from 'react'
import {
  DEFAULT_EXPLAIN_MODE,
  isExplanationStale,
  renderExplanationHtml,
} from '../../lib/explanation'
import { formatPanelTimestamp } from '../../lib/formatTimestamp'
import type { WorkspaceApi } from '../../hooks/useWorkspace'
import type { ExplanationComment } from '../../types'

interface ExplainPanelProps {
  api: WorkspaceApi
  onAddressComments?: () => void
}

export function ExplainPanel({ api, onAddressComments }: ExplainPanelProps) {
  const { activeCell, updateExplanation, syncExplanationToCode, addExplanationComment } = api
  // Remount per cell so mode + draft comment reset without an effect.
  return (
    <ExplainPanelBody
      key={activeCell.id}
      cellId={activeCell.id}
      cellName={activeCell.name}
      code={activeCell.code}
      explanation={activeCell.explanation}
      explanationCodeHash={activeCell.explanationCodeHash}
      comments={activeCell.comments ?? []}
      updateExplanation={updateExplanation}
      syncExplanationToCode={syncExplanationToCode}
      addExplanationComment={addExplanationComment}
      onAddressComments={onAddressComments}
    />
  )
}

function ExplainPanelBody({
  cellId,
  cellName,
  code,
  explanation,
  explanationCodeHash,
  comments,
  updateExplanation,
  syncExplanationToCode,
  addExplanationComment,
  onAddressComments,
}: {
  cellId: string
  cellName: string
  code: string
  explanation: string
  explanationCodeHash?: string
  comments: ExplanationComment[]
  updateExplanation: WorkspaceApi['updateExplanation']
  syncExplanationToCode: WorkspaceApi['syncExplanationToCode']
  addExplanationComment: WorkspaceApi['addExplanationComment']
  onAddressComments?: () => void
}) {
  const [mode, setMode] = useState<'edit' | 'preview'>(DEFAULT_EXPLAIN_MODE)
  const [draftComment, setDraftComment] = useState('')
  const stale = isExplanationStale({ code, explanation, explanationCodeHash })

  const submitComment = () => {
    const body = draftComment.trim()
    if (!body) return
    addExplanationComment(cellId, body)
    setDraftComment('')
  }

  return (
    <div className="explain-panel">
      <div className="explain-toolbar">
        <div className="explain-mode" role="group" aria-label="Explanation mode">
          <button
            type="button"
            className={mode === 'edit' ? 'is-active' : ''}
            aria-pressed={mode === 'edit'}
            onClick={() => setMode('edit')}
          >
            Edit
          </button>
          <button
            type="button"
            className={mode === 'preview' ? 'is-active' : ''}
            aria-pressed={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            Preview
          </button>
        </div>
        {stale ? (
          <div className="explain-stale" role="status">
            <span
              className="explain-stale-mark"
              title="Cell code changed after this explanation was last updated"
            >
              Stale
            </span>
            <button
              type="button"
              className="explain-stale-sync"
              onClick={() => syncExplanationToCode(cellId)}
              title="Mark explanation as current for this source"
            >
              Mark current
            </button>
          </div>
        ) : null}
        <span className="muted small explain-cell-label" title={cellName}>
          {cellName}
        </span>
      </div>

      {mode === 'edit' ? (
        <textarea
          className="explain-editor"
          value={explanation}
          onChange={(event) => updateExplanation(cellId, event.target.value)}
          spellCheck={false}
          aria-label="Cell explanation Markdown"
          placeholder="## Purpose"
        />
      ) : (
        <div
          className="explain-preview"
          // Safe: renderExplanationHtml escapes raw HTML before light Markdown.
          dangerouslySetInnerHTML={{ __html: renderExplanationHtml(explanation) }}
        />
      )}

      <section className="explain-comments" aria-label="Explanation comments">
        <div className="explain-comments-header">
          <h3>Comments</h3>
          <span className="muted small">{comments.length}</span>
          {onAddressComments ? (
            <button
              type="button"
              className="ghost-block"
              onClick={onAddressComments}
            >
              Address comments
            </button>
          ) : null}
        </div>

        {comments.length === 0 ? (
          <p className="muted small explain-comments-empty">
            Leave feedback for focus auditing — later AI loops can read these.
          </p>
        ) : (
          <ul className="explain-comment-list">
            {comments.map((comment) => (
              <CommentItem key={comment.id} comment={comment} />
            ))}
          </ul>
        )}

        <div className="explain-compose">
          <input
            value={draftComment}
            onChange={(event) => setDraftComment(event.target.value)}
            placeholder="Add a comment…"
            aria-label="New explanation comment"
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitComment()
              }
            }}
          />
          <button
            type="button"
            className="primary"
            onClick={submitComment}
            disabled={!draftComment.trim()}
            aria-label="Add comment"
          >
            Add
          </button>
        </div>
      </section>
    </div>
  )
}

function CommentItem({ comment }: { comment: ExplanationComment }) {
  return (
    <li className="explain-comment">
      <div className="explain-comment-meta">
        <span className="explain-comment-author">{comment.author}</span>
        <time dateTime={new Date(comment.createdAt).toISOString()}>
          {formatPanelTimestamp(comment.createdAt)}
        </time>
      </div>
      <p className="explain-comment-body">{comment.body}</p>
    </li>
  )
}
