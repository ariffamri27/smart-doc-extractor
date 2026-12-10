export default function Preview({ file, onReset, busy }) {
  return (
    <div className="card preview">
      <div className="preview__head">
        <p className="mono small truncate" title={file.name}>{file.name}</p>
        <button className="btn btn--ghost btn--small" onClick={onReset} disabled={busy}>
          New document
        </button>
      </div>
      <div className="preview__body">
        {file.isPdf ? (
          <iframe src={file.previewUrl} title="PDF preview" />
        ) : (
          <img src={file.previewUrl} alt="Uploaded document" />
        )}
        {busy && (
          <div className="scan" aria-hidden>
            <div className="scan__line" />
          </div>
        )}
      </div>
    </div>
  )
}
