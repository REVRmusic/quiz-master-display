import { useState, useEffect } from 'react';
import { ControlView } from './components/ControlView';
import { DisplayView } from './components/DisplayView';
import { DmxStandaloneView } from './components/DmxStandaloneView';
import { SessionHubView } from './components/SessionHubView';
import { syncService } from './services/sync';
import { getUrlSessionId, setUrlSessionParam } from './utils/session';

function parseViewFromUrl(): 'control' | 'display' | 'dmx' {
  if (typeof window === 'undefined') return 'control';
  const urlParams = new URLSearchParams(window.location.search);
  const viewParam = urlParams.get('view');
  const isDisplay =
    viewParam === 'display' ||
    window.location.hash === '#display' ||
    window.location.pathname.endsWith('/display');
  const isDmx =
    viewParam === 'dmx' ||
    window.location.hash === '#dmx' ||
    window.location.pathname.endsWith('/dmx');

  if (isDisplay) return 'display';
  if (isDmx) return 'dmx';
  return 'control';
}

export function App() {
  const [view, setView] = useState<'control' | 'display' | 'dmx'>(() => parseViewFromUrl());
  const [sessionId, setSessionId] = useState<string | null>(() => {
    const id = getUrlSessionId();
    if (id) {
      syncService.setSession(id);
    }
    return id;
  });

  useEffect(() => {
    const syncFromUrl = () => {
      const nextView = parseViewFromUrl();
      const nextSession = getUrlSessionId();
      if (nextSession) {
        syncService.setSession(nextSession);
      } else {
        syncService.clearSession();
      }
      setView(nextView);
      setSessionId(nextSession);
    };

    window.addEventListener('popstate', syncFromUrl);
    window.addEventListener('hashchange', syncFromUrl);

    return () => {
      window.removeEventListener('popstate', syncFromUrl);
      window.removeEventListener('hashchange', syncFromUrl);
    };
  }, []);

  const handleSelectSession = (nextSessionId: string) => {
    syncService.setSession(nextSessionId);
    setUrlSessionParam(nextSessionId);
    setSessionId(nextSessionId);
  };

  if (!sessionId) {
    return (
      <SessionHubView
        mode={view === 'control' ? 'page' : 'picker'}
        targetView={view}
        activeSessionId={null}
        onSelectSession={handleSelectSession}
      />
    );
  }

  if (view === 'display') {
    return (
      <DisplayView
        key={sessionId}
        sessionId={sessionId}
        onSwitchSession={() => {
          syncService.clearSession();
          setUrlSessionParam(null);
          setSessionId(null);
        }}
      />
    );
  }

  if (view === 'dmx') {
    return (
      <DmxStandaloneView
        key={sessionId}
        sessionId={sessionId}
        onSelectSession={handleSelectSession}
      />
    );
  }

  return (
    <ControlView
      key={sessionId}
      sessionId={sessionId}
      onSelectSession={handleSelectSession}
    />
  );
}

export default App;
