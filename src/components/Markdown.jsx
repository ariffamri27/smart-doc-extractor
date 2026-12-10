// Penukar markdown ringkas untuk jawapan chat: **bold**, `code`, senarai dan perenggan.
// Tak guna dangerouslySetInnerHTML, jadi selamat dari HTML injection.
function inline(text, keyPrefix) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={`${keyPrefix}-${i}`}>{p.slice(2, -2)}</strong>
    if (p.startsWith('`') && p.endsWith('`')) return <code key={`${keyPrefix}-${i}`}>{p.slice(1, -1)}</code>
    return p
  })
}

export default function Markdown({ text }) {
  const blocks = []
  let list = null

  text.split('\n').forEach((raw, i) => {
    const line = raw.trimEnd()
    const bullet = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/)
    if (bullet) {
      const ordered = /^\s*\d/.test(line)
      if (!list || list.ordered !== ordered) {
        list = { ordered, items: [] }
        blocks.push(list)
      }
      list.items.push(inline(bullet[1], `li${i}`))
      return
    }
    list = null
    if (line.trim() === '') return
    const heading = line.match(/^#{1,6}\s+(.*)$/)
    blocks.push({ p: inline(heading ? heading[1] : line, `p${i}`), heading: !!heading })
  })

  return (
    <div className="md">
      {blocks.map((b, i) => {
        if (b.items) {
          const Tag = b.ordered ? 'ol' : 'ul'
          return (
            <Tag key={i}>
              {b.items.map((it, j) => (
                <li key={j}>{it}</li>
              ))}
            </Tag>
          )
        }
        return b.heading ? <p key={i}><strong>{b.p}</strong></p> : <p key={i}>{b.p}</p>
      })}
    </div>
  )
}
