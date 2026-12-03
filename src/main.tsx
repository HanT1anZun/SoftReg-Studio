import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Workbench from './workbench/Workbench';
import ModelSettings from './models/ModelSettings';
import './shell.css';

function App() {
  const [settings, setSettings] = useState(false);
  return <>
    <div hidden={settings}><Workbench onSettings={() => setSettings(true)} /></div>
    {settings && <ModelSettings onClose={() => setSettings(false)} />}
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
