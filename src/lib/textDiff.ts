export interface DiffSegment {
  type: 'equal' | 'del' | 'ins'
  text: string
}

export interface DiffRow {
  type: 'equal' | 'delete' | 'insert' | 'modify'
  oldText?: string
  newText?: string
  /** Inline segments for a modified line (used by both the old and new rendering). */
  segments?: DiffSegment[]
}

function splitLines(text: string): string[] {
  const lines = (text || '').replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

type LineOp = { type: 'equal' | 'delete' | 'insert'; text: string }

/**
 * Classic LCS line diff. Bounded so a pathological pair of very different
 * multi-thousand-line inputs degrades to a block replace instead of freezing.
 */
function diffLines(oldLines: string[], newLines: string[]): LineOp[] {
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++
  let endOld = oldLines.length
  let endNew = newLines.length
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld--
    endNew--
  }

  const ops: LineOp[] = []
  for (let i = 0; i < start; i++) ops.push({ type: 'equal', text: oldLines[i] })

  const midOld = oldLines.slice(start, endOld)
  const midNew = newLines.slice(start, endNew)
  const n = midOld.length
  const m = midNew.length

  if (n === 0) {
    for (const line of midNew) ops.push({ type: 'insert', text: line })
  } else if (m === 0) {
    for (const line of midOld) ops.push({ type: 'delete', text: line })
  } else if (n * m > 1_500_000) {
    for (const line of midOld) ops.push({ type: 'delete', text: line })
    for (const line of midNew) ops.push({ type: 'insert', text: line })
  } else {
    const cols = m + 1
    const dp = new Uint32Array((n + 1) * cols)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * cols + j] =
          midOld[i] === midNew[j]
            ? dp[(i + 1) * cols + j + 1] + 1
            : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'equal', text: midOld[i] })
        i++
        j++
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        ops.push({ type: 'delete', text: midOld[i] })
        i++
      } else {
        ops.push({ type: 'insert', text: midNew[j] })
        j++
      }
    }
    while (i < n) ops.push({ type: 'delete', text: midOld[i++] })
    while (j < m) ops.push({ type: 'insert', text: midNew[j++] })
  }

  for (let i = endOld; i < oldLines.length; i++) ops.push({ type: 'equal', text: oldLines[i] })
  return ops
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = []
  for (const segment of segments) {
    if (!segment.text) continue
    const last = merged[merged.length - 1]
    if (last && last.type === segment.type) last.text += segment.text
    else merged.push({ ...segment })
  }
  return merged
}

/** Character-level inline diff for a replaced line. */
export function diffChars(oldLine: string, newLine: string): DiffSegment[] {
  if (oldLine === newLine) return oldLine ? [{ type: 'equal', text: oldLine }] : []
  const a = Array.from(oldLine)
  const b = Array.from(newLine)

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const segments: DiffSegment[] = []
  if (start > 0) segments.push({ type: 'equal', text: a.slice(0, start).join('') })

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const n = midA.length
  const m = midB.length

  if (n === 0) {
    if (m > 0) segments.push({ type: 'ins', text: midB.join('') })
  } else if (m === 0) {
    segments.push({ type: 'del', text: midA.join('') })
  } else if (n * m > 250_000) {
    segments.push({ type: 'del', text: midA.join('') })
    segments.push({ type: 'ins', text: midB.join('') })
  } else {
    const cols = m + 1
    const dp = new Uint32Array((n + 1) * cols)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * cols + j] =
          midA[i] === midB[j] ? dp[(i + 1) * cols + j + 1] + 1 : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        segments.push({ type: 'equal', text: midA[i] })
        i++
        j++
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        segments.push({ type: 'del', text: midA[i] })
        i++
      } else {
        segments.push({ type: 'ins', text: midB[j] })
        j++
      }
    }
    while (i < n) segments.push({ type: 'del', text: midA[i++] })
    while (j < m) segments.push({ type: 'ins', text: midB[j++] })
  }

  if (endA < a.length) segments.push({ type: 'equal', text: a.slice(endA).join('') })
  return mergeSegments(segments)
}

/** Compare the old version against the current text and return renderable rows. */
export function computeTextDiff(oldText: string, newText: string): DiffRow[] {
  const ops = diffLines(splitLines(oldText), splitLines(newText))
  const rows: DiffRow[] = []
  let i = 0
  while (i < ops.length) {
    const op = ops[i]
    if (op.type === 'equal') {
      rows.push({ type: 'equal', oldText: op.text, newText: op.text })
      i++
      continue
    }
    const deletes: string[] = []
    const inserts: string[] = []
    while (i < ops.length && ops[i].type !== 'equal') {
      if (ops[i].type === 'delete') deletes.push(ops[i].text)
      else inserts.push(ops[i].text)
      i++
    }
    const pairs = Math.max(deletes.length, inserts.length)
    for (let k = 0; k < pairs; k++) {
      const oldLine = deletes[k]
      const newLine = inserts[k]
      if (oldLine !== undefined && newLine !== undefined) {
        rows.push({ type: 'modify', oldText: oldLine, newText: newLine, segments: diffChars(oldLine, newLine) })
      } else if (oldLine !== undefined) {
        rows.push({ type: 'delete', oldText: oldLine })
      } else if (newLine !== undefined) {
        rows.push({ type: 'insert', newText: newLine })
      }
    }
  }
  return rows
}
