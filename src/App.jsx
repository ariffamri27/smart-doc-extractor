import { useEffect, useState } from 'react'
import Uploader from './components/Uploader'
import Preview from './components/Preview'
import Results from './components/Results'
import Chat from './components/Chat'
import { prepareFile } from './fileUtils'
import { extractDocument, askDocument } from './api'

// Tukar link ni ke portfolio kau
const PORTFOLIO_URL = 'https://ariff-amri-portfolio.ariffamri.workers.dev'
const GITHUB_URL = 'https://github.com/ariffamri27/smart-doc-extractor'

export default function App() {
  const [file, setFile] = useState(null)
  const [doc, setDoc] = useState(null)
  const [status, setStatus] = useState('idle') // idle | extracting | done | error
  const [error, setError] = useState('')
  const [messages, setMessages] = useState([])
  const [chatBusy, setChatBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [provider, setProvider] = useState('')

  useEffect(() => () => file && URL.revokeObjectURL(file.previewUrl), [file])

  const run = async (rawFile) => {
    setError('')
    setDoc(null)
    setMessages([])
    try {
      const prepared = await prepareFile(rawFile)
      setFile(prepared)
      setStatus('extracting')
      setProgress('')
      const result = await extractDocument(prepared, setProgress)
      setDoc(result.document)
      setProvider(result.provider || '')
      setStatus('done')
    } catch (e) {
      setError(e.message)
      setStatus('error')
    }
  }

  const loadSample = async () => {
    try {
      const res = await fetch('/samples/sample-invoice.png')
      const blob = await res.blob()
      run(new File([blob], 'sample-invoice.png', { type: 'image/png' }))
    } catch {
      setError('Failed to load the sample document.')
    }
  }

  const reset = () => {
    setFile(null)
    setDoc(null)
    setMessages([])
    setError('')
    setStatus('idle')
  }

  const ask = async (question) => {
    const history = [...messages.filter((m) => !m.error), { role: 'user', content: question }]
    setMessages((m) => [...m, { role: 'user', content: question }])
    setChatBusy(true)
    try {
      const reply = await askDocument(doc, history)
      setMessages((m) => [...m, { role: 'assistant', content: reply }])
    } catch (e) {
      setMessages((m) => [...m, { role: 'assistant', content: e.message, error: true }])
    } finally {
      setChatBusy(false)
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="container topbar__inner">
          <a href="/" className="logo" onClick={(e) => { e.preventDefault(); reset() }}>
            <span className="logo__mark">◧</span> Smart Document Extractor
          </a>
          <nav className="topbar__links">
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>
            <a href={PORTFOLIO_URL} target="_blank" rel="noreferrer">Portfolio</a>
          </nav>
        </div>
      </header>

      <main className="container main">
        {!file && (
          <section className="intro">
            <p className="eyebrow mono">OCR + LLM</p>
            <h1>Turn any document into structured data, then chat with it.</h1>
            <p className="muted lead">
              Upload a receipt, invoice, letter or form. The AI reads it, works out what kind of document
              it is, pulls out the key details as JSON, and lets you ask questions about it.
            </p>
            {error && <p className="alert">{error}</p>}
            <Uploader onFile={run} onSample={loadSample} disabled={status === 'extracting'} />
            <ol className="steps">
              <li><strong>1. Upload</strong><span className="muted">Photo, scan or PDF</span></li>
              <li><strong>2. Extract</strong><span className="muted">Type, fields, tables and full text</span></li>
              <li><strong>3. Chat</strong><span className="muted">Ask questions in English or Malay</span></li>
            </ol>
          </section>
        )}

        {file && (
          <div className="workspace">
            <Preview file={file} onReset={reset} busy={status === 'extracting'} />

            <div className="workspace__right">
              {status === 'extracting' && (
                <div className="card loading">
                  <div className="spinner" />
                  <div>
                    <p><strong>Reading your document…</strong></p>
                    <p className="muted small">
                      {progress || 'The AI is identifying the document and extracting the details.'}
                    </p>
                  </div>
                </div>
              )}

              {status === 'error' && (
                <div className="card">
                  <p className="alert">{error}</p>
                  <button className="btn" onClick={reset}>Try another document</button>
                </div>
              )}

              {status === 'done' && doc && (
                <>
                  <Results doc={doc} provider={provider} />
                  <Chat doc={doc} messages={messages} onSend={ask} busy={chatBusy} />
                </>
              )}
            </div>
          </div>
        )}
      </main>

      <footer className="footer">
        <p className="muted small">
          Built by <a href={PORTFOLIO_URL} target="_blank" rel="noreferrer">Muhammad Ariff Amri</a> with React,
          Cloudflare Workers and Google Gemini.
        </p>
      </footer>
    </>
  )
}