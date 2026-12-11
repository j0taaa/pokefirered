import './apiTextUi.css';
import type {
  TextApiCreateSessionResponse,
  TextApiListSessionsResponse,
  TextApiOption,
  TextApiSaveBlob,
  TextApiSession,
  TextApiSnapshot
} from './api/textApiTypes';

interface StoredSession {
  readonly id: string;
  readonly createdAt: string;
  version: number;
  summary: string;
}

interface ApiDebugState {
  readonly mapId?: string;
  readonly player?: {
    readonly x?: number;
    readonly y?: number;
    readonly facing?: string;
  };
  readonly party?: readonly {
    readonly species?: string;
    readonly nickname?: string | null;
    readonly level?: number;
    readonly hp?: number;
    readonly maxHp?: number;
    readonly status?: string;
    readonly moves?: readonly string[];
  }[];
  readonly progression?: {
    readonly flags?: readonly string[];
    readonly gameStats?: Record<string, number>;
  };
}

const STORAGE_KEY = 'pokefirered.textApiUi.sessions';
const LIVE_REFRESH_STORAGE_KEY = 'pokefirered.textApiUi.liveRefresh';
const STATE_POLL_MS = 2000;
const SESSION_LIST_POLL_MS = 5000;
const BADGES = [
  ['Boulder', 'FLAG_BADGE01_GET'],
  ['Cascade', 'FLAG_BADGE02_GET'],
  ['Thunder', 'FLAG_BADGE03_GET'],
  ['Rainbow', 'FLAG_BADGE04_GET'],
  ['Soul', 'FLAG_BADGE05_GET'],
  ['Marsh', 'FLAG_BADGE06_GET'],
  ['Volcano', 'FLAG_BADGE07_GET'],
  ['Earth', 'FLAG_BADGE08_GET']
] as const;

const app = document.querySelector<HTMLElement>('#api-app');
if (!app) {
  throw new Error('Unable to mount text API UI');
}

const createElement = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

const normalizeName = (value: string | null | undefined): string => {
  if (!value) return 'Unknown';
  return value.replace(/^MAP_/u, '').replace(/^ITEM_/u, '').replace(/_/gu, ' ').toLowerCase()
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());
};

const readStoredSessions = (): StoredSession[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is StoredSession => {
      const candidate = entry as Partial<StoredSession>;
      return typeof candidate.id === 'string'
        && typeof candidate.createdAt === 'string'
        && typeof candidate.version === 'number'
        && typeof candidate.summary === 'string';
    });
  } catch {
    return [];
  }
};

const writeStoredSessions = (sessions: readonly StoredSession[]): void => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
};

const shell = createElement('div', 'api-shell');
const topbar = createElement('header', 'api-topbar');
const brand = createElement('section', 'api-brand');
brand.append(createElement('h1', 'api-title', 'Pokemon FireRed Text API'), createElement('p', 'api-subtitle', 'Semantic session monitor and playable benchmark client'));

const apiField = createElement('label', 'api-field');
apiField.append(createElement('span', undefined, 'API origin'));
const apiInput = createElement('input');
apiInput.value = localStorage.getItem('pokefirered.textApiUi.baseUrl') ?? 'http://127.0.0.1:3000';
apiInput.placeholder = 'http://127.0.0.1:3000';
apiField.append(apiInput);

const refreshButton = createElement('button', undefined, 'Refresh');
const createButton = createElement('button', undefined, 'New session');
const liveButton = createElement('button', 'api-live-toggle', 'Live on');
topbar.append(brand, apiField, refreshButton, createButton, liveButton);

const layout = createElement('section', 'api-layout');
const sessionsPanel = createElement('aside', 'api-panel');
const sessionsHeader = createElement('div', 'api-panel-header');
sessionsHeader.append(createElement('h2', 'api-panel-title', 'Sessions'));
const sessionsList = createElement('ul', 'api-session-list');
sessionsPanel.append(sessionsHeader, sessionsList);

const main = createElement('section', 'api-main');
const screen = createElement('section', 'api-panel api-screen');
const mode = createElement('span', 'api-mode', 'offline');
const summary = createElement('h2', 'api-summary', 'Create or select a session.');
const details = createElement('p', 'api-details', 'The UI calls only the public text API and uses option IDs returned by the current snapshot.');
screen.append(mode, summary, details);

const optionsPanel = createElement('section', 'api-panel');
const optionsHeader = createElement('div', 'api-panel-header');
optionsHeader.append(createElement('h2', 'api-panel-title', 'Options'));
const optionsList = createElement('ul', 'api-options');
optionsPanel.append(optionsHeader, optionsList);
main.append(screen, optionsPanel);

const statePanel = createElement('aside', 'api-state');
const locationPanel = createElement('section', 'api-panel api-section');
locationPanel.append(createElement('h3', undefined, 'State'));
const locationList = createElement('ul', 'api-kv');
locationPanel.append(locationList);

const badgesPanel = createElement('section', 'api-panel api-section');
badgesPanel.append(createElement('h3', undefined, 'Badges'));
const badgesList = createElement('ul', 'api-badges');
badgesPanel.append(badgesList);

const partyPanel = createElement('section', 'api-panel api-section');
partyPanel.append(createElement('h3', undefined, 'Party'));
const partyList = createElement('ul', 'api-party');
partyPanel.append(partyList);
statePanel.append(locationPanel, badgesPanel, partyPanel);

const logPanel = createElement('section', 'api-panel');
const logHeader = createElement('div', 'api-panel-header');
logHeader.append(createElement('h2', 'api-panel-title', 'Activity'));
const log = createElement('pre', 'api-log');
logPanel.append(logHeader, log);
main.append(logPanel);

layout.append(sessionsPanel, main, statePanel);
shell.append(topbar, layout);
app.append(shell);

let sessions = readStoredSessions();
let activeSessionId = localStorage.getItem('pokefirered.textApiUi.activeSessionId') ?? sessions[0]?.id ?? null;
let activeSnapshot: TextApiSnapshot | null = null;
let liveRefreshEnabled = localStorage.getItem(LIVE_REFRESH_STORAGE_KEY) !== 'false';
let statePollHandle: number | null = null;
let sessionListPollHandle: number | null = null;
let stateRequestInFlight = false;
let sessionListRequestInFlight = false;

const baseUrl = (): string => {
  const value = apiInput.value.trim().replace(/\/$/u, '');
  localStorage.setItem('pokefirered.textApiUi.baseUrl', value);
  return value;
};

const appendLog = (message: string, error = false): void => {
  const line = `[${new Date().toLocaleTimeString()}] ${message}`;
  log.textContent = `${line}\n${log.textContent ?? ''}`;
  log.classList.toggle('api-error', error);
};

const requestJson = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${baseUrl()}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers
    }
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) as T : undefined as T;
  if (!response.ok) {
    const message = typeof body === 'object' && body && 'error' in body
      ? String((body as { error?: { message?: string } }).error?.message ?? response.statusText)
      : response.statusText;
    throw new Error(message);
  }
  return body;
};

const updateStoredSession = (id: string, snapshot: TextApiSnapshot): void => {
  const existing = sessions.find((session) => session.id === id);
  if (existing) {
    existing.version = snapshot.version;
    existing.summary = snapshot.summary;
  } else {
    sessions = [{ id, createdAt: new Date().toISOString(), version: snapshot.version, summary: snapshot.summary }, ...sessions];
  }
  writeStoredSessions(sessions);
};

const mergeServerSessions = (serverSessions: readonly TextApiSession[]): void => {
  let changed = false;
  for (const serverSession of serverSessions) {
    const existing = sessions.find((session) => session.id === serverSession.sessionId);
    if (!existing) {
      sessions = [
        {
          id: serverSession.sessionId,
          createdAt: serverSession.createdAt,
          version: 0,
          summary: 'Discovered API session'
        },
        ...sessions
      ];
      changed = true;
    }
  }

  if (changed) {
    writeStoredSessions(sessions);
  }
};

const refreshSessionList = async (options: { readonly silent?: boolean } = {}): Promise<void> => {
  if (sessionListRequestInFlight) return;
  sessionListRequestInFlight = true;
  try {
    const response = await requestJson<TextApiListSessionsResponse>('/sessions');
    mergeServerSessions(response.sessions);
    if (!options.silent) {
      appendLog(`Discovered ${response.sessions.length} active API session${response.sessions.length === 1 ? '' : 's'}.`);
    }
  } catch (error) {
    appendLog(`Session discovery failed: ${error instanceof Error ? error.message : String(error)}`, true);
  } finally {
    sessionListRequestInFlight = false;
  }
  renderSessions();
};

const debugState = (snapshot: TextApiSnapshot | null): ApiDebugState => {
  if (!snapshot?.debug || typeof snapshot.debug !== 'object' || Array.isArray(snapshot.debug)) return {};
  return snapshot.debug as ApiDebugState;
};

const renderSessions = (): void => {
  sessionsList.innerHTML = '';
  if (sessions.length === 0) {
    const empty = createElement('li', 'api-session-version', 'No sessions yet.');
    sessionsList.append(empty);
    return;
  }
  sessions.forEach((session) => {
    const row = createElement('li');
    const button = createElement('button', 'api-session-button');
    button.type = 'button';
    button.setAttribute('aria-current', session.id === activeSessionId ? 'true' : 'false');
    const id = createElement('span', 'api-session-id', session.id);
    const version = createElement('span', 'api-session-version', `v${session.version}`);
    button.append(id, version);
    button.addEventListener('click', () => {
      activeSessionId = session.id;
      localStorage.setItem('pokefirered.textApiUi.activeSessionId', session.id);
      void loadState();
    });
    row.append(button);
    sessionsList.append(row);
  });
};

const renderSnapshot = (): void => {
  renderSessions();
  const snapshot = activeSnapshot;
  const debug = debugState(snapshot);
  mode.textContent = snapshot?.mode ?? 'offline';
  summary.textContent = snapshot?.summary ?? 'Create or select a session.';
  details.textContent = snapshot?.details ?? 'The UI calls only the public text API and uses option IDs returned by the current snapshot.';

  optionsList.innerHTML = '';
  const options = snapshot?.options ?? [];
  if (options.length === 0) {
    optionsList.append(createElement('li', 'api-option-description', 'No options available.'));
  }
  options.forEach((option: TextApiOption) => {
    const row = createElement('li');
    const button = createElement('button', 'api-option-button');
    button.type = 'button';
    button.disabled = !option.enabled || !activeSessionId || !snapshot;
    button.append(
      createElement('span', 'api-option-label', option.label),
      createElement('span', 'api-option-description', option.enabled ? option.description : option.disabledReason ?? option.description),
      createElement('span', 'api-option-category', option.category)
    );
    button.addEventListener('click', () => void runAction(option.id));
    row.append(button);
    optionsList.append(row);
  });

  locationList.innerHTML = '';
  const flags = new Set(debug.progression?.flags ?? []);
  const hofCount = debug.progression?.gameStats?.GAME_STAT_ENTERED_HOF ?? 0;
  const stateRows = [
    ['Session', activeSessionId ? activeSessionId.slice(0, 8) : '-'],
    ['Version', snapshot ? String(snapshot.version) : '-'],
    ['Location', normalizeName(debug.mapId)],
    ['Tile', debug.player ? `${debug.player.x ?? '?'}, ${debug.player.y ?? '?'}` : '-'],
    ['Facing', debug.player?.facing ?? '-'],
    ['Hall of Fame', hofCount > 0 ? String(hofCount) : '-'],
    ['Game clear', flags.has('FLAG_SYS_GAME_CLEAR') ? 'Yes' : 'No']
  ];
  stateRows.forEach(([label, value]) => {
    const item = createElement('li');
    item.append(createElement('span', undefined, label), createElement('strong', undefined, value));
    locationList.append(item);
  });

  badgesList.innerHTML = '';
  BADGES.forEach(([label, flag]) => {
    const item = createElement('li', `api-badge${flags.has(flag) ? ' api-badge-earned' : ''}`, label);
    badgesList.append(item);
  });

  partyList.innerHTML = '';
  const party = debug.party ?? [];
  if (party.length === 0) {
    partyList.append(createElement('li', 'api-party-meta', 'No party data in this snapshot.'));
  }
  party.forEach((member) => {
    const item = createElement('li');
    const name = createElement('div', 'api-party-name');
    name.append(
      createElement('span', undefined, normalizeName(member.nickname ?? member.species)),
      createElement('span', undefined, `Lv ${member.level ?? '?'}`)
    );
    const meta = createElement('div', 'api-party-meta', `HP ${member.hp ?? '?'}/${member.maxHp ?? '?'} · ${member.status ?? 'none'}`);
    const moves = createElement('div', 'api-party-meta', (member.moves ?? []).map(normalizeName).join(', '));
    item.append(name, meta, moves);
    partyList.append(item);
  });
};

const loadState = async (options: { readonly silent?: boolean } = {}): Promise<void> => {
  if (!activeSessionId) {
    activeSnapshot = null;
    renderSnapshot();
    return;
  }
  if (stateRequestInFlight) return;
  stateRequestInFlight = true;
  try {
    const previousVersion = activeSnapshot?.version ?? null;
    const previousSummary = activeSnapshot?.summary ?? null;
    const nextSnapshot = await requestJson<TextApiSnapshot>(`/sessions/${encodeURIComponent(activeSessionId)}/state?debug=true`);
    activeSnapshot = nextSnapshot;
    updateStoredSession(activeSessionId, nextSnapshot);
    if (!options.silent || previousVersion !== nextSnapshot.version || previousSummary !== nextSnapshot.summary) {
      appendLog(`Loaded ${activeSessionId} at v${nextSnapshot.version}.`);
    }
  } catch (error) {
    appendLog(`State load failed: ${error instanceof Error ? error.message : String(error)}`, true);
    activeSnapshot = null;
  } finally {
    stateRequestInFlight = false;
  }
  renderSnapshot();
};

const createSession = async (): Promise<void> => {
  try {
    const created = await requestJson<TextApiCreateSessionResponse>('/sessions', { method: 'POST' });
    activeSessionId = created.sessionId;
    activeSnapshot = created.snapshot;
    localStorage.setItem('pokefirered.textApiUi.activeSessionId', created.sessionId);
    updateStoredSession(created.sessionId, created.snapshot);
    appendLog(`Created session ${created.sessionId}.`);
  } catch (error) {
    appendLog(`Create failed: ${error instanceof Error ? error.message : String(error)}`, true);
  }
  renderSnapshot();
};

const runAction = async (actionId: string): Promise<void> => {
  if (!activeSessionId || !activeSnapshot) return;
  try {
    const result = await requestJson<{ success: boolean; newVersion: number; snapshot: TextApiSnapshot }>(
      `/sessions/${encodeURIComponent(activeSessionId)}/actions`,
      {
        method: 'POST',
        body: JSON.stringify({ version: activeSnapshot.version, actionId })
      }
    );
    activeSnapshot = result.snapshot;
    updateStoredSession(activeSessionId, result.snapshot);
    appendLog(`Applied ${actionId}; v${result.newVersion}.`);
  } catch (error) {
    appendLog(`Action failed: ${error instanceof Error ? error.message : String(error)}`, true);
    await loadState();
    return;
  }
  renderSnapshot();
};

const renderLiveButton = (): void => {
  liveButton.textContent = liveRefreshEnabled ? 'Live on' : 'Live off';
  liveButton.setAttribute('aria-pressed', liveRefreshEnabled ? 'true' : 'false');
};

const stopPolling = (): void => {
  if (statePollHandle !== null) {
    window.clearInterval(statePollHandle);
    statePollHandle = null;
  }
  if (sessionListPollHandle !== null) {
    window.clearInterval(sessionListPollHandle);
    sessionListPollHandle = null;
  }
};

const startPolling = (): void => {
  stopPolling();
  if (!liveRefreshEnabled) return;
  statePollHandle = window.setInterval(() => {
    void loadState({ silent: true });
  }, STATE_POLL_MS);
  sessionListPollHandle = window.setInterval(() => {
    void refreshSessionList({ silent: true });
  }, SESSION_LIST_POLL_MS);
};

refreshButton.addEventListener('click', () => {
  void refreshSessionList().then(() => loadState());
});
createButton.addEventListener('click', () => void createSession());
liveButton.addEventListener('click', () => {
  liveRefreshEnabled = !liveRefreshEnabled;
  localStorage.setItem(LIVE_REFRESH_STORAGE_KEY, liveRefreshEnabled ? 'true' : 'false');
  renderLiveButton();
  startPolling();
});
apiInput.addEventListener('change', () => {
  localStorage.setItem('pokefirered.textApiUi.baseUrl', baseUrl());
  void refreshSessionList().then(() => loadState());
});

window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY) {
    sessions = readStoredSessions();
    renderSessions();
  }
});

renderSnapshot();
renderLiveButton();
startPolling();
void refreshSessionList();
if (activeSessionId) {
  void loadState();
}

declare global {
  interface Window {
    __pokemonFireRedTextApiDebug?: {
      getActiveSessionId(): string | null;
      getSnapshot(): TextApiSnapshot | null;
      importSave(blob: TextApiSaveBlob): Promise<void>;
    };
  }
}

window.__pokemonFireRedTextApiDebug = {
  getActiveSessionId: () => activeSessionId,
  getSnapshot: () => activeSnapshot,
  importSave: async (blob: TextApiSaveBlob) => {
    if (!activeSessionId) await createSession();
    if (!activeSessionId) throw new Error('No active session.');
    activeSnapshot = await requestJson<TextApiSnapshot>(`/sessions/${encodeURIComponent(activeSessionId)}/load`, {
      method: 'POST',
      body: JSON.stringify(blob)
    });
    updateStoredSession(activeSessionId, activeSnapshot);
    renderSnapshot();
  }
};
