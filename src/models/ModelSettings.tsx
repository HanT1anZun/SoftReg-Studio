import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import './model-settings.css'

type Provider = {
  id: string
  revision: string
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  isDefault: boolean
  status: 'untested' | 'connected' | 'failed'
}

type Details = Pick<Provider, 'name' | 'baseUrl' | 'model'>
type Screen = { kind: 'list' | 'presets' } | { kind: 'edit'; details: Details; saved?: Provider }
type Notice = { message: string; error?: boolean }

const presets: Details[] = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna' },
  { name: '本机服务', baseUrl: 'http://127.0.0.1:11434/v1', model: '' },
]

const statusLabels: Record<Provider['status'], string> = {
  connected: '连接正常', failed: '连接失败', untested: '待测试',
}

const icons: Record<'models' | 'back' | 'plus' | 'next', ReactNode> = {
  models: <><ellipse cx="12" cy="5.5" rx="7.5" ry="3" /><path d="M4.5 5.5v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-12M4.5 11.5c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3" /></>,
  back: <path d="m10 5-7 7 7 7M4 12h16" />,
  plus: <path d="M12 5v14M5 12h14" />,
  next: <path d="m9 5 7 7-7 7" />,
}

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg className="ms-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>
}

function displayError(error: unknown) {
  if (!(error instanceof Error)) return '操作失败，请重试。'
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || '操作失败，请重试。'
}

function destination(baseUrl: string) {
  if (!/^https?:\/\//i.test(baseUrl.trim()) || baseUrl.length > 4096 || /[\\?#\u0000-\u001f\u007f]/u.test(baseUrl)) return ''
  try {
    const url = new URL(baseUrl.trim())
    const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
    if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) return ''
    const base = url.href.replace(/\/+$/, '')
    return base.endsWith('/chat/completions') ? base : base + '/chat/completions'
  } catch {
    return ''
  }
}

type EditorProps = {
  details: Details
  saved?: Provider
  busy: boolean
  onCancel: () => void
  onSave: (payload: Record<string, unknown>) => void
  onDelete: (provider: Provider) => void
}

function ProviderEditor({ details, saved, busy, onCancel, onSave, onDelete }: EditorProps) {
  const [name, setName] = useState(details.name)
  const [baseUrl, setBaseUrl] = useState(details.baseUrl)
  const [model, setModel] = useState(details.model)
  const [apiKey, setApiKey] = useState('')
  const [clearApiKey, setClearApiKey] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const endpoint = destination(baseUrl)
  const keyNeeded = Boolean(saved?.hasApiKey && destination(saved.baseUrl) !== endpoint && !clearApiKey)

  function save(event: FormEvent) {
    event.preventDefault()
    if (!endpoint || !name.trim() || !model.trim() || (keyNeeded && !apiKey.trim())) return
    onSave({
      ...(saved && { id: saved.id }),
      name: name.trim(), baseUrl: baseUrl.trim(), model: model.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : clearApiKey ? { clearApiKey: true } : {}),
    })
  }

  return (
    <form className="ms-editor" onSubmit={save}>
      <fieldset disabled={busy}>
        <label>提供方名称
          <input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="例如 本机模型" />
        </label>
        <label>服务地址
          <input required maxLength={4096} type="url" value={baseUrl} autoComplete="off" spellCheck={false}
            onChange={event => setBaseUrl(event.target.value)} placeholder="https://example.com/v1" aria-describedby="ms-url-hint" />
        </label>
        <p className="ms-hint" id="ms-url-hint">远程服务使用 HTTPS。本机回环地址可使用 HTTP。</p>
        <label>模型标识
          <input required maxLength={256} value={model} onChange={event => setModel(event.target.value)} autoComplete="off"
            spellCheck={false} placeholder="填写服务提供的模型 ID" />
        </label>
        <label>API 密钥
          <input type="password" maxLength={8192} autoComplete="new-password" spellCheck={false} required={keyNeeded} value={apiKey}
            disabled={clearApiKey} onChange={event => setApiKey(event.target.value)} aria-describedby="ms-key-hint"
            placeholder={saved?.hasApiKey ? '已保存密钥' : '根据服务要求填写'} />
        </label>
        <p className="ms-hint" id="ms-key-hint">{clearApiKey ? '保存后将清除原密钥。' : keyNeeded ? '服务地址已变更。请重新输入密钥，或选择清除已保存的密钥。' :
          saved?.hasApiKey ? '密钥已由 Windows 加密保存。留空可继续使用原密钥。' :
          'Windows 会加密保存密钥。无需密钥的本机服务可留空。'}</p>
        {saved?.hasApiKey && <label className="ms-check"><input type="checkbox" checked={clearApiKey}
          onChange={event => { setClearApiKey(event.target.checked); setApiKey('') }} />清除已保存的密钥</label>}
        <div className="ms-destination">
          <strong>请求将发送到</strong>
          <code>{endpoint || '请填写 HTTPS 或本机回环地址，并移除凭据、反斜线、查询参数和片段。'}</code>
          <p>连接测试会访问此地址。业务分析时，仅发送在工作台勾选的证据。</p>
        </div>
        <div className="ms-form-actions">
          <button className="ms-btn ms-primary" type="submit" disabled={!endpoint || !name.trim() || !model.trim() || (keyNeeded && !apiKey.trim())}>
            {busy ? '处理中…' : '确认地址并保存'}
          </button>
          <button className="ms-btn" type="button" onClick={onCancel}>取消</button>
        </div>
        {saved && <div className="ms-delete">
          {confirmDelete ? <>
            <p>删除「{saved.name}」及其保存的密钥？</p>
            <button type="button" className="ms-btn ms-danger" onClick={() => onDelete(saved)}>确认删除</button>
            <button type="button" className="ms-btn" onClick={() => setConfirmDelete(false)}>取消删除</button>
          </> : <button type="button" className="ms-text ms-danger" onClick={() => setConfirmDelete(true)}>删除提供方</button>}
        </div>}
      </fieldset>
    </form>
  )
}

export default function ModelSettings({ onClose }: { onClose: () => void }) {
  const [screen, setScreen] = useState<Screen>({ kind: 'list' })
  const [providers, setProviders] = useState<Provider[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reload, setReload] = useState(0)
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const lock = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    let current = true
    async function read() {
      try {
        const list = await window.studio.invoke<Provider[]>('model.list')
        if (current) { setProviders(list); setLoadState('ready') }
      } catch (error) {
        if (current) { setNotice({ message: displayError(error), error: true }); setLoadState('error') }
      }
    }
    void read()
    return () => { current = false }
  }, [reload])

  useEffect(() => { heading.current?.focus() }, [screen.kind])

  function navigate(next: Screen) {
    setNotice(null)
    setScreen(next)
  }

  async function change(action: string, payload: Record<string, unknown>, message: string) {
    if (lock.current) return
    lock.current = true
    setPending(action + '/' + (payload.id || ''))
    setNotice(null)
    try {
      await window.studio.invoke(action, payload)
      if (action === 'model.save' || action === 'model.delete') setScreen({ kind: 'list' })
      setNotice({ message })
    } catch (error) {
      setNotice({ message: displayError(error), error: true })
    } finally {
      try {
        setProviders(await window.studio.invoke<Provider[]>('model.list'))
        setLoadState('ready')
      } catch (error) {
        setLoadState('error')
        setNotice({ message: displayError(error), error: true })
      }
      lock.current = false
      setPending('')
    }
  }

  const busy = Boolean(pending)
  const title = screen.kind === 'presets' ? '选择预置提供方' : screen.kind === 'edit' ?
    (screen.saved ? '编辑提供方' : '配置提供方') : '模型提供方'

  return (
    <div className="ms-settings">
      <nav className="ms-nav" aria-label="设置导航">
        <div className="ms-nav-title">设置</div>
        <button type="button" className="ms-nav-item ms-nav-active" aria-current="page" disabled={busy}
          onClick={() => navigate({ kind: 'list' })}><Icon name="models" />模型提供方</button>
        <button type="button" className="ms-nav-item ms-return" onClick={onClose}><Icon name="back" />返回工作台</button>
      </nav>
      <main className="ms-main">
        <div className="ms-content">
          {screen.kind !== 'list' && <button type="button" disabled={busy} className="ms-text ms-back"
            onClick={() => navigate({ kind: 'list' })}><Icon name="back" />提供方列表</button>}
          <h1 tabIndex={-1} ref={heading}>{title}</h1>
          {screen.kind === 'list' && <p className="ms-intro">管理业务分析使用的模型及其连接。</p>}
          {notice && <p className={'ms-notice' + (notice.error ? ' ms-error' : '')}
            role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}

          {screen.kind === 'list' && <>
            {loadState === 'loading' && <p role="status">正在读取提供方…</p>}
            {loadState === 'error' && <button className="ms-btn" type="button" onClick={() => {
              setLoadState('loading'); setNotice(null); setReload(value => value + 1)
            }}>重新读取</button>}
            {loadState === 'ready' && <>
              {providers.length ? <ul className="ms-providers" aria-label="已配置的提供方">
                {providers.map(provider => <li key={provider.id} className="ms-provider">
                  <div className="ms-info">
                    <div className="ms-name"><strong>{provider.name}</strong>
                      {provider.isDefault && <span className="ms-default">默认</span>}
                    </div>
                    <div className="ms-meta"><code>{provider.model}</code>
                      <span className={'ms-status ms-' + provider.status}>{statusLabels[provider.status]}</span>
                    </div>
                    <span className="ms-address">{provider.baseUrl}</span>
                  </div>
                  <div className="ms-row-actions">
                    {!provider.isDefault && provider.status === 'connected' && <button className="ms-text" type="button" disabled={busy}
                      onClick={() => void change('model.default', { id: provider.id }, '已更改默认提供方。')}>设为默认</button>}
                    <button className="ms-btn" type="button" disabled={busy}
                      onClick={() => void change('model.test', { id: provider.id }, '连接测试通过。')}>
                      {pending === 'model.test/' + provider.id ? '测试中…' : '测试连接'}</button>
                    <button className="ms-btn" type="button" disabled={busy}
                      aria-label={'编辑 ' + provider.name} onClick={() => navigate({ kind: 'edit', details: provider, saved: provider })}>编辑</button>
                  </div>
                </li>)}
              </ul> : <p className="ms-empty">尚未配置提供方。可选择预置服务，也可添加兼容 OpenAI 的服务地址。</p>}
              <div className="ms-add">
                <button type="button" disabled={busy} onClick={() => navigate({ kind: 'presets' })}><Icon name="plus" />添加预置提供方</button>
                <button type="button" disabled={busy} onClick={() => navigate({ kind: 'edit', details: { name: '', baseUrl: '', model: '' } })}>
                  <Icon name="plus" />添加自定义提供方</button>
              </div>
            </>}
          </>}
          {screen.kind === 'presets' && <ul className="ms-presets" aria-label="可用预置">
            {presets.map(preset => <li key={preset.name}><button type="button"
              onClick={() => navigate({ kind: 'edit', details: preset })}>
              <span><strong>{preset.name}</strong><small>{preset.baseUrl}</small></span><Icon name="next" />
            </button></li>)}
          </ul>}
          {screen.kind === 'edit' && <ProviderEditor details={screen.details} saved={screen.saved} busy={busy}
            onCancel={() => navigate({ kind: 'list' })}
            onSave={payload => void change('model.save', payload, '配置已保存，可在列表中测试连接。')}
            onDelete={provider => void change('model.delete', { id: provider.id }, '已删除提供方。')} />}
        </div>
      </main>
    </div>
  )
}
