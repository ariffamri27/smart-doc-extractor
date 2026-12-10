import { useEffect, useRef, useState } from 'react'
import Markdown from './Markdown'

const SUGGESTIONS = {
  default: ['Summarise this document in 3 points', 'What are the important dates?', 'Is anything missing or unclear?'],
  invoice: ['What is the total amount due?', 'When is the payment due?', 'Which item costs the most?'],
  receipt: ['How much did I spend in total?', 'How much tax was charged?', 'List all items bought'],
}

export default function Chat({ doc, messages, onSend, busy }) {
  const [input, setInput] = useState('')
  const endRef = useRef(null)
  const type = (doc.documentType || '').toLowerCase()
  const suggestions = SUGGESTIONS[type] || SUGGESTIONS.default

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages, busy])

  const send = (text) => {
    const q = text.trim()
    if (!q || busy) return
    setInput('')
    onSend(q)
  }

  return (
    <div className="card chat">
      <div className="chat__head">
        <h3>Chat with this document</h3>
        <p className="muted small">Ask in English or Bahasa Melayu.</p>
      </div>

      <div className="chat__messages">
        {messages.length === 0 && (
          <div className="suggestions">
            {suggestions.map((s) => (
              <button key={s} className="chip" onClick={() => send(s)} disabled={busy}>
                {s}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg msg--${m.role} ${m.error ? 'msg--error' : ''}`}>
            {m.role === 'assistant' ? <Markdown text={m.content} /> : m.content}
          </div>
        ))}
        {busy && (
          <div className="msg msg--assistant typing" aria-label="AI is typing">
            <span /><span /><span />
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        className="chat__form"
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask something about the document…"
          maxLength={1000}
          disabled={busy}
        />
        <button className="btn" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  )
}
