import { useState } from 'react'

const TABS = ['Overview', 'Tables', 'Full text', 'JSON']

const PROVIDER_LABEL = { gemini: 'Google Gemini', 'workers-ai': 'Cloudflare Workers AI' }

export default function Results({ doc, provider }) {
  const [tab, setTab] = useState('Overview')
  const [copied, setCopied] = useState(false)
  const jsonText = JSON.stringify(doc, null, 2)

  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // clipboard tak dibenarkan
    }
  }

  const download = () => {
    const blob = new Blob([jsonText], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${(doc.title || 'document').replace(/[^\w-]+/g, '_')}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <div className="card results">
      <div className="results__head">
        <div>
          <div className="badges">
            <span className="badge badge--accent">{doc.documentType}</span>
            {doc.language && <span className="badge">{doc.language}</span>}
            <span className={`badge badge--${doc.confidence}`}>{doc.confidence} confidence</span>
          </div>
          <h2 className="results__title">{doc.title}</h2>
          {provider && <p className="muted small provider">Read by {PROVIDER_LABEL[provider] || provider}</p>}
        </div>
      </div>

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={`tab ${tab === t ? 'tab--active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t}
            {t === 'Tables' && doc.tables?.length > 0 && <span className="tab__count">{doc.tables.length}</span>}
          </button>
        ))}
      </div>

      <div className="tab-panel">
        {tab === 'Overview' && (
          <>
            <p className="summary">{doc.summary}</p>
            <dl className="fields">
              {doc.fields?.map((f, i) => (
                <div key={i} className="field">
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}

        {tab === 'Tables' &&
          (doc.tables?.length ? (
            doc.tables.map((t, i) => (
              <div key={i} className="table-wrap">
                {t.title && <p className="table-title">{t.title}</p>}
                <table>
                  <thead>
                    <tr>{t.headers.map((h, j) => <th key={j}>{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {t.rows.map((r, j) => (
                      <tr key={j}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))
          ) : (
            <p className="muted">No tables found in this document.</p>
          ))}

        {tab === 'Full text' && (
          <>
            <div className="panel-actions">
              <button className="btn btn--ghost btn--small" onClick={() => copy(doc.fullText)}>
                {copied ? 'Copied!' : 'Copy text'}
              </button>
            </div>
            <pre className="fulltext">{doc.fullText}</pre>
          </>
        )}

        {tab === 'JSON' && (
          <>
            <div className="panel-actions">
              <button className="btn btn--ghost btn--small" onClick={() => copy(jsonText)}>
                {copied ? 'Copied!' : 'Copy JSON'}
              </button>
              <button className="btn btn--ghost btn--small" onClick={download}>
                Download .json
              </button>
            </div>
            <pre className="code">{jsonText}</pre>
          </>
        )}
      </div>
    </div>
  )
}
