import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Header } from './components/Header'
import { CodeEditor } from './components/CodeEditor'
import { OutputPanel } from './components/OutputPanel'
import { WebPreview } from './components/WebPreview'
import {
  LANGUAGES,
  WEB_ID,
  getLanguage,
  isWebFiles,
  isWebMode,
  resolveLanguageForFilename,
  slotKey,
  type WebFiles,
} from './lib/languages'
import { buildJavaWandboxPayload } from './lib/java'
import { runCode, type RunResult } from './lib/wandbox'
import { PREVIEW_MESSAGE_SOURCE, type ConsoleEntry } from './lib/webPreview'
import { applyTheme, loadString, loadTheme, removeString, saveString } from './lib/storage'

const WEB_FILE_KEYS = ['html', 'css', 'js'] as const
type WebFileKey = (typeof WEB_FILE_KEYS)[number]

interface CustomFile {
  name: string
  langId: string
  webSlot?: WebFileKey
}

function loadCustomFiles(): CustomFile[] {
  const raw = loadString('customFiles')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function initialCodes(customFiles: CustomFile[]): Record<string, string> {
  const init: Record<string, string> = {}
  for (const lang of LANGUAGES) {
    if (isWebFiles(lang.template)) {
      for (const file of WEB_FILE_KEYS) {
        const key = slotKey(lang.id, file)
        init[key] = loadString(`code.${key}`) ?? lang.template[file]
      }
    } else {
      init[lang.id] = loadString(`code.${lang.id}`) ?? lang.template
    }
  }
  for (const file of customFiles) {
    const key = slotKey('file', file.name)
    init[key] = loadString(`code.${key}`) ?? ''
  }
  return init
}

const MAX_CONSOLE_ENTRIES = 500

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadTheme())
  const [langId, setLangId] = useState<string>(() => loadString('lang') ?? 'python')
  const [customFiles, setCustomFiles] = useState<CustomFile[]>(loadCustomFiles)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [codes, setCodes] = useState<Record<string, string>>(() => initialCodes(loadCustomFiles()))
  const [webFile, setWebFile] = useState<WebFileKey>('html')
  const [newFileOpen, setNewFileOpen] = useState(false)
  const [newFileName, setNewFileName] = useState('')
  const [newFileError, setNewFileError] = useState<string | null>(null)
  const [stdin, setStdin] = useState('')

  const [result, setResult] = useState<RunResult | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [elapsedMs, setElapsedMs] = useState<number | null>(null)

  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([])
  const [reloadKey, setReloadKey] = useState(0)

  const lang = getLanguage(langId)
  const webActive = isWebMode(langId)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  useEffect(() => {
    saveString('lang', langId)
  }, [langId])

  useEffect(() => {
    saveString('customFiles', JSON.stringify(customFiles))
  }, [customFiles])

  // Console bridge from the sandboxed preview iframe.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { source?: string; level?: ConsoleEntry['level']; text?: string }
      if (data?.source !== PREVIEW_MESSAGE_SOURCE) return
      setConsoleEntries((prev) => {
        const next = [...prev, { level: data.level ?? 'log', text: data.text ?? '' }]
        return next.length > MAX_CONSOLE_ENTRIES ? next.slice(-MAX_CONSOLE_ENTRIES) : next
      })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const setCode = useCallback((slot: string, value: string) => {
    setCodes((prev) => ({ ...prev, [slot]: value }))
    saveString(`code.${slot}`, value)
  }, [])

  const clearConsole = useCallback(() => setConsoleEntries([]), [])

  const run = useCallback(async () => {
    if (isWebMode(langId)) {
      setConsoleEntries([])
      setReloadKey((k) => k + 1)
      return
    }

    const current = getLanguage(langId)
    if (!current.compiler) return

    setRunning(true)
    setError(null)
    setResult(null)
    setElapsedMs(null)
    const started = performance.now()
    try {
      let res: RunResult
      if (current.id === 'java') {
        const javaCustomFiles = customFiles.filter((f) => f.langId === 'java')
        const javaInputs =
          activeFile && javaCustomFiles.some((f) => f.name === activeFile)
            ? javaCustomFiles.map((f) => ({
                name: f.name,
                code: codes[slotKey('file', f.name)] ?? '',
              }))
            : [{ name: 'Main.java', code: codes[current.id] ?? '' }]
        const payload = buildJavaWandboxPayload(javaInputs, activeFile ?? undefined)
        res = await runCode({
          compiler: current.compiler,
          code: payload.code,
          codes: payload.codes,
          stdin,
        })
      } else {
        const activeCode =
          activeFile && customFiles.some((f) => f.name === activeFile && f.langId === current.id)
            ? (codes[slotKey('file', activeFile)] ?? '')
            : (codes[current.id] ?? '')
        res = await runCode({
          compiler: current.compiler,
          code: activeCode,
          stdin,
        })
      }
      setResult(res)
      setElapsedMs(performance.now() - started)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong while running your code.')
    } finally {
      setRunning(false)
    }
  }, [activeFile, codes, customFiles, langId, stdin])

  // Global shortcut + the same command registered inside Monaco.
  const runRef = useRef(run)
  runRef.current = run

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        void runRef.current()
      }
    }
    const onRunEvent = () => void runRef.current()
    window.addEventListener('keydown', onKey)
    window.addEventListener('codeonline:run', onRunEvent)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('codeonline:run', onRunEvent)
    }
  }, [])

  const resetCode = useCallback(() => {
    const current = getLanguage(langId)
    const tpl = current.template
    if (isWebFiles(tpl)) {
      if (!window.confirm(`Reset ${current.name} files to the starter template?`)) return
      setCodes((prev) => {
        const next = { ...prev }
        for (const file of WEB_FILE_KEYS) {
          const key = slotKey(current.id, file)
          next[key] = tpl[file]
          removeString(`code.${key}`)
        }
        return next
      })
    } else {
      if (!window.confirm(`Reset ${current.name} to the starter template?`)) return
      setCodes((prev) => ({ ...prev, [current.id]: tpl }))
      removeString(`code.${current.id}`)
    }
    setResult(null)
    setError(null)
  }, [langId])

  const activeCustomFile = useMemo(
    () => customFiles.find((f) => f.name === activeFile && f.langId === langId) ?? null,
    [activeFile, customFiles, langId],
  )

  const download = useCallback(() => {
    const content = activeCustomFile
      ? (codes[slotKey('file', activeCustomFile.name)] ?? '')
      : webActive
        ? buildDownloadHtml()
        : (codes[langId] ?? '')
    const name = activeCustomFile
      ? activeCustomFile.name
      : webActive
        ? 'web.html'
        : `main.${lang.ext}`
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }, [activeCustomFile, codes, lang.ext, langId, webActive])

  const htmlCode =
    activeCustomFile?.webSlot === 'html'
      ? (codes[slotKey('file', activeCustomFile.name)] ?? '')
      : (codes[slotKey(WEB_ID, 'html')] ?? '')
  const cssCode =
    activeCustomFile?.webSlot === 'css'
      ? (codes[slotKey('file', activeCustomFile.name)] ?? '')
      : (codes[slotKey(WEB_ID, 'css')] ?? '')
  const jsCode =
    activeCustomFile?.webSlot === 'js'
      ? (codes[slotKey('file', activeCustomFile.name)] ?? '')
      : (codes[slotKey(WEB_ID, 'js')] ?? '')
  const webFiles = useMemo<WebFiles>(
    () => ({ html: htmlCode, css: cssCode, js: jsCode }),
    [htmlCode, cssCode, jsCode],
  )

  function buildDownloadHtml(): string {
    const { html, css, js } = webFiles
    return html
      .replace(/<\/head>/i, `<style>\n${css}\n</style>\n</head>`)
      .replace(/<\/body>/i, `<script>\n${js}\n</script>\n</body>`)
  }

  const handleLangChange = useCallback((nextLangId: string) => {
    setLangId(nextLangId)
    setActiveFile(null)
    setNewFileOpen(false)
    setNewFileError(null)
  }, [])

  const handleCreateFile = useCallback(
    (e: FormEvent) => {
      e.preventDefault()
      const trimmed = newFileName.trim()
      if (!trimmed || /[/\\]/.test(trimmed) || trimmed.includes('..')) {
        setNewFileError('Enter a valid filename (e.g. Main.java)')
        return
      }
      const resolved = resolveLanguageForFilename(trimmed)
      if (!resolved) {
        setNewFileError('Unsupported file extension')
        return
      }

      const existing = customFiles.find((f) => f.name === trimmed)
      if (!existing) {
        const nextFile: CustomFile = {
          name: trimmed,
          langId: resolved.langId,
          ...(resolved.webSlot ? { webSlot: resolved.webSlot } : {}),
        }
        const key = slotKey('file', trimmed)
        const baseName = trimmed.slice(0, trimmed.lastIndexOf('.'))
        const starter =
          resolved.langId === 'java'
            ? `public class ${baseName} {\n    public static void main(String[] args) {\n        \n    }\n}\n`
            : ''
        setCustomFiles((prev) => [...prev, nextFile])
        setCodes((prev) => {
          if (prev[key] !== undefined) return prev
          saveString(`code.${key}`, starter)
          return { ...prev, [key]: starter }
        })
      }

      setLangId(resolved.langId)
      setActiveFile(trimmed)
      setNewFileOpen(false)
      setNewFileName('')
      setNewFileError(null)
    },
    [customFiles, newFileName],
  )

  const handleRemoveFile = useCallback(
    (name: string) => {
      setCustomFiles((prev) => prev.filter((f) => f.name !== name))
      removeString(`code.${slotKey('file', name)}`)
      if (activeFile === name) {
        setActiveFile(null)
      }
    },
    [activeFile],
  )

  const langCustomFiles = useMemo(
    () => customFiles.filter((f) => f.langId === langId),
    [customFiles, langId],
  )

  const editorSlot = activeCustomFile
    ? slotKey('file', activeCustomFile.name)
    : webActive
      ? slotKey(WEB_ID, webFile)
      : langId
  const editorCode = codes[editorSlot] ?? ''
  const editorLanguage = activeCustomFile
    ? (activeCustomFile.webSlot ?? lang.monaco)
    : webActive
      ? webFile
      : lang.monaco

  const lineCount = editorCode ? editorCode.split('\n').length : 0

  return (
    <div className="app">
      <Header
        lang={lang}
        onLangChange={handleLangChange}
        theme={theme}
        onThemeToggle={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        running={running}
        onRun={() => void run()}
        onReset={resetCode}
        onDownload={download}
      />

      <main className="main">
        <section className="pane" aria-label="Editor">
          <div className="pane-header">
            {webActive ? (
              <div className="file-tabs">
                {WEB_FILE_KEYS.map((file) => (
                  <button
                    key={file}
                    type="button"
                    className={`file-tab${!activeCustomFile && webFile === file ? ' active' : ''}`}
                    onClick={() => {
                      setActiveFile(null)
                      setWebFile(file)
                    }}
                  >
                    {file}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <span className="dot" style={{ background: lang.color }} />
                <span className="pane-title">{lang.name}</span>
                {lang.version && <span className="time-chip">{lang.version}</span>}
              </>
            )}

            <div className="file-tabs" style={{ marginLeft: webActive ? 6 : 'auto' }}>
              {!webActive && langCustomFiles.length > 0 && (
                <button
                  type="button"
                  className={`file-tab${!activeCustomFile ? ' active' : ''}`}
                  onClick={() => setActiveFile(null)}
                >
                  main.{lang.ext}
                </button>
              )}
              {langCustomFiles.map((file) => (
                <span key={file.name} className={`file-tab${activeCustomFile?.name === file.name ? ' active' : ''}`}>
                  <button
                    type="button"
                    style={{ all: 'unset', cursor: 'pointer' }}
                    onClick={() => setActiveFile(file.name)}
                  >
                    {file.name}
                  </button>
                  <button
                    type="button"
                    className="file-tab-close"
                    title={`Close ${file.name}`}
                    onClick={() => handleRemoveFile(file.name)}
                  >
                    ×
                  </button>
                </span>
              ))}
              {newFileOpen ? (
                <form className="file-new-form" onSubmit={handleCreateFile}>
                  <input
                    type="text"
                    className="file-new-input"
                    value={newFileName}
                    onChange={(e) => {
                      setNewFileName(e.target.value)
                      setNewFileError(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setNewFileOpen(false)
                        setNewFileError(null)
                      }
                    }}
                    placeholder="e.g. Main.java"
                    aria-label="New filename"
                    autoFocus
                  />
                  {newFileError && <span className="file-new-error">{newFileError}</span>}
                </form>
              ) : (
                <button
                  type="button"
                  className="file-add-btn"
                  title="Create new file"
                  onClick={() => {
                    setNewFileOpen(true)
                    setNewFileName('')
                    setNewFileError(null)
                  }}
                >
                  + New file
                </button>
              )}
            </div>
          </div>
          <div className="pane-body">
            <CodeEditor
              value={editorCode}
              language={editorLanguage}
              theme={theme}
              onChange={(value) => setCode(editorSlot, value)}
            />
          </div>
        </section>

        {webActive ? (
          <WebPreview
            files={webFiles}
            reloadKey={reloadKey}
            entries={consoleEntries}
            onClearConsole={clearConsole}
          />
        ) : (
          <OutputPanel
            result={result}
            running={running}
            error={error}
            elapsedMs={elapsedMs}
            stdin={stdin}
            onStdinChange={setStdin}
            onRetry={() => void run()}
            onClear={() => {
              setResult(null)
              setError(null)
              setElapsedMs(null)
            }}
          />
        )}
      </main>

      <footer className="statusbar">
        <span className="statusbar-item">
          <span className="dot" style={{ background: lang.color }} />
          {lang.name}
          {lang.version ? ` · ${lang.version}` : ''}
        </span>
        <span className="statusbar-item mono">{webActive ? 'runs in your browser' : 'engine: Wandbox API'}</span>
        <span className="spacer" />
        <span className="statusbar-item mono">
          {editorCode.length} chars · {lineCount} lines
        </span>
        <span className="statusbar-item">Autosaved locally</span>
      </footer>
    </div>
  )
}
