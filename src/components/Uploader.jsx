import { useRef, useState } from 'react'
import { ACCEPTED } from '../fileUtils'

export default function Uploader({ onFile, onSample, disabled }) {
  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)

  const handleFiles = (files) => {
    if (files?.[0]) onFile(files[0])
  }

  return (
    <div
      className={`dropzone ${dragging ? 'dropzone--active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (!disabled) handleFiles(e.dataTransfer.files)
      }}
    >
      <div className="dropzone__icon" aria-hidden>
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5M12 18v-6M9 15l3-3 3 3" />
        </svg>
      </div>
      <p className="dropzone__title">Drop a document here</p>
      <p className="muted small">PNG, JPG, WEBP or PDF · max 5 MB</p>
      <div className="dropzone__actions">
        <button className="btn" disabled={disabled} onClick={() => inputRef.current?.click()}>
          Choose file
        </button>
        <button className="btn btn--ghost" disabled={disabled} onClick={onSample}>
          Try a sample invoice
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED}
        hidden
        onChange={(e) => {
          handleFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <p className="dropzone__note small">
        Files are sent to an AI model for processing and are not stored. Please don't upload ID cards or
        other sensitive personal documents.
      </p>
    </div>
  )
}
