export interface JavaAnalysis {
  packageName: string | null
  publicClassName: string | null
  /** Relative source path matching Java's package + class name rules (e.g. "Main.java" or "pkg/Main.java"). */
  filename: string | null
  /** Fully qualified class name (e.g. "Main" or "pkg.Main"). */
  qualifiedClassName: string | null
}

const JAVA_MODIFIERS = new Set([
  'public',
  'protected',
  'private',
  'abstract',
  'static',
  'final',
  'strictfp',
  'sealed',
  'non-sealed',
])

const TYPE_KEYWORDS = new Set(['class', 'interface', 'enum', 'record'])

interface Token {
  type: 'word' | 'symbol'
  value: string
}

/**
 * Lexical scanner for Java source that strips comments, string/char literals,
 * and text blocks so top-level `package` and `public class` declarations can be
 * detected reliably without regex false positives.
 */
function tokenizeJava(source: string): Token[] {
  const tokens: Token[] = []
  const len = source.length
  let i = 0

  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2
      while (i < len && source[i] !== '\n') i += 1
      continue
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    // Text block """ ... """
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      i += 3
      while (i < len) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3
          break
        }
        i += 1
      }
      tokens.push({ type: 'symbol', value: '""' })
      continue
    }

    // String or char literal
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      while (i < len) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === quote) {
          i += 1
          break
        }
        if (source[i] === '\n') break
        i += 1
      }
      tokens.push({ type: 'symbol', value: quote })
      continue
    }

    // Identifier / keyword (including hyphenated `non-sealed`)
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < len && /[A-Za-z0-9_$]/.test(source[end])) end += 1
      let word = source.slice(i, end)
      if (word === 'non' && source.slice(end, end + 7) === '-sealed' && !/[A-Za-z0-9_$]/.test(source[end + 7] ?? '')) {
        word = 'non-sealed'
        end += 7
      }
      tokens.push({ type: 'word', value: word })
      i = end
      continue
    }

    tokens.push({ type: 'symbol', value: ch })
    i += 1
  }

  return tokens
}

export function analyzeJavaSource(source: string): JavaAnalysis {
  const tokens = tokenizeJava(source)
  let braceDepth = 0
  let packageName: string | null = null
  let publicClassName: string | null = null
  let modifiers = new Set<string>()

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]

    if (tok.type === 'symbol') {
      if (tok.value === '{') {
        braceDepth += 1
        modifiers.clear()
      } else if (tok.value === '}') {
        braceDepth = Math.max(0, braceDepth - 1)
        modifiers.clear()
      } else if (tok.value === ';') {
        modifiers.clear()
      }
      continue
    }

    if (braceDepth !== 0) continue

    // Package declaration: `package a.b.c;`
    if (tok.value === 'package' && packageName === null) {
      const parts: string[] = []
      let j = i + 1
      while (j < tokens.length) {
        const t = tokens[j]
        if (t.type === 'word') {
          parts.push(t.value)
        } else if (t.value === '.') {
          // continue qualified name
        } else if (t.value === ';') {
          break
        } else {
          break
        }
        j += 1
      }
      if (parts.length > 0) {
        packageName = parts.join('.')
      }
      i = j
      modifiers.clear()
      continue
    }

    if (JAVA_MODIFIERS.has(tok.value)) {
      modifiers.add(tok.value)
      continue
    }

    if (TYPE_KEYWORDS.has(tok.value)) {
      const next = tokens[i + 1]
      if (next?.type === 'word' && modifiers.has('public') && publicClassName === null) {
        publicClassName = next.value
      }
      modifiers.clear()
      continue
    }

    // Any other top-level token (e.g. `import`, annotation args) clears pending modifiers
    if (tok.value === 'import') {
      modifiers.clear()
    }
  }

  const qualifiedClassName = publicClassName
    ? packageName
      ? `${packageName}.${publicClassName}`
      : publicClassName
    : null

  const filename = publicClassName
    ? packageName
      ? `${packageName.replace(/\./g, '/')}/${publicClassName}.java`
      : `${publicClassName}.java`
    : null

  return {
    packageName,
    publicClassName,
    filename,
    qualifiedClassName,
  }
}

export function buildJavaWandboxPayload(
  files: Array<{ name: string; code: string }>,
  activeName?: string,
): { code: string; codes?: Array<{ file: string; code: string }> } {
  if (files.length === 0) {
    return { code: '' }
  }

  if (files.length === 1) {
    const single = files[0]
    const analysis = analyzeJavaSource(single.code)
    if (!analysis.publicClassName || !analysis.filename || !analysis.qualifiedClassName) {
      return { code: single.code }
    }
    return {
      code: `class __WandboxRunner {\n    public static void main(String[] args) throws Exception {\n        ${analysis.qualifiedClassName}.main(args);\n    }\n}\n`,
      codes: [{ file: analysis.filename, code: single.code }],
    }
  }

  // Multi-file Java compilation: preserve each file's exact name (or package path)
  const mapped = files.map((f) => {
    const analysis = analyzeJavaSource(f.code)
    const file = analysis.filename ?? f.name
    return { rawName: f.name, file, code: f.code, analysis }
  })

  const entry =
    mapped.find((m) => m.rawName === activeName && m.analysis.publicClassName) ??
    mapped.find((m) => m.analysis.publicClassName) ??
    mapped.find((m) => m.rawName === activeName) ??
    mapped[0]

  const entryClass =
    entry.analysis.qualifiedClassName ??
    entry.rawName.replace(/\.java$/i, '')

  return {
    code: `class __WandboxRunner {\n    public static void main(String[] args) throws Exception {\n        ${entryClass}.main(args);\n    }\n}\n`,
    codes: mapped.map((m) => ({ file: m.file, code: m.code })),
  }
}
