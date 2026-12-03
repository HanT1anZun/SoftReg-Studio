import { folderName } from './types'
import './welcome.css'

type WelcomeProps = {
  recent: string[]
  loading: boolean
  busy: boolean
  onOpen: () => void
  onResume: (path: string) => void
}

function FolderIcon({ open = false }: { open?: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {open ? (
        <path d="M3 17V6a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v2M3 17l2.3-6a1.5 1.5 0 0 1 1.4-1h13.6a1 1 0 0 1 1 1.35L19 18a1.6 1.6 0 0 1-1.5 1H5a2 2 0 0 1-2-2Z" />
      ) : (
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      )}
    </svg>
  )
}

function PaperDiagram() {
  return (
    <div className="sr-welcome-diagram" aria-hidden="true">
      <div className="sr-welcome-drawing">
        <div className="sr-welcome-width">210 mm</div>
        <div className="sr-welcome-height"><span>297 mm</span></div>
        <div className="sr-welcome-paper-back" />
        <div className="sr-welcome-paper">
          <div className="sr-welcome-paper-inset">
            <div className="sr-welcome-format">A4</div>
            <div className="sr-welcome-rule" />
            <div className="sr-welcome-grid" />
          </div>
        </div>
      </div>
    </div>
  )
}

export function Welcome({ recent, loading, busy, onOpen, onResume }: WelcomeProps) {
  return (
    <main className="sr-welcome">
      <div className="sr-welcome-inner">
        <section className="sr-welcome-hero" aria-labelledby="sr-welcome-title">
          <div className="sr-welcome-intro">
            <h1 id="sr-welcome-title">软件著作权工作台</h1>
            <p>打开项目文件夹，整理操作手册、源代码材料和登记申请表。</p>
            <button type="button" className="sr-button sr-primary sr-welcome-open" disabled={busy} onClick={onOpen}>
              <FolderIcon open />
              打开项目
            </button>
          </div>
          <PaperDiagram />
        </section>

        <section className="sr-welcome-recent" aria-labelledby="sr-recent-title" aria-busy={loading}>
          <h2 id="sr-recent-title">最近项目</h2>
          {loading ? (
            <p role="status" className="sr-welcome-empty">正在读取最近项目…</p>
          ) : recent.length === 0 ? (
            <p className="sr-welcome-empty">打开过的项目会出现在这里。</p>
          ) : (
            <ul className="sr-welcome-projects">
              {Array.from(new Set(recent)).map(path => (
                <li key={path}>
                  <button type="button" className="sr-welcome-project" disabled={busy} onClick={() => onResume(path)} title={path}>
                    <span className="sr-welcome-folder"><FolderIcon /></span>
                    <span className="sr-welcome-project-text">
                      <strong>{folderName(path)}</strong>
                      <span dir="auto">{path}</span>
                    </span>
                    <svg className="sr-welcome-arrow" aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 10h11m-4.5-4.5L15 10l-4.5 4.5" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  )
}
