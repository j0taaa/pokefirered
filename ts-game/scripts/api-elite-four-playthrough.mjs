#!/usr/bin/env node
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';
const DEFAULT_TRACE_PATH = '../.sisyphus/evidence/api-elite-four-trace.jsonl';
const DEFAULT_CHECKPOINT_DIR = '../.sisyphus/evidence/api-elite-four-checkpoints';
const DEFAULT_ROUTE_POLICY_PATH = '../.sisyphus/notepads/api-elite-four-playthrough/route-policy.json';
const DEFAULT_CHECKPOINT_INTERVAL = 25;
const DEFAULT_MAX_STEPS = 1;
const DEFAULT_STUCK_REPEAT_LIMIT = 50;
const DEFAULT_ACTIONS_WITHOUT_MILESTONE_LIMIT = 200;
const DEFAULT_REPEATED_FAILED_ACTION_LIMIT = 10;
const DEFAULT_TRACE_ROTATE_BYTES = 5 * 1024 * 1024;
const HARNESS_MODE = 'api-elite-four-playthrough';
const REQUIRED_MILESTONE_IDS = [
  'starter-choice',
  'boulder-badge',
  'cascade-badge',
  'thunder-badge',
  'rainbow-badge',
  'soul-badge',
  'marsh-badge',
  'volcano-badge',
  'earth-badge',
  'route-22-rival',
  'victory-road-entry',
  'victory-road-exit',
  'elite-four-lorelei',
  'elite-four-bruno',
  'elite-four-agatha',
  'elite-four-lance',
  'champion',
  'hall-of-fame'
];

const RAW_CONTROL_PATTERN = /(^|[^a-z0-9])((?:press|tap|hold)\s+(?:a|b|start|select|up|down|left|right)|use\s+(?:the\s+)?(?:a|b|start|select|up|down|left|right)\s+(?:button|key)|(?:a|b|start|select|up|down|left|right)\s+(?:button|key)|button)(?=$|[^a-z0-9])/iu;
const TEXT_API_CONTRACT_OPTION_EXAMPLES = [
  {
    id: 'walk-north',
    label: 'Walk north',
    description: 'Move toward Route 1.',
    category: 'movement',
    enabled: true,
    action: { type: 'move', target: 'north' }
  },
  {
    id: 'inspect-home-door',
    label: 'Inspect home door',
    description: 'Check the entrance to your home.',
    category: 'inspection',
    enabled: false,
    disabledReason: 'You are not facing the entrance.',
    action: { type: 'inspect', target: 'home-door' }
  }
];

class HarnessError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'HarnessError';
    this.details = details;
  }
}

const parseArgs = (argv) => {
  const options = {
    baseUrl: process.env.TEXT_API_BASE_URL ?? DEFAULT_BASE_URL,
    trace: DEFAULT_TRACE_PATH,
    checkpointDir: DEFAULT_CHECKPOINT_DIR,
    checkpointInterval: DEFAULT_CHECKPOINT_INTERVAL,
    maxSteps: DEFAULT_MAX_STEPS,
    smoke: false,
    untilCompletion: false,
    semanticGuard: false,
    validateRoute: false,
    testStuckDetection: false,
    evidence: null,
    debug: true,
    routePolicy: DEFAULT_ROUTE_POLICY_PATH,
    resumeCheckpoint: null,
    stuckRepeatLimit: DEFAULT_STUCK_REPEAT_LIMIT,
    actionsWithoutMilestoneLimit: DEFAULT_ACTIONS_WITHOUT_MILESTONE_LIMIT,
    repeatedFailedActionLimit: DEFAULT_REPEATED_FAILED_ACTION_LIMIT
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const nextValue = () => {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new HarnessError(`Expected a value after ${arg}.`);
      }
      index += 1;
      return value;
    };

    if (arg === '--base-url') options.baseUrl = nextValue();
    else if (arg === '--port') options.baseUrl = `http://127.0.0.1:${nextValue()}`;
    else if (arg === '--trace') options.trace = nextValue();
    else if (arg === '--checkpoint-dir') options.checkpointDir = nextValue();
    else if (arg === '--checkpoint-interval') options.checkpointInterval = Number.parseInt(nextValue(), 10);
    else if (arg === '--max-steps') options.maxSteps = Number.parseInt(nextValue(), 10);
    else if (arg === '--stuck-repeat-limit') options.stuckRepeatLimit = Number.parseInt(nextValue(), 10);
    else if (arg === '--actions-without-milestone-limit') options.actionsWithoutMilestoneLimit = Number.parseInt(nextValue(), 10);
    else if (arg === '--repeated-failed-action-limit') options.repeatedFailedActionLimit = Number.parseInt(nextValue(), 10);
    else if (arg === '--route-policy') options.routePolicy = nextValue();
    else if (arg === '--resume-checkpoint') options.resumeCheckpoint = nextValue();
    else if (arg === '--evidence') options.evidence = nextValue();
    else if (arg === '--smoke') options.smoke = true;
    else if (arg === '--until-completion') options.untilCompletion = true;
    else if (arg === '--semantic-guard') options.semanticGuard = true;
    else if (arg === '--validate-route') options.validateRoute = true;
    else if (arg === '--test-stuck-detection') options.testStuckDetection = true;
    else if (arg === '--no-debug') options.debug = false;
    else if (arg === '--help') {
      printHelp();
      process.exit(0);
    } else {
      throw new HarnessError(`Unknown option: ${arg}`);
    }
  }

  for (const [name, value] of Object.entries({
    checkpointInterval: options.checkpointInterval,
    maxSteps: options.maxSteps,
    stuckRepeatLimit: options.stuckRepeatLimit,
    actionsWithoutMilestoneLimit: options.actionsWithoutMilestoneLimit,
    repeatedFailedActionLimit: options.repeatedFailedActionLimit
  })) {
    if (!Number.isInteger(value) || value < 1) {
      throw new HarnessError(`${name} must be a positive integer.`);
    }
  }

  return options;
};

const printHelp = () => {
  console.log(`API-only Elite Four harness\n\nUsage:\n  node scripts/api-elite-four-playthrough.mjs --smoke [--base-url http://127.0.0.1:3000]\n  node scripts/api-elite-four-playthrough.mjs --until-completion [--base-url http://127.0.0.1:3000]\n  node scripts/api-elite-four-playthrough.mjs --semantic-guard\n  node scripts/api-elite-four-playthrough.mjs --validate-route\n\nOptions:\n  --base-url <url>             Text API origin, default ${DEFAULT_BASE_URL}\n  --port <port>                Shortcut for localhost port\n  --trace <path>               JSONL trace output path\n  --checkpoint-dir <path>      Save checkpoint output directory\n  --checkpoint-interval <n>    Export save every n actions, default ${DEFAULT_CHECKPOINT_INTERVAL}\n  --max-steps <n>              Maximum semantic actions for smoke mode, default ${DEFAULT_MAX_STEPS}\n  --until-completion           Ignore --max-steps and play until strict Hall of Fame proof or a blocker\n  --route-policy <path>        Route policy JSON, default ${DEFAULT_ROUTE_POLICY_PATH}\n  --resume-checkpoint <path>   Load a previously exported checkpoint before playing\n  --stuck-repeat-limit <n>     Repeated movement signature limit, default ${DEFAULT_STUCK_REPEAT_LIMIT}\n  --actions-without-milestone-limit <n>  Actions without milestone progress, default ${DEFAULT_ACTIONS_WITHOUT_MILESTONE_LIMIT}\n  --repeated-failed-action-limit <n>     Repeated failed action limit, default ${DEFAULT_REPEATED_FAILED_ACTION_LIMIT}\n  --evidence <path>            Write human-readable run evidence\n  --validate-route             Validate route policy and exit\n  --test-stuck-detection       Exercise stuck classifier/rollback logic without API\n  --no-debug                   Read snapshots without ?debug=true\n`);
};

const resolveFromCwd = (path) => resolve(process.cwd(), path);

const ensureParentDir = async (filePath) => {
  await mkdir(dirname(resolveFromCwd(filePath)), { recursive: true });
};

const writeTextFile = async (filePath, text) => {
  await ensureParentDir(filePath);
  await writeFile(resolveFromCwd(filePath), text);
};

const writeJsonFile = async (filePath, value) => {
  await writeTextFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const readJsonFile = async (filePath) => JSON.parse(await readFile(resolveFromCwd(filePath), 'utf8'));

const stringValuesFrom = (value) => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringValuesFrom);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringValuesFrom);
  return [];
};

const validateSemanticOptions = (options, source) => {
  if (!Array.isArray(options)) {
    throw new HarnessError(`Snapshot options from ${source} must be an array.`);
  }

  for (const option of options) {
    if (!option || typeof option !== 'object') {
      throw new HarnessError(`Option from ${source} must be an object.`);
    }
    if (typeof option.id !== 'string' || option.id.length === 0) {
      throw new HarnessError(`Option from ${source} is missing a semantic id.`);
    }
    if (typeof option.label !== 'string' || typeof option.description !== 'string') {
      throw new HarnessError(`Option ${option.id} from ${source} is missing text fields.`);
    }
    if (typeof option.enabled !== 'boolean') {
      throw new HarnessError(`Option ${option.id} from ${source} is missing enabled boolean.`);
    }
    if (!option.action || typeof option.action !== 'object' || typeof option.action.type !== 'string') {
      throw new HarnessError(`Option ${option.id} from ${source} is missing semantic action payload.`);
    }

    const raw = stringValuesFrom(option).find((text) => RAW_CONTROL_PATTERN.test(text));
    if (raw) {
      throw new HarnessError(`Raw control leaked from ${source}: ${raw}`, { optionId: option.id, raw });
    }
  }
};

const assertSnapshot = (snapshot, source) => {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new HarnessError(`${source} did not return a snapshot object.`);
  }
  if (typeof snapshot.mode !== 'string' || typeof snapshot.version !== 'number' || typeof snapshot.summary !== 'string') {
    throw new HarnessError(`${source} snapshot is missing mode/version/summary.`);
  }
  validateSemanticOptions(snapshot.options, source);
};

const signatureFor = (snapshot) => JSON.stringify({
  mode: snapshot.mode,
  summary: snapshot.summary,
  options: snapshot.options.map((option) => ({ id: option.id, enabled: option.enabled }))
});

const parsedPositionFromSummary = (summary = '') => {
  const match = /facing\s+(\w+)\s+at\s+(\d+),\s*(\d+)\./iu.exec(summary);
  if (!match) return { x: null, y: null, facing: null };
  return {
    x: Number.parseInt(match[2], 10),
    y: Number.parseInt(match[3], 10),
    facing: match[1].toLowerCase()
  };
};

const mapIdFromSnapshot = (snapshot) => {
  if (snapshot.debug?.mapId) return snapshot.debug.mapId;
  const detailsMatch = /\bmap\s+(MAP_[A-Z0-9_]+)/u.exec(snapshot.details ?? '');
  if (detailsMatch) return detailsMatch[1];
  const optionMapIds = (snapshot.options ?? [])
    .map((option) => option?.action?.value?.mapId)
    .filter((mapId) => typeof mapId === 'string' && /^MAP_[A-Z0-9_]+$/u.test(mapId));
  if (optionMapIds.length > 0) {
    const counts = new Map();
    for (const mapId of optionMapIds) counts.set(mapId, (counts.get(mapId) ?? 0) + 1);
    return Array.from(counts.entries()).sort((left, right) => right[1] - left[1])[0]?.[0] ?? '';
  }
  return '';
};

const milestoneFlagSnapshot = (snapshot) => {
  const flags = debugProgressionFlags(snapshot);
  return {
    badges: Array.from({ length: 8 }, (_, index) => flags.has(`FLAG_BADGE${String(index + 1).padStart(2, '0')}_GET`)),
    eliteFour: {
      lorelei: flags.has('FLAG_DEFEATED_LORELEI'),
      bruno: flags.has('FLAG_DEFEATED_BRUNO'),
      agatha: flags.has('FLAG_DEFEATED_AGATHA'),
      lance: flags.has('FLAG_DEFEATED_LANCE'),
      champion: flags.has('FLAG_DEFEATED_CHAMP')
    },
    hallOfFame: flags.has('FLAG_SYS_GAME_CLEAR') && debugGameStat(snapshot, 'GAME_STAT_ENTERED_HOF') > 0
  };
};

const movementSignatureFor = (snapshot) => {
  const parsed = parsedPositionFromSummary(snapshot.summary);
  return {
    mode: snapshot.mode,
    mapId: mapIdFromSnapshot(snapshot) || null,
    x: snapshot.debug?.player?.x ?? snapshot.debug?.player?.tile?.x ?? parsed.x,
    y: snapshot.debug?.player?.y ?? snapshot.debug?.player?.tile?.y ?? parsed.y,
    facing: snapshot.debug?.player?.facing ?? parsed.facing,
    summary: snapshot.summary,
    battle: snapshot.mode === 'battle' ? snapshot.summary : null,
    dialogue: ['dialogue', 'message', 'menu', 'choice', 'trainerSee'].includes(snapshot.mode) ? snapshot.summary : null,
    milestones: milestoneFlagSnapshot(snapshot),
    enabledOptionIds: snapshot.options.filter((option) => option.enabled).map((option) => option.id).sort()
  };
};

const checkpointSignatureFor = (snapshot) => JSON.stringify({
  summary: snapshot.summary,
  options: snapshot.options.map((option) => ({ id: option.id, enabled: option.enabled }))
});

const snapshotSearchText = (snapshot) => stringValuesFrom(snapshot).join('\n').toLowerCase();

const includesAnyMarker = (text, markers = []) => markers.some((marker) => text.includes(String(marker).toLowerCase()));

const hasAnyDebugMarker = (snapshot, markers = []) => includesAnyMarker(snapshotSearchText(snapshot.debug ?? {}), markers);

const hasAnySummaryMarker = (snapshot, markers = []) => includesAnyMarker(String(snapshot.summary ?? '').toLowerCase(), markers);

const validateRoutePolicy = (policy) => {
  if (!policy || typeof policy !== 'object') throw new HarnessError('Route policy must be a JSON object.');
  if (!Array.isArray(policy.milestones)) throw new HarnessError('Route policy must include a milestones array.');
  if (!policy.starterTeamPolicy?.starterChoice || !policy.starterTeamPolicy?.selectionPolicy) {
    throw new HarnessError('Route policy must include starter/team policy.');
  }
  if (!Array.isArray(policy.allowedStrategies) || policy.allowedStrategies.length === 0) {
    throw new HarnessError('Route policy must include allowed API strategies.');
  }
  if (!policy.checkpointPolicy?.labels?.beforeEliteFour || !policy.checkpointPolicy?.labels?.beforeChampion || !policy.checkpointPolicy?.labels?.afterHallOfFame) {
    throw new HarnessError('Route policy checkpoint labels must cover before Elite Four, before Champion, and after Hall of Fame.');
  }
  for (const field of ['identicalSnapshotSummaryOptionsLimit', 'actionsWithoutMilestoneLimit', 'repeatedFailedActionsLimit']) {
    if (!Number.isInteger(policy.stuckDetection?.[field]) || policy.stuckDetection[field] < 1) {
      throw new HarnessError(`Route policy stuckDetection.${field} must be a positive integer.`);
    }
  }

  const milestonesById = new Map(policy.milestones.map((milestone) => [milestone.id, milestone]));
  const missing = REQUIRED_MILESTONE_IDS.filter((id) => !milestonesById.has(id));
  if (missing.length > 0) throw new HarnessError('Route policy is missing required milestones.', { missing });

  for (const id of REQUIRED_MILESTONE_IDS) {
    const milestone = milestonesById.get(id);
    if (typeof milestone.name !== 'string' || milestone.name.length === 0) throw new HarnessError(`Milestone ${id} is missing name.`);
    if (typeof milestone.checkpointLabel !== 'string' || milestone.checkpointLabel.length === 0) throw new HarnessError(`Milestone ${id} is missing checkpointLabel.`);
    if (typeof milestone.nextGoalPolicy !== 'string' || milestone.nextGoalPolicy.length === 0) throw new HarnessError(`Milestone ${id} is missing nextGoalPolicy.`);
    if (milestone.detector?.signature !== policy.detectorFunctionSignature) throw new HarnessError(`Milestone ${id} detector signature does not match policy signature.`);
    if (!Array.isArray(milestone.detector.summaryAny) || milestone.detector.summaryAny.length === 0) throw new HarnessError(`Milestone ${id} detector needs summaryAny markers.`);
  }

  return policy;
};

const loadRoutePolicy = async (filePath) => validateRoutePolicy(await readJsonFile(filePath));

const debugProgressionFlags = (snapshot) => new Set(
  Array.isArray(snapshot.debug?.progression?.flags) ? snapshot.debug.progression.flags : []
);

const debugGameStat = (snapshot, statId) => {
  const value = snapshot.debug?.progression?.gameStats?.[statId];
  return typeof value === 'number' ? value : 0;
};

const strictMilestoneMatch = (snapshot, milestone) => {
  const text = snapshotSearchText(snapshot);
  const flags = debugProgressionFlags(snapshot);
  switch (milestone.id) {
    case 'boulder-badge': return /Boulder Badge/iu.test(text) || flags.has('FLAG_BADGE01_GET');
    case 'cascade-badge': return /Cascade Badge/iu.test(text) || flags.has('FLAG_BADGE02_GET');
    case 'thunder-badge': return /Thunder Badge/iu.test(text) || flags.has('FLAG_BADGE03_GET');
    case 'rainbow-badge': return /Rainbow Badge/iu.test(text) || flags.has('FLAG_BADGE04_GET');
    case 'soul-badge': return /Soul Badge/iu.test(text) || flags.has('FLAG_BADGE05_GET');
    case 'marsh-badge': return /Marsh Badge/iu.test(text) || flags.has('FLAG_BADGE06_GET');
    case 'volcano-badge': return /Volcano Badge/iu.test(text) || flags.has('FLAG_BADGE07_GET');
    case 'earth-badge': return /Earth Badge/iu.test(text) || flags.has('FLAG_BADGE08_GET');
    case 'elite-four-lorelei': return flags.has('FLAG_DEFEATED_LORELEI');
    case 'elite-four-bruno': return flags.has('FLAG_DEFEATED_BRUNO');
    case 'elite-four-agatha': return flags.has('FLAG_DEFEATED_AGATHA');
    case 'elite-four-lance': return flags.has('FLAG_DEFEATED_LANCE');
    case 'champion': return flags.has('FLAG_DEFEATED_CHAMP');
    case 'hall-of-fame': return flags.has('FLAG_SYS_GAME_CLEAR') && debugGameStat(snapshot, 'GAME_STAT_ENTERED_HOF') > 0;
    default: return null;
  }
};

const detectMilestone = (snapshot, milestone) => {
  const text = snapshotSearchText(snapshot);
  const detector = milestone.detector ?? {};
  const modeMatches = !Array.isArray(detector.modeAny) || detector.modeAny.length === 0 || detector.modeAny.includes(snapshot.mode);
  if (!modeMatches) return false;
  const strict = strictMilestoneMatch(snapshot, milestone);
  if (strict !== null) return strict;
  if (Array.isArray(detector.requireSummaryAny) && !hasAnySummaryMarker(snapshot, detector.requireSummaryAny)) return false;
  if (Array.isArray(detector.requireDebugAny) && !hasAnyDebugMarker(snapshot, detector.requireDebugAny)) return false;
  if (Array.isArray(detector.summaryAny) && hasAnySummaryMarker(snapshot, detector.summaryAny)) return true;
  return hasAnyDebugMarker(snapshot, detector.debugAny);
};

const detectNewMilestones = (snapshot, policy, completedMilestoneIds) => policy.milestones
  .filter((milestone) => !completedMilestoneIds.has(milestone.id) && detectMilestone(snapshot, milestone));

const ROUTE_PROGRESS_PATTERNS = [
  /received OAK['’]S PARCEL/iu,
  /delivered OAK['’]S PARCEL/iu,
  /POK[eé]DEX/iu,
  /great undertaking in POK[eé]MON history/iu,
  /Don't bother coming around to my place after this/iu
];

const routeProgressSignature = (snapshot) => {
  const text = snapshotSearchText(snapshot);
  const pattern = ROUTE_PROGRESS_PATTERNS.find((candidate) => candidate.test(text));
  if (pattern) return pattern.source;
  if (snapshot.mode === 'overworld' && /\b(?:ROUTE\s*\d+|VIRIDIAN FOREST|PEWTER CITY|CERULEAN CITY|VERMILION CITY|LAVENDER TOWN|CELADON CITY|FUCHSIA CITY|SAFFRON CITY|ROCK TUNNEL|VICTORY ROAD|INDIGO PLATEAU|POK[eé]MON LEAGUE)\b|S\.S\.\s*ANNE/iu.test(snapshot.summary)) {
    return `overworld:${snapshot.summary}`;
  }
  if (['dialogue', 'message', 'menu', 'choice'].includes(snapshot.mode) && /(?:LORELEI|BRUNO|AGATHA|LANCE|CHAMPION|ELITE FOUR|POK[eé]MON LEAGUE)/iu.test(snapshot.summary)) {
    return `league-dialogue:${snapshot.summary}`;
  }
  if (/^(?:wild|trainer) battle:/iu.test(snapshot.summary)) {
    return `battle:${snapshot.summary}`;
  }
  if (snapshot.mode === 'trainerSee' || /spotted you\.|Hey, wait up!/iu.test(snapshot.summary)) {
    return `trainer:${snapshot.summary}`;
  }
  return null;
};

const assertNoServerError = (response, endpoint) => {
  if (response.status >= 500) {
    throw new HarnessError('Stuck detection tripped on API 5xx response.', { endpoint, status: response.status, body: response.body });
  }
};

class TextApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async request(path, { method = 'GET', body } = {}) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    const json = text.length === 0 ? null : JSON.parse(text);
    return { status: response.status, body: json };
  }

  async createSession() {
    return this.request('/sessions', { method: 'POST' });
  }

  async readState(sessionId, debug = true) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/state${debug ? '?debug=true' : ''}`);
  }

  async executeAction(sessionId, version, actionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/actions`, {
      method: 'POST',
      body: { version, actionId }
    });
  }

  async exportSave(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/save`);
  }

  async importSave(sessionId, save) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/load`, {
      method: 'POST',
      body: save
    });
  }

  async deleteSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  }
}

class RouteProgressTracker {
  constructor(policy) {
    this.policy = policy;
    this.completedMilestoneIds = new Set();
    this.completedRouteProgressSignatures = new Set();
    this.actionsSinceMilestone = 0;
  }

  observe(snapshot) {
    const milestones = detectNewMilestones(snapshot, this.policy, this.completedMilestoneIds);
    for (const milestone of milestones) this.completedMilestoneIds.add(milestone.id);
    if (snapshot.mode === 'battle') {
      this.actionsSinceMilestone = 0;
      return milestones;
    }
    const progressSignature = routeProgressSignature(snapshot);
    const isNewRouteProgress = progressSignature !== null && !this.completedRouteProgressSignatures.has(progressSignature);
    if (progressSignature !== null) this.completedRouteProgressSignatures.add(progressSignature);
    if (milestones.length > 0 || isNewRouteProgress) this.actionsSinceMilestone = 0;
    return milestones;
  }

  recordAction() {
    this.actionsSinceMilestone += 1;
  }
}

class StuckRecoveryTracker {
  constructor(options, policy) {
    this.repeatLimit = options.stuckRepeatLimit ?? policy.stuckDetection.identicalSnapshotSummaryOptionsLimit;
    this.actionsWithoutMilestoneLimit = options.actionsWithoutMilestoneLimit ?? policy.stuckDetection.actionsWithoutMilestoneLimit;
    this.repeatedFailedActionLimit = options.repeatedFailedActionLimit ?? policy.stuckDetection.repeatedFailedActionsLimit;
    this.previousSignature = null;
    this.repeatedSignatureCount = 0;
    this.failedActionCounts = new Map();
    this.blackoutSignatures = new Map();
    this.latestCheckpoint = null;
  }

  rememberCheckpoint(checkpoint) {
    this.latestCheckpoint = checkpoint;
  }

  observeSnapshot(snapshot, step, actionsSinceMilestone) {
    const signatureDetails = movementSignatureFor(snapshot);
    const signature = JSON.stringify(signatureDetails);
    this.repeatedSignatureCount = signature === this.previousSignature ? this.repeatedSignatureCount + 1 : 1;
    this.previousSignature = signature;
    if (this.repeatedSignatureCount > this.repeatLimit) {
      this.throwStuck('unchanged-movement-signature', { step, repeatedSignatureCount: this.repeatedSignatureCount, signature: signatureDetails });
    }
    if (actionsSinceMilestone >= this.actionsWithoutMilestoneLimit) {
      this.throwStuck('actions-without-milestone-progress', { step, actionsSinceMilestone, signature: signatureDetails });
    }

    const text = snapshotSearchText(snapshot);
    if (snapshot.mode === 'battle' && (text.includes('blackout') || text.includes('blacked out') || text.includes('whited out'))) {
      const count = (this.blackoutSignatures.get(signature) ?? 0) + 1;
      this.blackoutSignatures.set(signature, count);
      if (count > this.repeatLimit) this.throwStuck('battle-blackout-loop-without-recovery', { step, count, signature: signatureDetails });
    }
  }

  recordActionFailure(actionId, status, body, step, signature = null) {
    const key = `${actionId}:${status}:${JSON.stringify(body)}`;
    const count = (this.failedActionCounts.get(key) ?? 0) + 1;
    this.failedActionCounts.set(key, count);
    if (count >= this.repeatedFailedActionLimit) {
      this.throwStuck('repeated-failed-action', { actionId, status, body, step, repeatedFailedActionCount: count, signature });
    }
  }

  throwStuck(reason, details = {}) {
    throw new HarnessError(`Stuck detection tripped: ${reason}.`, {
      reason,
      rollbackCheckpoint: this.latestCheckpoint?.path ?? null,
      checkpointLabel: this.latestCheckpoint?.label ?? null,
      ...details
    });
  }
}

const rollbackToLastCheckpoint = async (client, sessionId, stuckTracker, statuses) => {
  if (!stuckTracker.latestCheckpoint) return null;
  const loadResponse = await client.importSave(sessionId, stuckTracker.latestCheckpoint.save);
  statuses.push({ endpoint: 'POST /sessions/:id/load rollback', status: loadResponse.status, expected: 200 });
  assertNoServerError(loadResponse, 'POST /sessions/:id/load rollback');
  if (loadResponse.status !== 200) {
    throw new HarnessError('Save/load rollback failed.', {
      status: loadResponse.status,
      body: loadResponse.body,
      checkpoint: stuckTracker.latestCheckpoint.path
    });
  }
  assertSnapshot(loadResponse.body, 'POST /sessions/:id/load rollback');
  return loadResponse.body;
};

class JsonlTrace {
  constructor(filePath, rotateBytes = DEFAULT_TRACE_ROTATE_BYTES) {
    this.filePath = filePath;
    this.rotateBytes = rotateBytes;
    this.lines = [];
  }

  record(entry) {
    this.lines.push(JSON.stringify({
      timestamp: new Date().toISOString(),
      mode: HARNESS_MODE,
      ...entry
    }));
  }

  async flush() {
    if (this.lines.length === 0) {
      await writeTextFile(this.filePath, '');
      return;
    }
    const chunks = [];
    let current = [];
    let currentBytes = 0;
    for (const line of this.lines) {
      const lineBytes = Buffer.byteLength(`${line}\n`);
      if (current.length > 0 && currentBytes + lineBytes > this.rotateBytes) {
        chunks.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(line);
      currentBytes += lineBytes;
    }
    if (current.length > 0) chunks.push(current);
    if (chunks.length === 1) {
      await writeTextFile(this.filePath, `${chunks[0].join('\n')}\n`);
      return;
    }
    for (let index = 0; index < chunks.length; index += 1) {
      const suffix = `.part-${String(index + 1).padStart(3, '0')}`;
      await writeTextFile(`${this.filePath}${suffix}`, `${chunks[index].join('\n')}\n`);
    }
  }
}

const ROUTE_LABEL_PRIORITY = [
  /bulbasaur/iu,
  /continue|next|yes|confirm|ok/iu,
  /fight|ember|vine whip|water gun|scratch|tackle|quick attack|bite|gust|wing attack|thunderbolt|surf|earthquake|flamethrower/iu,
  /exit .*pallet town/iu,
  /viridian city mart|pokemon mart|pok[eé]mon mart|\bmart\b/iu,
  /route\s*24|route\s*25|nugget|bill|sea cottage/iu,
  /route\s*3|mt\. moon|cerulean city|cerulean gym/iu,
  /route\s*1\b|viridian city|route\s*2\b|viridian forest|pewter city|pewter gym/iu,
  /route\s*5|route\s*6|vermilion city|s\.s\. anne|vermilion gym/iu,
  /rock tunnel|lavender town|celadon city|celadon gym|rocket|pokemon tower/iu,
  /safari zone center|enter safari|safari zone entrance/iu,
  /fuchsia city|fuchsia gym|saffron city|saffron gym|cinnabar island|cinnabar gym|viridian gym/iu,
  /route\s*22|victory road|indigo plateau|pokemon league|elite four|lorelei|bruno|agatha|lance|champion|hall of fame/iu
];

const MART_PRIORITY_PATTERN = /viridian city mart|pokemon mart|pok[eé]mon mart|viridian mart clerk|\bmart\b/iu;
const OAKS_PARCEL_PATTERN = /OAK['’]S PARCEL/iu;
const BOULDER_BADGE_PATTERN = /Boulder Badge|FLAG_BADGE01_GET/iu;
const snapshotHasBoulderBadge = (snapshot) => {
  const flags = snapshot.debug?.progression?.flags;
  return Array.isArray(flags) && flags.includes('FLAG_BADGE01_GET')
    || BOULDER_BADGE_PATTERN.test(snapshot.summary);
};
const CASCADE_BADGE_PATTERN = /Cascade Badge|FLAG_BADGE02_GET/iu;
const snapshotHasCascadeBadge = (snapshot) => {
  const flags = snapshot.debug?.progression?.flags;
  return Array.isArray(flags) && flags.includes('FLAG_BADGE02_GET')
    || CASCADE_BADGE_PATTERN.test(snapshot.summary);
};

const snapshotHasBadge = (snapshot, badgeNumber) => debugProgressionFlags(snapshot).has(`FLAG_BADGE${String(badgeNumber).padStart(2, '0')}_GET`);

const createActionSelectionContext = () => ({
  starterChosen: false,
  pokedexReceived: false,
  oakParcelReceived: false,
  parcelPickupNeeded: true,
  forestNorthReached: false,
  boulderBadgeEarned: false,
  preBrockHealNeeded: true,
  postRoute3HealNeeded: false,
  recoveryNeeded: false,
  route4CenterVisited: false,
  postCascadeCeruleanHealNeeded: true,
  route24RocketRecruitmentDone: false,
  billPcNeeded: false,
  billPcDone: false,
  cutObtained: false,
  mtMoonFossilChoiceReady: false,
  mtMoonFossilTaken: false,
  cascadeBadgeEarned: false,
  vermilionTrashFirstLockFound: false,
  vermilionTrashSecondLockFound: false,
  lavenderPokemonCenterHealed: false,
  fuchsiaPokemonCenterHealed: false,
  saffronPokemonCenterHealed: false,
  teaAcquired: false,
  silphCoCleared: false,
  surfTaughtForCinnabar: false,
  earthBadgeEarned: false,
  victoryRoadEntered: false,
  lateGameGrinding: false,
  lateGameGrindHealNeeded: false,
  lateGameGrindTargetLevel: 100,
  lateGameGrindTargetReached: false,
  indigoPlateauHealed: false,
  indigoPlateauSuppliesBought: false,
  indigoPlateauRevivesBought: 0,
  indigoPlateauHpMedicineBought: 0,
  eliteFourFullRestoresUsed: 0,
  eliteFourRevivesUsed: 0,
  eliteFourHpMedicineDepleted: false,
  pendingEliteFourFullRestore: false,
  pendingEliteFourRevive: false,
  pendingLoreleiLaprasSwitch: false,
  pendingChampionRhydonCharizardFullRestore: false,
  championRhydonCharizardFullRestoreUsed: false,
  championRhydonCharizardFullRestoresUsed: 0,
  championRhydonDragonRagesUsed: 0,
  championRhydonHpMedicineDepleted: false,
  championRhydonLaprasSurfUsed: false,
  pendingChampionRhydonRevive: false,
  pendingChampionRhydonReviveTarget: null,
  championRhydonRevivesDepleted: false,
  championRhydonPerishSongUsed: false,
  pendingChampionRhydonFullRestore: false,
  championRhydonFullRestoreUsed: false,
  pendingChampionLaprasSwitch: false,
  mistyStarmieSmokescreensUsed: 0,
  loreleiBattleCommandCounts: new Map(),
  loreleiBattleMoveCounts: new Map(),
  route23Scene: 1,
  silph3Door1Opened: false,
  silph7Door1Opened: false,
  silph11DoorOpened: false,
  silph11fGrunt1Defeated: false,
  silphElevatorFloorSelected: false,
  rocketHideoutElevatorFloorSelected: false,
  goldTeethObtained: false,
  pokemonMansionSwitchPressed: false,
  pokemonMansion1fSwitchPressed: false,
  mtMoonB2fDefeatedGrunts: new Set(),
  vermilionGymDefeatedTrainers: new Set(),
  celadonGymDefeatedTrainers: new Set()
});

const valueContainsItem = (value, itemId) => {
  if (value === itemId) return true;
  if (Array.isArray(value)) return value.some((entry) => valueContainsItem(entry, itemId));
  if (value !== null && typeof value === 'object') {
    if (value.itemId === itemId) return true;
    return Object.values(value).some((entry) => valueContainsItem(entry, itemId));
  }
  return false;
};

const snapshotHasInventoryItem = (snapshot, itemId) =>
  valueContainsItem(snapshot.debug?.inventory, itemId)
  || valueContainsItem(snapshot.debug?.bag, itemId)
  || valueContainsItem(snapshot.bag, itemId);

const snapshotHasSecretKey = (snapshot) =>
  snapshotHasInventoryItem(snapshot, 'ITEM_SECRET_KEY')
  || debugProgressionFlags(snapshot).has('FLAG_HIDE_POKEMON_MANSION_B1F_SECRET_KEY');

const snapshotHasOakParcel = (snapshot) => {
  if (OAKS_PARCEL_PATTERN.test(snapshot.summary)) return true;
  return snapshotHasInventoryItem(snapshot, 'ITEM_OAKS_PARCEL');
};

const snapshotHasCutHm = (snapshot) => debugProgressionFlags(snapshot).has('FLAG_GOT_HM01')
  || snapshotHasInventoryItem(snapshot, 'ITEM_HM01')
  || /(?:received|obtained|got)\s+(?:HM0?1|CUT)|S\.S\.\s*ANNE will set sail soon/iu.test(snapshot.summary);

const snapshotHasSurfHm = (snapshot) => debugProgressionFlags(snapshot).has('FLAG_GOT_HM03')
  || snapshotHasInventoryItem(snapshot, 'ITEM_HM03')
  || /(?:received|obtained|got)\s+(?:HM0?3|SURF)/iu.test(snapshot.summary);

const snapshotHasGoldTeeth = (snapshot) => debugProgressionFlags(snapshot).has('FLAG_HIDE_SAFARI_ZONE_WEST_GOLD_TEETH')
  || snapshotHasInventoryItem(snapshot, 'ITEM_GOLD_TEETH')
  || /(?:found|obtained|got|received)\s+(?:the\s+)?GOLD\s+TEETH/iu.test(snapshot.summary);

const snapshotHasStrengthHm = (snapshot) => debugProgressionFlags(snapshot).has('FLAG_GOT_HM04')
  || snapshotHasInventoryItem(snapshot, 'ITEM_HM04')
  || /(?:received|obtained|got)\s+(?:HM0?4|STRENGTH)/iu.test(snapshot.summary);

const snapshotHasPartyMove = (snapshot, moveId) => {
  const party = snapshot.debug?.party ?? snapshot.party;
  return valueContainsItem(party, moveId)
    || new RegExp(`\\b${moveId.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\b`, 'iu').test(snapshotSearchText(party ?? {}));
};

const snapshotHasSurfMove = (snapshot) => snapshotHasPartyMove(snapshot, 'MOVE_SURF')
  || snapshotHasPartyMove(snapshot, 'SURF');

const snapshotHasCutMove = (snapshot) => snapshotHasPartyMove(snapshot, 'MOVE_CUT')
  || snapshotHasPartyMove(snapshot, 'CUT');

const snapshotHasLaprasGift = (snapshot) => debugProgressionFlags(snapshot).has('FLAG_GOT_LAPRAS_FROM_SILPH')
  || valueContainsItem(snapshot.debug?.party, 'LAPRAS')
  || /obtained a LAPRAS|got LAPRAS|LAPRAS from/iu.test(snapshotSearchText(snapshot));

const snapshotNeedsSilphLapras = (snapshot) =>
  snapshotHasSurfHm(snapshot) && !snapshotHasSurfMove(snapshot) && !snapshotHasLaprasGift(snapshot);

const observeActionSelectionSnapshot = (context, snapshot) => {
  const keyItems = snapshot.debug?.inventory?.keyItems;
  if (Array.isArray(keyItems)
    && keyItems.includes('ITEM_TEACHY_TV')
    && !keyItems.includes('ITEM_OAKS_PARCEL')
    && !context.pokedexReceived) {
    context.starterChosen = true;
    context.oakParcelReceived = false;
    context.parcelPickupNeeded = true;
  }
  if (/PLAYER received the (?:BULBASAUR|SQUIRTLE|CHARMANDER)/iu.test(snapshot.summary)) {
    context.starterChosen = true;
  }
  if (snapshotHasOakParcel(snapshot)) {
    context.oakParcelReceived = true;
    context.parcelPickupNeeded = false;
  }
  if (/POK[eé]DEX/iu.test(snapshot.summary)) {
    context.pokedexReceived = true;
    context.oakParcelReceived = false;
    context.parcelPickupNeeded = false;
  }
  if (snapshotHasBoulderBadge(snapshot) || /Go to the GYM in CERULEAN|very gifted as a POK[eé]MON TRAINER/iu.test(snapshot.summary)) {
    context.boulderBadgeEarned = true;
    context.preBrockHealNeeded = false;
  }
  if (snapshotHasCascadeBadge(snapshot)) {
    context.cascadeBadgeEarned = true;
  }
  if (snapshotHasBadge(snapshot, 8)) {
    context.earthBadgeEarned = true;
  }
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  if (charizard && Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel) {
    context.lateGameGrindTargetReached = true;
  }
  if (context.lateGameGrinding && charizard && Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel) {
    context.lateGameGrinding = false;
    context.lateGameGrindHealNeeded = false;
    context.indigoPlateauHealed = false;
  }
  if (context.lateGameGrinding && snapshot.mode === 'overworld' && charizard && Number(charizard.hp ?? 0) > 0) {
    context.lateGameGrindHealNeeded = false;
  }
  if (context.lateGameGrinding
    && /^wild battle:/iu.test(snapshot.summary)
    && !/^wild battle:\s+CHARIZARD\s+faces\b/iu.test(snapshot.summary)
    && (!charizard || Number(charizard.hp ?? 0) <= 0)) {
    context.lateGameGrindHealNeeded = true;
  }
  if (/^MAP_VICTORY_ROAD_(?:1F|2F|3F)$/iu.test(mapIdFromSnapshot(snapshot))) {
    context.victoryRoadEntered = true;
  }
  const route23BadgeSceneByText = [
    ['CASCADEBADGE', 2],
    ['THUNDERBADGE', 3],
    ['RAINBOWBADGE', 4],
    ['SOULBADGE', 5],
    ['MARSHBADGE', 6],
    ['VOLCANOBADGE', 7],
    ['EARTHBADGE', 8]
  ];
  for (const [badgeText, scene] of route23BadgeSceneByText) {
    if (new RegExp(`Oh! That is the ${badgeText}|\\b${badgeText}\\b[\\s\\S]*go right ahead|go right ahead[\\s\\S]*\\b${badgeText}\\b`, 'iu').test(snapshot.summary)) {
      context.route23Scene = Math.max(context.route23Scene ?? 1, scene);
    }
  }
  if (debugProgressionFlags(snapshot).has('FLAG_POKEMON_MANSION_SWITCH_STATE')
    || /Who wouldn't\?/iu.test(snapshot.summary)) {
    context.pokemonMansionSwitchPressed = true;
  }
  if (/MAP_POKEMON_MANSION_1F\b/iu.test(mapIdFromSnapshot(snapshot))
    && /Who wouldn't\?/iu.test(snapshot.summary)) {
    context.pokemonMansion1fSwitchPressed = true;
  }
  if (/\b(?:ROUTE\s*4|MT\.?\s*MOON)\b/iu.test(snapshot.summary) || /MAP_(?:ROUTE4|MT_MOON)/iu.test(mapIdFromSnapshot(snapshot))) {
    context.boulderBadgeEarned = true;
    context.preBrockHealNeeded = false;
  }
  if (/restored|full health|hope to see you again/iu.test(snapshot.summary)) {
    context.preBrockHealNeeded = false;
    if (/CERULEAN|MAP_CERULEAN_CITY_POKEMON_CENTER_1F/iu.test(`${snapshot.summary}\n${snapshot.details ?? ''}\n${mapIdFromSnapshot(snapshot)}`)) {
      context.postCascadeCeruleanHealNeeded = false;
    }
    context.recoveryNeeded = false;
    if (/ROUTE4|ROUTE\s*4|MT\.?\s*MOON/iu.test(`${snapshot.summary}\n${snapshot.details ?? ''}\n${mapIdFromSnapshot(snapshot)}`)) {
      context.postRoute3HealNeeded = false;
    }
    if (/LAVENDER|MAP_LAVENDER_TOWN_POKEMON_CENTER_1F/iu.test(`${snapshot.summary}\n${snapshot.details ?? ''}\n${mapIdFromSnapshot(snapshot)}`)) {
      context.lavenderPokemonCenterHealed = true;
    }
    if (/FUCHSIA|MAP_FUCHSIA_CITY_POKEMON_CENTER_1F/iu.test(`${snapshot.summary}\n${snapshot.details ?? ''}\n${mapIdFromSnapshot(snapshot)}`)) {
      context.fuchsiaPokemonCenterHealed = true;
    }
    if (/SAFFRON|MAP_SAFFRON_CITY_POKEMON_CENTER_1F/iu.test(`${snapshot.summary}\n${snapshot.details ?? ''}\n${mapIdFromSnapshot(snapshot)}`)) {
      context.saffronPokemonCenterHealed = true;
    }
    if (/INDIGO|MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F/iu.test(`${snapshot.summary}\n${snapshot.details ?? ''}\n${mapIdFromSnapshot(snapshot)}`)) {
      context.indigoPlateauHealed = true;
      context.lateGameGrindHealNeeded = false;
    }
  }
  if (/protecting the exhausted|fainted|black(?:ed)? out|whited out/iu.test(snapshot.summary)) {
    context.recoveryNeeded = true;
    if (context.earthBadgeEarned && context.victoryRoadEntered) {
      context.lateGameGrinding = true;
    }
    context.indigoPlateauSuppliesBought = false;
    context.indigoPlateauHpMedicineBought = 0;
    context.indigoPlateauRevivesBought = 0;
    context.eliteFourHpMedicineDepleted = false;
    context.pendingEliteFourFullRestore = false;
    context.pendingLoreleiLaprasSwitch = false;
    context.pendingChampionRhydonCharizardFullRestore = false;
    context.championRhydonCharizardFullRestoreUsed = false;
    context.championRhydonCharizardFullRestoresUsed = 0;
    context.championRhydonDragonRagesUsed = 0;
    context.championRhydonHpMedicineDepleted = false;
    context.championRhydonLaprasSurfUsed = false;
    context.pendingChampionRhydonRevive = false;
    context.pendingChampionRhydonReviveTarget = null;
    context.championRhydonRevivesDepleted = false;
    context.championRhydonPerishSongUsed = false;
    context.pendingChampionRhydonFullRestore = false;
    context.championRhydonFullRestoreUsed = false;
    context.pendingChampionLaprasSwitch = false;
  }
  if (/MtMoon_B2F_ObjectEvent_Grunt3: If you find a fossil/iu.test(snapshot.summary)) {
    context.mtMoonB2fGrunt3Done = true;
  }
  if (/MtMoon_B2F_ObjectEvent_Grunt2: Darn it all/iu.test(snapshot.summary)) {
    context.mtMoonB2fGrunt2Done = true;
  }
  if (/MtMoon_B2F_ObjectEvent_Grunt4: POK[eé]MON lived here long before people came/iu.test(snapshot.summary)) {
    context.mtMoonB2fGrunt4Done = true;
  }
  if (/LOCALID_ROUTE24_ROCKET: (?:With your ability|Come on, think of the opportunity)/iu.test(snapshot.summary)) {
    context.route24RocketRecruitmentDone = true;
  }
  if (/LOCALID_BILL_HUMAN: (?:When I do, go to my PC and run the Cell Separation System|Go on, check out my PC)/iu.test(snapshot.summary)) {
    context.billPcNeeded = true;
  }
  if (debugProgressionFlags(snapshot).has('BILL_IN_TELEPORTER')) {
    context.billPcNeeded = true;
  }
  if (/BILL's favorite POK[eé]MON list|Which POK[eé]MON do you want to see/iu.test(snapshot.summary)
    || /LOCALID_BILL_HUMAN: (?:That cruise ship S\.S\. ANNE is in VERMILION CITY|Why don't you go instead of me)/iu.test(snapshot.summary)
    || debugProgressionFlags(snapshot).has('FLAG_HELPED_BILL_IN_SEA_COTTAGE')) {
    context.billPcNeeded = false;
    context.billPcDone = true;
  }
  if (Array.isArray(keyItems) && keyItems.includes('ITEM_SS_TICKET') || /S\.S\.\s*TICKET/iu.test(snapshot.summary)) {
    context.billPcNeeded = false;
    context.billPcDone = true;
  }
  if (snapshotHasCutHm(snapshot)) {
    context.cutObtained = true;
  }
  if (snapshotHasSurfMove(snapshot)) {
    context.surfTaughtForCinnabar = true;
  }
  if (snapshotHasInventoryItem(snapshot, 'ITEM_TEA')
    || debugProgressionFlags(snapshot).has('FLAG_GOT_TEA')
    || /Nothing beats thirst like some hot TEA|My dear POK[eé]MON keep me compa|That TEA looks tasty|share this TEA with the other guards/iu.test(snapshot.summary)) {
    context.teaAcquired = true;
  }
  if (/LOCALID_SILPH_CO_11F_GRUNT1: Watch your step/iu.test(snapshot.summary)) {
    context.silph11fGrunt1Defeated = true;
  }
  if (snapshotHasInventoryItem(snapshot, 'ITEM_MASTER_BALL')
    || /MASTER BALL|secret prototype MASTER|catch any POK[eé]MON without fail|FLAG_HIDE_SAFFRON_ROCKETS|FLAG_GOT_MASTER_BALL_FROM_SILPH/iu.test(snapshotSearchText(snapshot))) {
    context.silphCoCleared = true;
  }
  if (/Bingo!\s+The CARD KEY opened the door!|The door is open/iu.test(snapshot.summary)
    && /MAP_SILPH_CO_3F\b/iu.test(mapIdFromSnapshot(snapshot))) {
    context.silph3Door1Opened = true;
  }
  if (/Bingo!\s+The CARD KEY opened the door!|The door is open/iu.test(snapshot.summary)
    && /MAP_SILPH_CO_7F\b/iu.test(mapIdFromSnapshot(snapshot))) {
    context.silph7Door1Opened = true;
  }
  if (/Bingo!\s+The CARD KEY opened the door!|The door is open/iu.test(snapshot.summary)
    && /MAP_SILPH_CO_11F\b/iu.test(mapIdFromSnapshot(snapshot))) {
    context.silph11DoorOpened = true;
  }
  if (debugProgressionFlags(snapshot).has('FLAG_SILPH_3F_DOOR_1')) {
    context.silph3Door1Opened = true;
  }
  if (debugProgressionFlags(snapshot).has('FLAG_SILPH_7F_DOOR_1')) {
    context.silph7Door1Opened = true;
  }
  if (debugProgressionFlags(snapshot).has('FLAG_SILPH_11F_DOOR')) {
    context.silph11DoorOpened = true;
  }
  const vars = snapshot.debug?.progression?.vars ?? snapshot.debug?.vars ?? {};
  if ((vars.VAR_VERMILION_GYM_TRASH_FIRST_LOCK ?? 0) !== 0 || /first electric lock opened/iu.test(snapshot.summary)) {
    context.vermilionTrashFirstLockFound = true;
  }
  if ((vars.VAR_VERMILION_GYM_TRASH_SECOND_LOCK ?? 0) !== 0 || /second electric lock (?:opened|is open)/iu.test(snapshot.summary)) {
    context.vermilionTrashFirstLockFound = true;
    context.vermilionTrashSecondLockFound = true;
  }
  const mtMoonB2fGruntLine = /MtMoon_B2F_ObjectEvent_Grunt(\d+):/iu.exec(snapshot.summary);
  if (mtMoonB2fGruntLine) {
    context.mtMoonB2fDefeatedGrunts.add(mtMoonB2fGruntLine[1]);
  }
  const vermilionGymTrainerLine = /VermilionCity_Gym_ObjectEvent_(Baily|Dwayne|Tucker):/iu.exec(snapshot.summary);
  if (vermilionGymTrainerLine) {
    context.vermilionGymDefeatedTrainers.add(vermilionGymTrainerLine[1].toLowerCase());
  }
  const celadonGymTrainerLine = /CeladonCity_Gym_ObjectEvent_(Kay|Bridget|Tina|Tamia|Lori|Lisa|Mary):/iu.exec(snapshot.summary);
  if (celadonGymTrainerLine) {
    context.celadonGymDefeatedTrainers.add(celadonGymTrainerLine[1].toLowerCase());
  }
  if (/LOCALID_MIGUEL: (?:We'll each take a fossil! No being greedy!|Far away, on CINNABAR ISLAND, there's a POK[eé]MON LAB)/iu.test(snapshot.summary)) {
    context.mtMoonFossilChoiceReady = true;
  }
  if (debugProgressionFlags(snapshot).has('FLAG_GOT_FOSSIL_FROM_MT_MOON')
    || (Array.isArray(keyItems) && keyItems.some((item) => /ITEM_(?:DOME|HELIX)_FOSSIL/iu.test(item)))) {
    context.mtMoonFossilChoiceReady = true;
    context.mtMoonFossilTaken = true;
  }
  if (/MAP_ROUTE4_POKEMON_CENTER_1F/iu.test(mapIdFromSnapshot(snapshot))) {
    context.route4CenterVisited = true;
  }
  const forestPosition = /VIRIDIAN FOREST, facing \w+ at \d+, (\d+)\./iu.exec(snapshot.summary);
  if (forestPosition && Number.parseInt(forestPosition[1], 10) <= 20) context.forestNorthReached = true;
  const route2Position = /ROUTE\s*2, facing \w+ at \d+, (\d+)\./iu.exec(snapshot.summary);
  if (route2Position && Number.parseInt(route2Position[1], 10) <= 20) context.forestNorthReached = true;
};

const enabledOptionMatching = (enabled, pattern) => enabled.find((option) =>
  pattern.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`)
);

const semanticOptionText = (option) =>
  `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;

const chooseActiveEliteFourTrainerAction = (snapshot) => {
  if (snapshot.mode === 'battle') return null;
  const currentMapId = mapIdFromSnapshot(snapshot);
  const flags = debugProgressionFlags(snapshot);
  const targets = [
    {
      mapId: 'MAP_POKEMON_LEAGUE_LORELEIS_ROOM',
      defeatedFlag: 'FLAG_DEFEATED_LORELEI',
      trainer: /lorelei/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_BRUNOS_ROOM',
      defeatedFlag: 'FLAG_DEFEATED_BRUNO',
      trainer: /bruno/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_AGATHAS_ROOM',
      defeatedFlag: 'FLAG_DEFEATED_AGATHA',
      trainer: /agatha/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_LANCES_ROOM',
      defeatedFlag: 'FLAG_DEFEATED_LANCE',
      trainer: /(?:localid[_\s-]*)?lance/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM',
      defeatedFlag: 'FLAG_DEFEATED_CHAMP',
      trainer: /LOCALID[_\s-]*CHAMPIONS[_\s-]*ROOM[_\s-]*RIVAL|champions-room-rival|\brival\b|\bchampion\b/iu
    }
  ];
  const target = targets.find((candidate) => candidate.mapId === currentMapId && !flags.has(candidate.defeatedFlag));
  if (!target) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (currentMapId === 'MAP_POKEMON_LEAGUE_LANCES_ROOM' && parsed.x === 6 && parsed.y !== null && parsed.y <= 12) {
    if (parsed.y > 5) return enabled.find((option) => option.label === 'Walk north') ?? null;
    return enabled.find((option) => option.label === 'Interact with what is ahead') ?? null;
  }
  return enabled.find((option) => {
    const text = semanticOptionText(option);
    return target.trainer.test(text)
      && !/navigate:warp|Exit to|postbattle|no reachable|cannot/iu.test(text);
  }) ?? null;
};

const CINNABAR_GYM_QUIZ_STEPS = [
  { flag: 'FLAG_CINNABAR_GYM_QUIZ_1', trigger: /CinnabarIsland[_\s-]*Gym[_\s-]*EventScript[_\s-]*Quz1(?:Left|Right)|quz1(?:left|right)/iu },
  { flag: 'FLAG_CINNABAR_GYM_QUIZ_2', trigger: /CinnabarIsland[_\s-]*Gym[_\s-]*EventScript[_\s-]*Quiz2(?:Left|Right)|quiz2(?:left|right)/iu },
  { flag: 'FLAG_CINNABAR_GYM_QUIZ_3', trigger: /CinnabarIsland[_\s-]*Gym[_\s-]*EventScript[_\s-]*Quiz3(?:Left|Right)|quiz3(?:left|right)/iu },
  { flag: 'FLAG_CINNABAR_GYM_QUIZ_4', trigger: /CinnabarIsland[_\s-]*Gym[_\s-]*EventScript[_\s-]*Quiz4(?:Left|Right)|quiz4(?:left|right)/iu },
  { flag: 'FLAG_CINNABAR_GYM_QUIZ_5', trigger: /CinnabarIsland[_\s-]*Gym[_\s-]*EventScript[_\s-]*Quiz5(?:Left|Right)|quiz5(?:left|right)/iu },
  { flag: 'FLAG_CINNABAR_GYM_QUIZ_6', trigger: /CinnabarIsland[_\s-]*Gym[_\s-]*EventScript[_\s-]*Quiz6(?:Left|Right)|quiz6(?:left|right)/iu }
];

const cinnabarGymQuizOption = (enabled, step) => enabled.find((option) => step.trigger.test(semanticOptionText(option))
  && !/Exit to Cinnabar Island|MAP_CINNABAR_ISLAND\b|no reachable|cannot/iu.test(semanticOptionText(option)));

const chooseCinnabarGymAction = (snapshot, context) => {
  if (snapshot.mode === 'battle'
    || !/MAP_CINNABAR_ISLAND_GYM\b/iu.test(mapIdFromSnapshot(snapshot))
    || snapshotHasBadge(snapshot, 7)) {
    return null;
  }
  const enabled = snapshot.options.filter((option) => option.enabled);
  const flags = debugProgressionFlags(snapshot);
  const searchText = snapshotSearchText(snapshot);
  const text = `${snapshot.summary}\n${snapshot.details ?? ''}`;
  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (/CATERPIE evolves into METAPOD|POK[eé]MON of the same kind and level/iu.test(text)) {
    return enabledOptionMatching(enabled, /\bYes\b/iu);
  }
  if (/nine certified POK[eé]MON LEAGUE BADGES|POLIWAG evolves three times|electric moves effective against GROUND|TM28 contains TOMBSTONY/iu.test(text)) {
    return enabledOptionMatching(enabled, /\bNo\b/iu);
  }
  const continueDialogue = enabledOptionMatching(enabled, /continue|next|ok/iu);
  if (continueDialogue) return continueDialogue;
  if (parsed.x !== null && parsed.y !== null && parsed.x <= 2 && parsed.y <= 12) {
    const blaine = enabled.find((option) => /CinnabarIsland[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Blaine|EventScript[_\s-]*Blaine|Blaine/iu.test(semanticOptionText(option))
      && !/FujiPhoto|photo|GymGuy|statue|Exit to Cinnabar Island|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (blaine) return blaine;
  }
  if (parsed.x === 5 && parsed.y === 5 && parsed.facing === 'up') {
    const interact = enabled.find((option) => option.action?.type === 'interact' || option.id.includes(':overworld:interact'));
    if (interact) return interact;
  }
  const nextQuiz = CINNABAR_GYM_QUIZ_STEPS.find((step) =>
    !flags.has(step.flag) && !searchText.includes(step.flag.toLowerCase())
  );
  if (nextQuiz) {
    const laterCompletedQuizIndex = CINNABAR_GYM_QUIZ_STEPS.findLastIndex((step) =>
      flags.has(step.flag) || searchText.includes(step.flag.toLowerCase())
    );
    const resumedStep = laterCompletedQuizIndex >= 0
      ? nextQuiz
      : [...CINNABAR_GYM_QUIZ_STEPS].reverse().find((step) => cinnabarGymQuizOption(enabled, step)) ?? nextQuiz;
    const quizTrigger = cinnabarGymQuizOption(enabled, resumedStep);
    if (quizTrigger) return quizTrigger;
  }
  const blaine = enabled.find((option) => /CinnabarIsland[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Blaine|EventScript[_\s-]*Blaine|Blaine/iu.test(semanticOptionText(option))
    && !/FujiPhoto|photo|GymGuy|statue|Exit to Cinnabar Island|no reachable|cannot/iu.test(semanticOptionText(option)));
  if (blaine) return blaine;
  return enabled.find((option) => !/Exit to Cinnabar Island|MAP_CINNABAR_ISLAND\b|GymGuy|statue|FujiPhoto|photo|no reachable|cannot/iu.test(semanticOptionText(option))) ?? null;
};

const chooseViridianGymAction = (snapshot) => {
  if (snapshot.mode === 'battle'
    || !/MAP_VIRIDIAN_CITY_GYM\b/iu.test(mapIdFromSnapshot(snapshot))
    || snapshotHasBadge(snapshot, 8)) {
    return null;
  }

  const enabled = snapshot.options.filter((option) => option.enabled);
  const giovanni = enabled.find((option) =>
    /LOCALID[_\s-]*VIRIDIAN[_\s-]*GIOVANNI|ViridianCity[_\s-]*Gym[_\s-]*EventScript[_\s-]*Giovanni|Giovanni/iu.test(semanticOptionText(option))
    && !/Exit to Viridian City|MAP_VIRIDIAN_CITY\b|GymGuy|statue|no reachable|cannot/iu.test(semanticOptionText(option))
  );
  if (giovanni) return giovanni;

  return enabled.find((option) =>
    !/Exit to Viridian City|MAP_VIRIDIAN_CITY\b|GymGuy|statue|no reachable|cannot/iu.test(semanticOptionText(option))
  ) ?? null;
};

const movementOptionToward = (enabled, parsed, waypoints) => {
  if (parsed.x === null || parsed.y === null) return null;
  const target = waypoints.find((waypoint) => parsed.x !== waypoint.x || parsed.y !== waypoint.y);
  if (!target) return null;
  const label = parsed.x < target.x
    ? 'Walk east'
    : parsed.x > target.x
      ? 'Walk west'
      : parsed.y < target.y
        ? 'Walk south'
        : 'Walk north';
  return enabled.find((option) => option.label === label) ?? null;
};

const movementOptionByLabel = (enabled, label) =>
  label ? enabled.find((option) => option.label === label) ?? null : null;

const choosePostEarthCeruleanAction = (snapshot, context = createActionSelectionContext()) => {
  const currentMapId = mapIdFromSnapshot(snapshot);
  const currentLocationText = `${currentMapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
  const hasEarthBadge = context.earthBadgeEarned
    || snapshotHasBadge(snapshot, 8)
    || /FLAG_BADGE08_GET/iu.test(snapshotSearchText(snapshot));
  if (!hasEarthBadge) return null;
  if (currentMapId && !/^MAP_CERULEAN_CITY$/iu.test(currentMapId)) return null;
  if (!currentMapId && /\bMAP_CERULEAN_CITY_/iu.test(currentLocationText)) return null;
  if (!/MAP_CERULEAN_CITY\b|CERULEAN CITY/iu.test(currentLocationText)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const route5 = enabled.find((option) => {
    const text = semanticOptionText(option);
    return /MAP_ROUTE5\b|route\s*5/iu.test(text)
      && !/route\s*24|MAP_ROUTE24|route\s*4|MAP_ROUTE4|route\s*9|MAP_ROUTE9|gym|bike shop|house|pokemon center|no reachable|cannot/iu.test(text);
  });
  if (route5) return route5;

  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (parsed.x !== null && parsed.y !== null && parsed.x >= 24 && parsed.x <= 28 && parsed.y >= 30) {
    const cut = enabled.find((option) => /use-cut|Use Cut|ITEM_HM01|MOVE_CUT/iu.test(semanticOptionText(option)));
    if (cut) return cut;
  }

  const route4 = enabled.find((option) => {
    const text = semanticOptionText(option);
    return /MAP_ROUTE4\b|route\s*4/iu.test(text)
      && !/route\s*24|MAP_ROUTE24|route\s*9|MAP_ROUTE9|gym|bike shop|house|pokemon center|no reachable|cannot/iu.test(text);
  });
  if (route4) return route4;

  return movementOptionByLabel(enabled, 'Walk south')
    ?? movementOptionByLabel(enabled, 'Walk west');
};

const choosePostEarthRoute4Action = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  const currentMapId = mapIdFromSnapshot(snapshot);
  const currentLocationText = `${currentMapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
  if (currentMapId && !/^MAP_ROUTE4$/iu.test(currentMapId)) return null;
  if (!/MAP_ROUTE4\b|ROUTE\s*4/iu.test(currentLocationText)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const route3 = enabled.find((option) => {
    const text = semanticOptionText(option);
    return /MAP_ROUTE3\b|route\s*3/iu.test(text)
      && !/MAP_CERULEAN_CITY|cerulean|MAP_MT_MOON|mt\.?\s*moon|pokemon center|no reachable|cannot/iu.test(text);
  });
  if (route3) return route3;

  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (parsed.x === 86 && parsed.y === 18) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (parsed.x === 75 && parsed.y >= 12 && parsed.y <= 17) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (parsed.x === 75 && parsed.y === 11) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (parsed.y === 11 && parsed.x !== null && parsed.x >= 76 && parsed.x < 85) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (parsed.x === 85 && parsed.y >= 11 && parsed.y < 15) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (parsed.y === 15 && parsed.x !== null && parsed.x > 78 && parsed.x <= 85) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (parsed.x === 81 && parsed.y >= 11 && parsed.y < 14) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (parsed.y === 14 && parsed.x !== null && parsed.x > 78 && parsed.x <= 81) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }

  return movementOptionByLabel(enabled, 'Walk west');
};

const choosePostEarthViridianAction = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  const currentMapId = mapIdFromSnapshot(snapshot);
  const currentLocationText = `${currentMapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
  if (currentMapId && !/^MAP_VIRIDIAN_CITY$/iu.test(currentMapId)) return null;
  if (!/MAP_VIRIDIAN_CITY\b|VIRIDIAN CITY/iu.test(currentLocationText)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const route22 = enabled.find((option) => {
    const text = semanticOptionText(option);
    return (/navigate:connection:west:map-route22/iu.test(option.id)
      || /^MAP_ROUTE22$/iu.test(`${option.action?.target ?? ''}`)
      || /\bMAP_ROUTE22\b/iu.test(text))
      && !/LOCALID|ObjectEvent|cut|tree|talk|route\s*1\b|MAP_ROUTE1\b|route\s*2\b|MAP_ROUTE2\b|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
  });
  if (route22) return route22;

  return movementOptionByLabel(enabled, 'Walk west');
};

const choosePostEarthRoute22Action = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  const currentMapId = mapIdFromSnapshot(snapshot);
  const currentLocationText = `${currentMapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
  if (currentMapId && !/^MAP_ROUTE22$/iu.test(currentMapId)) return null;
  if (!/MAP_ROUTE22\b|ROUTE\s*22/iu.test(currentLocationText)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const northEntrance = enabled.find((option) => {
    const text = semanticOptionText(option);
    return (/navigate:door:map-route22-north-entrance/iu.test(option.id)
      || /^MAP_ROUTE22_NORTH_ENTRANCE$/iu.test(`${option.action?.target ?? ''}`)
      || /\bMAP_ROUTE22_NORTH_ENTRANCE\b|Route22[_\s-]*NorthEntrance|north entrance/iu.test(text))
      && !/viridian|MAP_VIRIDIAN_CITY|rival|sign|league gate sign|no reachable|cannot/iu.test(text);
  });
  if (northEntrance) return northEntrance;

  return movementOptionByLabel(enabled, 'Walk west')
    ?? movementOptionByLabel(enabled, 'Walk north');
};

const choosePostEarthRoute22NorthEntranceAction = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  const currentMapId = mapIdFromSnapshot(snapshot);
  if (!/^MAP_ROUTE22_NORTH_ENTRANCE$/iu.test(currentMapId)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const route23 = enabled.find((option) => {
    const text = semanticOptionText(option);
    return (/^MAP_ROUTE23$/iu.test(`${option.action?.target ?? ''}`)
      || /\bMAP_ROUTE23\b|route\s*23/iu.test(text))
      && !/MAP_ROUTE22\b|route\s*22\b|no reachable|cannot/iu.test(text);
  });
  if (route23) return route23;

  return movementOptionByLabel(enabled, 'Walk north');
};

const choosePostEarthRoute23Action = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  const currentMapId = mapIdFromSnapshot(snapshot);
  const currentLocationText = `${currentMapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
  if (currentMapId && !/^MAP_ROUTE23$/iu.test(currentMapId)) return null;
  if (!/MAP_ROUTE23\b|ROUTE\s*23/iu.test(currentLocationText)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const progressionVars = snapshot.debug?.progression?.vars ?? snapshot.debug?.vars ?? {};
  const route23Scene = Math.max(
    Number.isFinite(Number(context.route23Scene)) ? Number(context.route23Scene) : 1,
    Number.isFinite(Number(progressionVars.VAR_MAP_SCENE_ROUTE23)) ? Number(progressionVars.VAR_MAP_SCENE_ROUTE23) : 1
  );
  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (parsed.x === 16 && parsed.y === 113) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (parsed.x === 15 && parsed.y === 113) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 112 && parsed.x !== null && parsed.x > 12) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (route23Scene >= 8 && parsed.y !== null && parsed.y >= 80 && parsed.y <= 100) {
    if (parsed.y >= 96 && parsed.x !== null && parsed.x > 9) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (parsed.y === 95 && parsed.x !== null && parsed.x < 9) {
      const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
      if (surf) return surf;
      const east = movementOptionByLabel(enabled, 'Walk east');
      if (east) return east;
    }
    const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
    if (surf) return surf;
    if (parsed.x === 11 && parsed.y === 94) {
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (parsed.y === 95 && parsed.x !== null && parsed.x > 9) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (parsed.x === 9 && parsed.y !== null && parsed.y >= 80 && parsed.y <= 100) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    const marshTalk = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /talk-to:localid-marsh-badge-guard|Talk to LOCALID MARSH BADGE GUARD|LOCALID[_\s-]*MARSH[_\s-]*BADGE[_\s-]*GUARD/iu.test(text)
        && /talk-to|Talk to|interact/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (marshTalk) return marshTalk;
  }
  const reachableBadgeGuard = enabled.find((option) => {
    const text = semanticOptionText(option);
    return /badge[_\s-]*guard|LOCALID[_\s-]*(?:BOULDER|CASCADE|THUNDER|RAINBOW|SOUL|MARSH|VOLCANO|EARTH)[_\s-]*BADGE[_\s-]*GUARD|Route23[_\s-]*EventScript[_\s-]*(?:Boulder|Cascade|Thunder|Rainbow|Soul|Marsh|Volcano|Earth)BadgeGuard/iu.test(text)
      && !/already at|talk-to|interact|no reachable|cannot/iu.test(text);
  });
  if (reachableBadgeGuard
    && parsed.y !== null
    && parsed.y > 28
    && (route23Scene < 8 || parsed.y >= 80 && parsed.y <= 100)) {
    return reachableBadgeGuard;
  }
  if (context.lateGameGrinding && context.lateGameGrindHealNeeded && route23Scene >= 8 && parsed.y !== null) {
    if (parsed.y <= 0) {
      const indigoPlateau = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_INDIGO_PLATEAU_EXTERIOR|indigo plateau/iu.test(text)
          && !/MAP_VICTORY_ROAD|victory road|no reachable|cannot/iu.test(text);
      });
      if (indigoPlateau) return indigoPlateau;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (parsed.y <= 28) {
      const indigoPlateau = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_INDIGO_PLATEAU_EXTERIOR|indigo plateau/iu.test(text)
          && !/MAP_VICTORY_ROAD|victory road|no reachable|cannot/iu.test(text);
      });
      if (indigoPlateau) return indigoPlateau;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
  }
  if (context.lateGameGrinding && route23Scene >= 8 && parsed.y !== null && parsed.y < 28) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (context.lateGameGrinding && route23Scene >= 8 && parsed.y === 28 && parsed.x !== null && parsed.x < 17) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && context.victoryRoadEntered && !context.lateGameGrinding && parsed.y !== null && parsed.y <= 0) {
    const indigoPlateau = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_INDIGO_PLATEAU_EXTERIOR|indigo plateau/iu.test(text)
        && !/MAP_VICTORY_ROAD|victory road|no reachable|cannot/iu.test(text);
    });
    if (indigoPlateau) return indigoPlateau;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if ((route23Scene < 8 && parsed.y !== null && parsed.y > 100 && parsed.y <= 113)
    || (route23Scene >= 8 && parsed.x === 5 && parsed.y === 113)) {
    const marshGuard = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /navigate:npc:localid-marsh-badge-guard|LOCALID[_\s-]*MARSH[_\s-]*BADGE[_\s-]*GUARD|Route23[_\s-]*EventScript[_\s-]*MarshBadgeGuard/iu.test(text)
        && !/talk-to|interact|no reachable|cannot/iu.test(text);
    });
    if (marshGuard) return marshGuard;
  }
  if (route23Scene === 4) {
    if (parsed.x === 16 && parsed.y === 113) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (parsed.x === 15 && parsed.y === 113) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
  }
  if (route23Scene === 5) {
    if (parsed.x === 10 && parsed.y === 95) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (parsed.x === 9 && parsed.y === 95) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
  }
  if (route23Scene >= 8 && parsed.y === 149 && parsed.x !== null && parsed.x >= 7 && parsed.x <= 8) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && parsed.y === 150 && parsed.x !== null && parsed.x < 13) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.y === 150 && parsed.x !== null && parsed.x > 13) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (route23Scene >= 8 && parsed.x === 13 && parsed.y === 150) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.x === 10 && parsed.y === 150) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 149 && parsed.x !== null && parsed.x >= 10 && parsed.x < 13) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && parsed.y === 149 && parsed.x === 13) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 141 && parsed.x !== null && parsed.x >= 5 && parsed.x <= 6) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && parsed.y === 131 && parsed.x !== null && parsed.x >= 5 && parsed.x <= 6) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.y === 132 && parsed.x !== null && parsed.x < 8) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.y === 132 && parsed.x === 8) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && parsed.y === 133 && parsed.x !== null && parsed.x < 10) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.y === 133 && parsed.x === 10) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 133 && parsed.x === 11) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 134 && parsed.x !== null && parsed.x < 13) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.y === 134 && parsed.x === 13) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 134 && parsed.x === 14) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 135 && parsed.x !== null && parsed.x < 16) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.y === 135 && parsed.x === 16) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.x === 11 && parsed.y !== null && parsed.y > 128 && parsed.y <= 132) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 123 && parsed.x !== null && parsed.x >= 5 && parsed.x <= 8) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && parsed.y === 124 && parsed.x !== null && parsed.x >= 5 && parsed.x < 12) {
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
  }
  if (route23Scene >= 8 && parsed.x === 12 && parsed.y !== null && parsed.y >= 120 && parsed.y <= 124) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y !== null && parsed.y > 112 && parsed.y <= 120 && parsed.x !== null && parsed.x >= 12 && parsed.x <= 13) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
    const surf = enabled.find((option) => /use-surf|Use Surf/iu.test(semanticOptionText(option)));
    if (surf) return surf;
  }
  if (route23Scene >= 8 && parsed.y === 113 && parsed.x !== null && parsed.x > 2 && parsed.x < 12) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (route23Scene >= 8 && parsed.x === 2 && parsed.y !== null && parsed.y >= 104 && parsed.y <= 113) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 112 && parsed.x !== null && parsed.x >= 5 && parsed.x < 13) {
    const surf = enabled.find((option) => /use-surf|Use Surf/iu.test(semanticOptionText(option)));
    if (surf) return surf;
    const east = movementOptionByLabel(enabled, 'Walk east');
    if (east) return east;
    if (parsed.x === 11) {
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
  }
  if (route23Scene >= 8 && parsed.x === 13 && parsed.y !== null && parsed.y > 94 && parsed.y <= 112) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.x === 8 && parsed.y !== null && parsed.y > 94 && parsed.y <= 101) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
    const surf = enabled.find((option) => /use-surf|Use Surf/iu.test(semanticOptionText(option)));
    if (surf) return surf;
  }
  if (route23Scene >= 8 && parsed.y !== null && parsed.y >= 94 && parsed.y <= 95 && parsed.x !== null && parsed.x > 9) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (route23Scene >= 8 && parsed.y === 131 && parsed.x !== null && parsed.x > 11 && parsed.x <= 18) {
    const south = movementOptionByLabel(enabled, 'Walk south');
    if (south) return south;
  }
  if (route23Scene >= 8 && parsed.y === 132 && parsed.x !== null && parsed.x > 11) {
    const west = movementOptionByLabel(enabled, 'Walk west');
    if (west) return west;
  }
  if (route23Scene >= 8 && parsed.x !== null && parsed.x >= 17 && parsed.y !== null && parsed.y > 28) {
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (route23Scene >= 8 && parsed.y === 28 && parsed.x !== null && parsed.x >= 17) {
    if (context.victoryRoadEntered) {
      const indigoPlateau = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_INDIGO_PLATEAU_EXTERIOR|indigo plateau/iu.test(text)
          && !/MAP_VICTORY_ROAD|victory road|no reachable|cannot/iu.test(text);
      });
      if (indigoPlateau) return indigoPlateau;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    const victoryRoadWarp = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_VICTORY_ROAD_2F|map-victory-road-2f:18:28|victory road 2f/iu.test(text)
        && !/indigo plateau|MAP_INDIGO_PLATEAU|no reachable|cannot/iu.test(text);
    });
    if (victoryRoadWarp) return victoryRoadWarp;
  }
  const guardNamesByScene = [
    null,
    'cascade',
    'thunder',
    'rainbow',
    'soul',
    'marsh',
    'volcano',
    'earth'
  ];
  const nextGuardName = route23Scene >= 1 && route23Scene <= 7 ? guardNamesByScene[route23Scene] : null;
  if (nextGuardName) {
    const badgeGuard = enabled.find((option) => {
      const text = semanticOptionText(option);
      return new RegExp(`LOCALID[_\\s-]*${nextGuardName}[_\\s-]*BADGE[_\\s-]*GUARD|${nextGuardName}[_\\s-]*badge[_\\s-]*guard|Route23[_\\s-]*EventScript[_\\s-]*${nextGuardName}BadgeGuard`, 'iu').test(text)
        && !/hidden item|berry|sign|MAP_ROUTE22_NORTH_ENTRANCE|map-route22-north-entrance|MAP_ROUTE22\b|route\s*22\b|no reachable|cannot/iu.test(text);
    });
    if (badgeGuard) return badgeGuard;
  }
  if (route23Scene === 4) {
    if (parsed.y === 123 && parsed.x !== null && parsed.x >= 15 && parsed.x <= 17) {
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (parsed.y === 124 && parsed.x !== null && parsed.x > 13) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (parsed.x === 13 && parsed.y !== null && parsed.y > 112) {
      if (parsed.y === 118) {
        const east = movementOptionByLabel(enabled, 'Walk east');
        if (east) return east;
      }
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (parsed.y === 118 && parsed.x === 14) {
      const surf = enabled.find((option) => /use-surf|Use Surf/iu.test(semanticOptionText(option)));
      if (surf) return surf;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (parsed.x === 15 && parsed.y !== null && parsed.y > 112) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
  }
  const triggerWaypointsByScene = {
    3: [{ x: 13, y: 123 }, { x: 11, y: 122 }],
    4: [{ x: 16, y: 124 }, { x: 13, y: 124 }, { x: 13, y: 112 }, { x: 12, y: 111 }, { x: 12, y: 109 }],
    5: [{ x: 8, y: 94 }, { x: 5, y: 92 }],
    6: [{ x: 13, y: 61 }, { x: 11, y: 60 }],
    7: [{ x: 5, y: 35 }, { x: 1, y: 35 }],
    8: [{ x: 5, y: 28 }]
  };
  const triggerMovement = movementOptionToward(enabled, parsed, triggerWaypointsByScene[route23Scene] ?? []);
  if (triggerMovement) return triggerMovement;
  const victory = enabled.find((option) => {
    const text = semanticOptionText(option);
    return (/^MAP_VICTORY_ROAD_/iu.test(`${option.action?.target ?? ''}`)
      || /\bMAP_VICTORY_ROAD|victory road/iu.test(text))
      && !/MAP_ROUTE22_NORTH_ENTRANCE|map-route22-north-entrance|MAP_ROUTE22\b|route\s*22\b|no reachable|cannot/iu.test(text);
  });
  if (victory) return victory;

  return movementOptionByLabel(enabled, 'Walk north')
    ?? movementOptionByLabel(enabled, 'Walk east')
    ?? movementOptionByLabel(enabled, 'Walk west');
};

const chooseIndigoPlateauExteriorAction = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  if (!/^MAP_INDIGO_PLATEAU_EXTERIOR$/iu.test(mapIdFromSnapshot(snapshot))) return null;
  const enabled = snapshot.options.filter((option) => option.enabled);
  const pokemonCenter = enabled.find((option) => {
    const text = semanticOptionText(option);
    return /MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F|map-indigo-plateau-pokemon-center-1f:11:6|pokemon center/iu.test(text)
      && !/MAP_ROUTE23|route\s*23|no reachable|cannot/iu.test(text);
  });
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  const charizardCanBattle = charizard && Number(charizard.hp ?? 0) > 0;
  const hpMedicine = itemQuantity(snapshot, 'ITEM_FULL_RESTORE') + itemQuantity(snapshot, 'ITEM_MAX_POTION');
  const revives = itemQuantity(snapshot, 'ITEM_REVIVE');
  const hasLeagueSupplies = hpMedicine >= INDIGO_PLATEAU_TARGET_HP_MEDICINE
    && revives >= INDIGO_PLATEAU_TARGET_REVIVES;
  if (context.lateGameGrinding && context.lateGameGrindHealNeeded && !charizardCanBattle) {
    return pokemonCenter ?? null;
  }
  if (context.lateGameGrinding && !hasLeagueSupplies) {
    return pokemonCenter ?? null;
  }
  if (context.lateGameGrinding) {
    return enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE23|route\s*23/iu.test(text)
        && !/MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F|pokemon center|no reachable|cannot/iu.test(text);
    }) ?? movementOptionByLabel(enabled, 'Walk south') ?? null;
  }
  return pokemonCenter ?? null;
};

const itemQuantityInValue = (value, itemId) => {
  if (Array.isArray(value)) return value.reduce((total, entry) => total + itemQuantityInValue(entry, itemId), 0);
  if (typeof value === 'string') return value === itemId ? 1 : 0;
  if (value && typeof value === 'object') {
    const ownQuantity = value.itemId === itemId ? Number(value.quantity ?? 1) : 0;
    return ownQuantity + Object.values(value).reduce((total, entry) => total + itemQuantityInValue(entry, itemId), 0);
  }
  return 0;
};

const itemQuantity = (snapshot, itemId) =>
  itemQuantityInValue(snapshot.debug?.inventory, itemId)
  + itemQuantityInValue(snapshot.debug?.bag, itemId)
  + itemQuantityInValue(snapshot.bag, itemId);

const INDIGO_PLATEAU_TARGET_REVIVES = 8;
const INDIGO_PLATEAU_TARGET_HP_MEDICINE = 12;

const chooseIndigoPlateauPokemonCenterAction = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  if (!/^MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F$/iu.test(mapIdFromSnapshot(snapshot))) return null;
  const enabled = snapshot.options.filter((option) => option.enabled);
  const fullRestores = itemQuantity(snapshot, 'ITEM_FULL_RESTORE');
  const maxPotions = itemQuantity(snapshot, 'ITEM_MAX_POTION');
  const revives = itemQuantity(snapshot, 'ITEM_REVIVE');
  const hpMedicine = fullRestores + maxPotions;
  const sellableValuables = itemQuantity(snapshot, 'ITEM_NUGGET')
    + itemQuantity(snapshot, 'ITEM_ESCAPE_ROPE')
    + itemQuantity(snapshot, 'ITEM_LEFTOVERS');
  const effectiveHpMedicine = Math.max(hpMedicine, context.indigoPlateauHpMedicineBought);
  const effectiveRevives = Math.max(revives, context.indigoPlateauRevivesBought);
  const hasLeagueSupplies = hpMedicine >= INDIGO_PLATEAU_TARGET_HP_MEDICINE
    && revives >= INDIGO_PLATEAU_TARGET_REVIVES;
  if (context.lateGameGrinding && context.lateGameGrindHealNeeded) {
    const nurse = enabled.find((option) => /LOCALID[_\s-]*LEAGUE[_\s-]*NURSE|nurse|heal|restore/iu.test(semanticOptionText(option)));
    if (nurse) return nurse;
  }
  if (!context.indigoPlateauHealed) {
    const nurse = enabled.find((option) => /LOCALID[_\s-]*LEAGUE[_\s-]*NURSE|nurse|heal|restore/iu.test(semanticOptionText(option)));
    if (nurse) return nurse;
  }
  if (!hasLeagueSupplies) {
    const sellValuable = enabled.find((option) => /Sell NUGGET\b|ITEM_NUGGET/iu.test(semanticOptionText(option)))
      ?? enabled.find((option) => /Sell (?:ESCAPE ROPE|LEFTOVERS)\b|ITEM_(?:ESCAPE_ROPE|LEFTOVERS)/iu.test(semanticOptionText(option)));
    if (sellValuable) return sellValuable;
    if (enabled.some((option) => /^sell\s+\d+\s+/iu.test(option.label))) {
      const confirmSellQuantity = enabled.find((option) => /^sell\s+\d+\s+/iu.test(option.label));
      if (confirmSellQuantity) return confirmSellQuantity;
    }
    if (enabled.some((option) => /confirm transaction/iu.test(option.label))) {
      const confirmSell = enabled.find((option) => /^Yes, confirm transaction/iu.test(semanticOptionText(option)));
      if (confirmSell) return confirmSell;
    }
    const sell = enabled.find((option) => /^SELL items|sell items/iu.test(semanticOptionText(option)));
    if (sell && sellableValuables > 0 && (hpMedicine < INDIGO_PLATEAU_TARGET_HP_MEDICINE || revives < INDIGO_PLATEAU_TARGET_REVIVES)) return sell;
    const buy = enabled.find((option) => /^BUY items|buy items/iu.test(semanticOptionText(option)));
    if (buy) return buy;
    if (effectiveRevives < INDIGO_PLATEAU_TARGET_REVIVES) {
      const revive = enabled.find((option) => /Buy REVIVE|ITEM_REVIVE|\brevive\b/iu.test(semanticOptionText(option)));
      if (revive) {
        context.indigoPlateauRevivesBought += 1;
        return revive;
      }
    }
    if (effectiveHpMedicine < INDIGO_PLATEAU_TARGET_HP_MEDICINE) {
      const fullRestore = enabled.find((option) => /Buy FULL RESTORE|ITEM_FULL_RESTORE|full restore/iu.test(semanticOptionText(option)));
      if (fullRestore) {
        context.indigoPlateauHpMedicineBought += 1;
        return fullRestore;
      }
      const maxPotion = enabled.find((option) => /Buy MAX POTION|ITEM_MAX_POTION|max potion/iu.test(semanticOptionText(option)));
      if (maxPotion) {
        context.indigoPlateauHpMedicineBought += 1;
        return maxPotion;
      }
    }
    if (effectiveHpMedicine < INDIGO_PLATEAU_TARGET_HP_MEDICINE) {
      const fullRestore = enabled.find((option) => /Buy FULL RESTORE|ITEM_FULL_RESTORE|full restore/iu.test(semanticOptionText(option)));
      if (fullRestore) {
        context.indigoPlateauHpMedicineBought += 1;
        return fullRestore;
      }
      const maxPotion = enabled.find((option) => /Buy MAX POTION|ITEM_MAX_POTION|max potion/iu.test(semanticOptionText(option)));
      if (maxPotion) {
        context.indigoPlateauHpMedicineBought += 1;
        return maxPotion;
      }
    }
    const stopBuying = enabled.find((option) => /Stop buying|shop:buy:cancel/iu.test(semanticOptionText(option)));
    if (stopBuying) {
      context.indigoPlateauSuppliesBought = true;
      return stopBuying;
    }
    const confirmBuy = enabled.find((option) => /^Buy \d+ (?:FULL RESTORE|MAX POTION|REVIVE)\b|Yes, confirm transaction/iu.test(semanticOptionText(option)));
    if (confirmBuy) return confirmBuy;
    const continueShop = enabled.find((option) => /Continue shop message|thank you|here you are/iu.test(semanticOptionText(option)));
    if (continueShop) return continueShop;
    const clerk = enabled.find((option) => /clerk|IndigoPlateau[_\s-]*PokemonCenter[_\s-]*1F[_\s-]*EventScript[_\s-]*Clerk/iu.test(semanticOptionText(option))
      && !/MAP_POKEMON_LEAGUE_LORELEIS_ROOM|Exit to Pokemon League|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (clerk) return clerk;
  }
  if (!context.indigoPlateauSuppliesBought && hasLeagueSupplies) {
    context.indigoPlateauSuppliesBought = true;
  }
  const leaveShop = enabled.find((option) => /Leave shop|Stop buying/iu.test(semanticOptionText(option)));
  if (leaveShop) return leaveShop;
  if (context.lateGameGrinding) {
    return enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_INDIGO_PLATEAU_EXTERIOR|indigo plateau exterior/iu.test(text)
        && !/MAP_POKEMON_LEAGUE_LORELEIS_ROOM|pokemon league|no reachable|cannot/iu.test(text);
    }) ?? null;
  }
  return enabled.find((option) => {
    const text = semanticOptionText(option);
    return /MAP_POKEMON_LEAGUE_LORELEIS_ROOM|pokemon league lorelei|map-pokemon-league-loreleis-room/iu.test(text)
      && !/MAP_INDIGO_PLATEAU_EXTERIOR|no reachable|cannot/iu.test(text);
  }) ?? null;
};

const chooseDefeatedEliteFourRoomExitAction = (snapshot) => {
  const currentMapId = mapIdFromSnapshot(snapshot);
  const flags = debugProgressionFlags(snapshot);
  const exits = [
    {
      mapId: 'MAP_POKEMON_LEAGUE_LORELEIS_ROOM',
      flag: 'FLAG_DEFEATED_LORELEI',
      destination: /MAP_POKEMON_LEAGUE_BRUNOS_ROOM|bruno|north|map-pokemon-league-brunos-room/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_BRUNOS_ROOM',
      flag: 'FLAG_DEFEATED_BRUNO',
      destination: /MAP_POKEMON_LEAGUE_AGATHAS_ROOM|agatha|north|map-pokemon-league-agathas-room/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_AGATHAS_ROOM',
      flag: 'FLAG_DEFEATED_AGATHA',
      destination: /MAP_POKEMON_LEAGUE_LANCES_ROOM|lance|north|map-pokemon-league-lances-room/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_LANCES_ROOM',
      flag: 'FLAG_DEFEATED_LANCE',
      destination: /MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM|champion|north|map-pokemon-league-champions-room/iu
    },
    {
      mapId: 'MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM',
      flag: 'FLAG_DEFEATED_CHAMP',
      destination: /MAP_POKEMON_LEAGUE_HALL_OF_FAME|hall of fame|map-pokemon-league-hall-of-fame/iu
    }
  ];
  const exit = exits.find((candidate) => candidate.mapId === currentMapId && flags.has(candidate.flag));
  if (!exit) return null;
  const enabled = snapshot.options.filter((option) => option.enabled);
  return enabled.find((option) => {
    const text = semanticOptionText(option);
    return exit.destination.test(text)
      && !/talk-to|objectevent|postbattle|no reachable|cannot/iu.test(text);
  }) ?? enabled.find((option) => {
    const text = semanticOptionText(option);
    return /walk north|go north|navigate:warp|exit/iu.test(text)
      && !/talk-to|objectevent|postbattle|no reachable|cannot/iu.test(text);
  }) ?? null;
};

const chooseVictoryRoadAction = (snapshot, context = createActionSelectionContext()) => {
  if (!context.earthBadgeEarned && !snapshotHasBadge(snapshot, 8)) return null;
  const mapId = mapIdFromSnapshot(snapshot);
  if (!/^MAP_VICTORY_ROAD_(?:1F|2F|3F)$/iu.test(mapId)) return null;

  const enabled = snapshot.options.filter((option) => option.enabled);
  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (context.lateGameGrinding && context.lateGameGrindHealNeeded) {
    const route23Exit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE23|route\s*23|map-route23:(?:48:12|47:13|49:13)/iu.test(text)
        && !/MAP_VICTORY_ROAD_1F|victory road 1f|no reachable|cannot/iu.test(text);
    });
    if (route23Exit) return route23Exit;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (/^MAP_VICTORY_ROAD_1F$/iu.test(mapId)) {
    const secondFloor = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_VICTORY_ROAD_2F|victory road 2f|map-victory-road-2f:3:2/iu.test(text)
        && !/MAP_ROUTE23|route\s*23|no reachable|cannot/iu.test(text);
    });
    if (secondFloor) return secondFloor;
  }

  if (/^MAP_VICTORY_ROAD_2F$/iu.test(mapId)) {
    const route23Exit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE23|route\s*23|map-route23:(?:48:12|47:13|49:13)/iu.test(text)
        && !/MAP_VICTORY_ROAD_1F|victory road 1f|no reachable|cannot/iu.test(text);
    });
    const isCurrentTileRoute23Exit = route23Exit && parsed.x !== null && parsed.y !== null
      && new RegExp(`map-route23:${parsed.x}:${parsed.y}`, 'iu').test(semanticOptionText(route23Exit));
    if (route23Exit && !isCurrentTileRoute23Exit) return route23Exit;

    const thirdFloorProgressWarpIds = ['36:17', '38:9', '34:9', '34:19'];
    for (const warpId of thirdFloorProgressWarpIds) {
      const [warpX, warpY] = warpId.split(':').map((value) => Number.parseInt(value, 10));
      if (parsed.x === warpX && parsed.y === warpY) continue;
      const thirdFloorProgress = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VICTORY_ROAD_3F|victory road 3f/iu.test(text)
          && new RegExp(`map-victory-road-3f:${warpId.replace(':', ':')}`, 'iu').test(text)
          && !/MAP_VICTORY_ROAD_1F|victory road 1f|no reachable|cannot/iu.test(text);
      });
      if (thirdFloorProgress) return thirdFloorProgress;
    }

    const thirdFloor = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_VICTORY_ROAD_3F|victory road 3f/iu.test(text)
        && !/MAP_VICTORY_ROAD_1F|victory road 1f|no reachable|cannot/iu.test(text);
    });
    if (thirdFloor) return thirdFloor;
  }

  if (/^MAP_VICTORY_ROAD_3F$/iu.test(mapId)) {
    const secondFloorProgressWarpIds = ['34:18', '39:17', '37:10'];
    for (const warpId of secondFloorProgressWarpIds) {
      const [warpX, warpY] = warpId.split(':').map((value) => Number.parseInt(value, 10));
      if (parsed.x === warpX && parsed.y === warpY) continue;
      const secondFloorProgress = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VICTORY_ROAD_2F|victory road 2f/iu.test(text)
          && new RegExp(`map-victory-road-2f:${warpId.replace(':', ':')}`, 'iu').test(text)
          && !/map-victory-road-2f:5:2|no reachable|cannot/iu.test(text);
      });
      if (secondFloorProgress) return secondFloorProgress;
    }
  }

  return null;
};

const ROUTE20_EAST_SEAFOAM_PATH = [
  [119, 17], [118, 17], [118, 16], [117, 16], [116, 16], [115, 16], [114, 16], [113, 16],
  [113, 15], [113, 14], [112, 14], [111, 14], [110, 14], [109, 14], [108, 14], [107, 14],
  [106, 14], [105, 14], [104, 14], [103, 14], [102, 14], [101, 14], [100, 14], [99, 14],
  [98, 14], [97, 14], [96, 14], [95, 14], [94, 14], [93, 14], [92, 14], [91, 14],
  [90, 14], [89, 14], [88, 14], [88, 13], [88, 12], [88, 11], [87, 11], [86, 11],
  [85, 11], [84, 11], [84, 10], [83, 10], [82, 10], [81, 10], [80, 10], [80, 9],
  [79, 9], [78, 9], [78, 8], [77, 8], [77, 7], [76, 7], [76, 6], [75, 6],
  [75, 5], [74, 5], [73, 5], [72, 5], [71, 5], [70, 5], [69, 5], [68, 5],
  [67, 5], [66, 5], [66, 6], [66, 7], [65, 7], [65, 8], [65, 9], [64, 9],
  [63, 9], [62, 9], [61, 9], [60, 9], [60, 8]
].map(([x, y]) => ({ x, y }));

const route20EastSeafoamAction = (enabled, parsed) => {
  if (parsed.x === null || parsed.y === null) return null;
  if (parsed.y === 14 && parsed.x >= 86 && parsed.x < 88) return movementOptionByLabel(enabled, 'Walk east');
  const currentIndex = ROUTE20_EAST_SEAFOAM_PATH.findIndex((waypoint) => waypoint.x === parsed.x && waypoint.y === parsed.y);
  if (currentIndex < 0 || currentIndex >= ROUTE20_EAST_SEAFOAM_PATH.length - 1) return null;
  const next = ROUTE20_EAST_SEAFOAM_PATH[currentIndex + 1];
  const label = parsed.x < next.x
    ? 'Walk east'
    : parsed.x > next.x
      ? 'Walk west'
      : parsed.y < next.y
        ? 'Walk south'
        : 'Walk north';
  return movementOptionByLabel(enabled, label);
};

const ROUTE20_EAST_ROUTE19_PATH = [...ROUTE20_EAST_SEAFOAM_PATH].reverse();

const route20EastRoute19Action = (enabled, parsed) => {
  if (parsed.x === null || parsed.y === null) return null;
  const currentIndex = ROUTE20_EAST_ROUTE19_PATH.findIndex((waypoint) => waypoint.x === parsed.x && waypoint.y === parsed.y);
  if (currentIndex < 0 || currentIndex >= ROUTE20_EAST_ROUTE19_PATH.length - 1) return null;
  const next = ROUTE20_EAST_ROUTE19_PATH[currentIndex + 1];
  const label = parsed.x < next.x
    ? 'Walk east'
    : parsed.x > next.x
      ? 'Walk west'
      : parsed.y < next.y
        ? 'Walk south'
        : 'Walk north';
  return movementOptionByLabel(enabled, label)
    ?? enabled.find((option) => option.action?.type === 'use-surf') ?? null;
};

const ROUTE20_WEST_CINNABAR_PATH = [
  [72, 14], [72, 15], [71, 15], [70, 15], [69, 15], [68, 15], [67, 15], [66, 15],
  [65, 15], [64, 15], [63, 15], [63, 16], [62, 16], [61, 16], [60, 16], [59, 16],
  [58, 16], [57, 16], [56, 16], [55, 16], [54, 16], [53, 16], [52, 16], [51, 16],
  [50, 16], [49, 16], [48, 16], [48, 15], [48, 14], [47, 14], [46, 14], [45, 14],
  [44, 14], [43, 14], [42, 14], [41, 14], [40, 14], [39, 14], [38, 14], [37, 14],
  [36, 14], [35, 14], [34, 14], [33, 14], [32, 14], [31, 14], [30, 14], [29, 14],
  [28, 14], [27, 14], [26, 14], [25, 14], [24, 14], [23, 14], [22, 14], [21, 14],
  [20, 14], [19, 14], [18, 14], [17, 14], [16, 14], [15, 14], [14, 14], [14, 13],
  [13, 13], [12, 13], [11, 13], [10, 13], [9, 13], [8, 13], [7, 13], [6, 13],
  [5, 13], [4, 13], [3, 13], [2, 13], [1, 13], [0, 13]
].map(([x, y]) => ({ x, y }));

const route20WestCinnabarAction = (enabled, parsed) => {
  if (parsed.x === null || parsed.y === null) return null;
  const currentIndex = ROUTE20_WEST_CINNABAR_PATH.findIndex((waypoint) => waypoint.x === parsed.x && waypoint.y === parsed.y);
  if (currentIndex < 0 || currentIndex >= ROUTE20_WEST_CINNABAR_PATH.length - 1) return null;
  const next = ROUTE20_WEST_CINNABAR_PATH[currentIndex + 1];
  const label = parsed.x < next.x
    ? 'Walk east'
    : parsed.x > next.x
      ? 'Walk west'
      : parsed.y < next.y
        ? 'Walk south'
        : 'Walk north';
  return movementOptionByLabel(enabled, label);
};

const safariWaypointAction = (snapshot) => {
  if (snapshotHasSurfHm(snapshot)) return null;
  const enabled = snapshot.options.filter((option) => option.enabled);
  const detailsMapId = /\bmap\s+(MAP_[A-Z0-9_]+)/u.exec(snapshot.details ?? '')?.[1] ?? '';
  const currentMapId = snapshot.debug?.mapId ?? detailsMapId ?? mapIdFromSnapshot(snapshot);
  const parsed = parsedPositionFromSummary(snapshot.summary);

  if (/MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE\b/iu.test(currentMapId)) {
    const center = enabled.find((option) => /MAP_SAFARI_ZONE_CENTER|safari zone center/iu.test(semanticOptionText(option))
      && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (center) return center;
    if (parsed.y !== null && parsed.y > 3) return enabled.find((option) => option.label === 'Walk north') ?? null;
  }

  if (/MAP_SAFARI_ZONE_CENTER\b/iu.test(currentMapId)) {
    const northWarp = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (northWarp && parsed.y !== null && parsed.y <= 5) return northWarp;
    const eastWarp = enabled.find((option) => /MAP_SAFARI_ZONE_EAST\b|safari zone east/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (eastWarp) return eastWarp;
    if (parsed.y === 30 && parsed.x !== null && parsed.x < 27) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 27 && parsed.y !== null && parsed.y > 22) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 22 && parsed.x !== null && parsed.x < 32) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 32 && parsed.y !== null && parsed.y > 18) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 18 && parsed.x !== null && parsed.x > 26) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 26 && parsed.y !== null && parsed.y > 5) return movementOptionByLabel(enabled, 'Walk north');
    return null;
  }

  if (/MAP_SAFARI_ZONE_EAST\b/iu.test(currentMapId)) {
    if (parsed.x === 41 && parsed.y === 19) {
      const northExit = enabled.find((option) => option.label === 'Exit to Safari Zone North');
      if (northExit) return northExit;
    }
    const northWarp = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (northWarp) return northWarp;
    if (parsed.y === 18 && parsed.x !== null && parsed.x > 35) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 35 && parsed.y !== null && parsed.y > 16 && parsed.y < 26) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 16 && parsed.x !== null && parsed.x > 24) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.y === 26 && parsed.x !== null && parsed.x < 17) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 17 && parsed.y !== null && parsed.y < 28) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 28 && parsed.x !== null && parsed.x < 44) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 44 && parsed.y !== null && parsed.y > 20) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 20 && parsed.x !== null && parsed.x > 41) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 41 && parsed.y !== null && parsed.y > 19) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.x === 35 && parsed.y !== null && parsed.y > 26) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.x === 35 && parsed.y === 26) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 36 && parsed.y !== null && parsed.y > 24) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 24 && parsed.x !== null && parsed.x > 26) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 26 && parsed.y !== null && parsed.y > 22) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 22 && parsed.x !== null && parsed.x > 24) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 24 && parsed.y !== null && parsed.y > 11) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 11 && parsed.x !== null && parsed.x > 23) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 23 && parsed.y !== null && parsed.y > 8) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 8 && parsed.x !== null && parsed.x > 18) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 18 && parsed.y !== null && parsed.y < 9) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 9 && parsed.x !== null && parsed.x > 8) return movementOptionByLabel(enabled, 'Walk west');
    return null;
  }

  if (/MAP_SAFARI_ZONE_NORTH\b/iu.test(currentMapId)) {
    const westernWestWarp = enabled.find((option) => /MAP_SAFARI_ZONE_WEST\b|safari zone west/iu.test(semanticOptionText(option))
      && /map-safari-zone-west:1[01]:34\b|"x"\s*:\s*1[01]\s*,\s*"y"\s*:\s*34/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (westernWestWarp) return westernWestWarp;
    const westWarp = enabled.find((option) => /MAP_SAFARI_ZONE_WEST\b|safari zone west/iu.test(semanticOptionText(option))
      && !/no reachable|cannot|MAP_SAFARI_ZONE_EAST|MAP_SAFARI_ZONE_CENTER/iu.test(semanticOptionText(option)));
    if (westWarp && parsed.y !== null && parsed.y >= 34) return westWarp;
    if (parsed.y === 34 && parsed.x !== null && parsed.x > 30) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 30 && parsed.y !== null && parsed.y > 23) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 23 && parsed.x !== null && parsed.x > 24) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 24 && parsed.y !== null && parsed.y < 28) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 28 && parsed.x !== null && parsed.x > 21) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 21 && parsed.y !== null && parsed.y < 34) return movementOptionByLabel(enabled, 'Walk south');
    return null;
  }

  if (/MAP_SAFARI_ZONE_WEST\b/iu.test(currentMapId)) {
    const secretHouse = enabled.find((option) => /MAP_SAFARI_ZONE_SECRET_HOUSE\b|secret house/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (secretHouse) return secretHouse;
    const northExit = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (northExit && parsed.x !== null && parsed.y !== null
      && parsed.x >= 19 && parsed.x <= 24 && parsed.y >= 12 && parsed.y <= 14) {
      return northExit;
    }
    if (parsed.y === 5 && parsed.x !== null && parsed.x > 37) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 37 && parsed.y !== null && parsed.y < 11) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 11 && parsed.x !== null && parsed.x > 36) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 36 && parsed.y !== null && parsed.y < 22) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 22 && parsed.x !== null && parsed.x > 33) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 33 && parsed.y !== null && parsed.y < 24) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 24 && parsed.x !== null && parsed.x > 29) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 29 && parsed.y !== null && parsed.y > 22) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 22 && parsed.x !== null && parsed.x > 24) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 24 && parsed.y !== null && parsed.y > 14) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.x === 24 && parsed.y !== null && parsed.y < 14) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 14 && parsed.x !== null && parsed.x > 19) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 19 && parsed.y !== null && parsed.y > 11) return movementOptionByLabel(enabled, 'Walk north');
    if (parsed.y === 11 && parsed.x !== null && parsed.x > 12) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 12 && parsed.y !== null && parsed.y > 9) return movementOptionByLabel(enabled, 'Walk north');
    return null;
  }

  return null;
};

const safariPostSurfAction = (snapshot) => {
  if (!snapshotHasSurfHm(snapshot)) return null;
  const enabled = snapshot.options.filter((option) => option.enabled);
  const detailsMapId = /\bmap\s+(MAP_[A-Z0-9_]+)/u.exec(snapshot.details ?? '')?.[1] ?? '';
  const currentMapId = snapshot.debug?.mapId ?? detailsMapId ?? mapIdFromSnapshot(snapshot);
  if (!/MAP_SAFARI_ZONE_/iu.test(currentMapId)) return null;

  if (/MAP_SAFARI_ZONE_SECRET_HOUSE\b/iu.test(currentMapId)) {
    return enabledOptionMatching(enabled, /MAP_SAFARI_ZONE_WEST\b|safari zone west|exit/iu);
  }

  if (/MAP_SAFARI_ZONE_WEST\b/iu.test(currentMapId) && !snapshotHasGoldTeeth(snapshot)) {
    const goldTeeth = enabledOptionMatching(enabled, /SafariZone[_\s-]*West[_\s-]*ObjectEvent[_\s-]*ItemGoldTeeth|GOLD\s+TEETH|ITEM_GOLD_TEETH/iu);
    if (goldTeeth) return goldTeeth;
  }

  const retire = enabledOptionMatching(enabled, /\bretire\b|Safari Zone retire|RETIRE/iu);
  if (retire) return retire;
  const fuchsia = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|fuchsia/iu);
  if (fuchsia) return fuchsia;

  const parsed = parsedPositionFromSummary(snapshot.summary);
  if (/MAP_SAFARI_ZONE_CENTER\b/iu.test(currentMapId)) {
    if (parsed.x === 25 && parsed.y !== null && parsed.y < 12) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 12 && parsed.x !== null && parsed.x < 34) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 34 && parsed.y !== null && parsed.y < 19) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 19 && parsed.x !== null && parsed.x < 39) return movementOptionByLabel(enabled, 'Walk east');
    if (parsed.x === 39 && parsed.y !== null && parsed.y < 29) return movementOptionByLabel(enabled, 'Walk south');
    if (parsed.y === 29 && parsed.x !== null && parsed.x > 25) return movementOptionByLabel(enabled, 'Walk west');
    if (parsed.x === 25 && parsed.y !== null && parsed.y < 30) return movementOptionByLabel(enabled, 'Walk south');
  }

  if (/MAP_SAFARI_ZONE_NORTH\b/iu.test(currentMapId)) {
    if (!snapshotHasGoldTeeth(snapshot)) {
      const west = enabled.find((option) => /MAP_SAFARI_ZONE_WEST\b|safari zone west/iu.test(semanticOptionText(option))
        && !/MAP_SAFARI_ZONE_EAST|no reachable|cannot/iu.test(semanticOptionText(option)));
      if (west) return west;
    }
    const center = enabled.find((option) => /MAP_SAFARI_ZONE_CENTER\b|safari zone center/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (center) return center;
  }

  if (/MAP_SAFARI_ZONE_(?:WEST|EAST)\b/iu.test(currentMapId)) {
    const north = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
      && !/no reachable|cannot/iu.test(semanticOptionText(option)));
    if (north) return north;
  }

  return null;
};

const fuchsiaGoldTeethAction = (snapshot, context = createActionSelectionContext()) => {
  const hasGoldTeethProof = context.goldTeethObtained || snapshotHasGoldTeeth(snapshot);
  if (snapshotHasStrengthHm(snapshot) || (!hasGoldTeethProof && !snapshotHasSurfHm(snapshot))) return null;
  const enabled = snapshot.options.filter((option) => option.enabled);
  const currentMapId = mapIdFromSnapshot(snapshot);

  const warden = enabled.find((option) => {
    const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
    return /FuchsiaCity[_\s-]*WardensHouse[_\s-]*ObjectEvent[_\s-]*Warden|talk-to:fuchsiacity-wardenshouse-objectevent-warden|navigate:npc:fuchsiacity-wardenshouse-objectevent-warden/iu.test(text)
      && !/navigate:warp|Exit to Fuchsia|MAP_FUCHSIA_CITY\b|no reachable|cannot/iu.test(text);
  });
  if (warden) return warden;

  if (/MAP_FUCHSIA_CITY_WARDENS_HOUSE\b/iu.test(currentMapId)) {
    return enabled.find((option) => option.label === 'Interact with what is ahead') ?? null;
  }

  if (/^MAP_FUCHSIA_CITY$/iu.test(currentMapId)
    || (!currentMapId && /FUCHSIA CITY/iu.test(snapshot.summary))) {
    return enabled.find((option) => {
      const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
      return (/^MAP_FUCHSIA_CITY_WARDENS_HOUSE$/iu.test(`${option.action?.target ?? ''}`)
        || /navigate:door:map-fuchsia-city-wardens-house|enter .*warden'?s house|enter .*wardens house|warden'?s house/iu.test(text))
        && !/gym|mart|safari|pokemon center|route\s*(?:15|18|19)|MAP_ROUTE(?:15|18|19)|no reachable|cannot/iu.test(text);
    }) ?? null;
  }

  return null;
};

const hasSilphElevatorFloorSelect = (options) => options.some((option) =>
  /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect/iu
    .test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`)
);

const silphCoMapPattern = (destinationMapId) => {
  const floor = /MAP_SILPH_CO_(\d+)F/iu.exec(destinationMapId)?.[1];
  return floor ? new RegExp(`${destinationMapId}|silph\\s*co\\.?\\s*${floor}f|${floor}F`, 'iu') : new RegExp(destinationMapId, 'iu');
};

const silphCoWarpOption = (enabled, destinationMapId, x, y) => enabled.find((option) => {
  const text = semanticOptionText(option);
  return silphCoMapPattern(destinationMapId).test(text)
    && (
      new RegExp(`:${x}:${y}\\b`, 'u').test(text)
      || new RegExp(`"x"\\s*:\\s*${x}\\s*,\\s*"y"\\s*:\\s*${y}`, 'u').test(text)
      || new RegExp(`\\b${x}\\s*,\\s*${y}\\b`, 'u').test(text)
    )
    && !/MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
});

const silphCoCardKeyOption = (enabled) => enabled.find((option) => {
  const text = semanticOptionText(option);
  return /CARD[_\s-]*KEY|Card Key|ItemCardKey|ITEM_CARD_KEY/iu.test(text)
    && !/no reachable|cannot/iu.test(text);
});

const isStaleSilphElevatorDynamicExit = (snapshot, option) => {
  const currentMapId = mapIdFromSnapshot(snapshot);
  if (!/MAP_SILPH_CO_ELEVATOR\b/iu.test(currentMapId) && !hasSilphElevatorFloorSelect(snapshot.options ?? [])) return false;
  const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
  if (!/navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(text)) return false;
  return !/^MAP_SILPH_CO_/iu.test(`${snapshot.debug?.internal?.dynamicWarpMapId ?? ''}`);
};

const desiredSilphElevatorDynamicWarpMapId = (snapshot, context = createActionSelectionContext()) => {
  const flags = debugProgressionFlags(snapshot);
  const vars = snapshot.debug?.progression?.vars ?? snapshot.debug?.vars ?? {};
  const hasCardKey = snapshotHasInventoryItem(snapshot, 'ITEM_CARD_KEY')
    || flags.has('FLAG_HIDE_SILPH_CO_5F_CARD_KEY');
  const silphCoCleared = context.silphCoCleared
    || snapshotHasInventoryItem(snapshot, 'ITEM_MASTER_BALL')
    || flags.has('FLAG_HIDE_SAFFRON_ROCKETS')
    || (vars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) >= 1;
  const needsBossWarpRoute = hasCardKey
    && !silphCoCleared
    && (vars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) === 0;
  if (snapshotNeedsSilphLapras(snapshot)) {
    if (!hasCardKey) return 'MAP_SILPH_CO_5F';
    return 'MAP_SILPH_CO_3F';
  }
  if (!hasCardKey) return 'MAP_SILPH_CO_5F';
  if (needsBossWarpRoute) return 'MAP_SILPH_CO_3F';
  return silphCoCleared ? 'MAP_SILPH_CO_1F' : 'MAP_SILPH_CO_11F';
};

const shipNavigationOption = (enabled, patterns) => patterns
  .map((pattern) => enabled.find((option) => {
    const text = semanticOptionText(option);
    return /navigate:(?:warp|door)|MAP_/iu.test(text) && pattern.test(text);
  }))
  .find(Boolean);

const NON_DAMAGE_BATTLE_MOVE_PATTERN = /\b(?:GROWL|LEER|TAIL WHIP|SAND-ATTACK|STRING SHOT|HARDEN|WITHDRAW|DEFENSE CURL|SMOKESCREEN|SCARY FACE|FOCUS ENERGY|GROWTH|POISONPOWDER|SLEEP POWDER|STUN SPORE)\b/iu;
const BATTLE_MOVE_PRIORITIES = [
  /\bFLAMETHROWER\b/iu,
  /\bWING ATTACK\b/iu,
  /\bSLASH\b/iu,
  /\bMETAL CLAW\b/iu,
  /\b(?:VINE WHIP|RAZOR LEAF|WATER GUN|BUBBLE)\b/iu,
  /\bEMBER\b/iu,
  /\b(?:PECK|GUST|QUICK ATTACK|CUT|BITE)\b/iu,
  /\b(?:TACKLE|SCRATCH)\b/iu,
  /\bSTRUGGLE\b/iu
];

const WATER_BATTLE_SUMMARY_PATTERN = /faces\s+(?:HORSEA|SHELLDER|STARYU|STARMIE)\b/iu;
const FIRE_RESIST_BATTLE_SUMMARY_PATTERN = /faces\s+(?:CHARMANDER|CHARMELEON|CHARIZARD|GROWLITHE|ARCANINE|VULPIX|NINETALES|PONYTA|RAPIDASH|MAGMAR|FLAREON|MOLTRES|GYARADOS)\b/iu;
const WATER_RESIST_BATTLE_SUMMARY_PATTERN = /faces\s+(?:DEWGONG|CLOYSTER|SLOWBRO|LAPRAS)\b/iu;
const RHYDON_BATTLE_SUMMARY_PATTERN = /faces\s+RHYDON\b/iu;
const CHARIZARD_VS_CHAMPION_RHYDON_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+CHARIZARD\s+faces\s+RHYDON\b/iu;
const CHARIZARD_VS_ICE_WATER_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+CHARIZARD\s+faces\s+(?:DEWGONG|CLOYSTER|LAPRAS)\b/iu;
const CHARIZARD_VS_LORELEI_SLOWBRO_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+CHARIZARD\s+faces\s+SLOWBRO\b/iu;
const LORELEI_FULL_RESTORE_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+(?:CHARIZARD\s+faces\s+(?:SLOWBRO|LAPRAS)|LAPRAS\s+faces\s+LAPRAS)\b/iu;
const LAPRAS_VS_LORELEI_SLOWBRO_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+LAPRAS\s+faces\s+SLOWBRO\b/iu;
const LAPRAS_MIRROR_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+LAPRAS\s+faces\s+LAPRAS\b/iu;
const GHOST_BATTLE_SUMMARY_PATTERN = /faces\s+(?:GASTLY|HAUNTER|GENGAR|MAROWAK)\b/iu;
const GHOST_EFFECTIVE_MOVE_PATTERN = /\b(?:FLAMETHROWER|EMBER|WING ATTACK|BITE|GUST|PECK|VINE WHIP|RAZOR LEAF|WATER GUN|BUBBLE|METAL CLAW|STRUGGLE)\b/iu;

const battleParticipantKey = (summary = '') => {
  const match = /trainer battle:\s+([A-Z0-9' .-]+?)\s+faces\s+([A-Z0-9' .-]+?)\./iu.exec(summary);
  return match ? `${match[1].trim().toUpperCase()}:${match[2].trim().toUpperCase()}` : summary;
};

const snapshotPartyMember = (snapshot, species) => {
  const party = snapshot.debug?.party ?? snapshot.party ?? [];
  if (!Array.isArray(party)) return null;
  return party.find((member) => `${member?.species ?? ''}`.toUpperCase() === species.toUpperCase()) ?? null;
};

const snapshotPartyNeedsHealing = (snapshot, threshold = 1) => {
  const party = snapshot.debug?.party ?? snapshot.party ?? [];
  if (!Array.isArray(party)) return false;
  return party.some((member) => {
    const hp = Number(member?.hp ?? 0);
    const maxHp = Number(member?.maxHp ?? hp);
    return maxHp > 0 && hp > 0 && hp < Math.ceil(maxHp * threshold);
  });
};

const savePartyMember = (saveBlob, species) => {
  const party = saveBlob?.data?.payload?.runtime?.party ?? [];
  if (!Array.isArray(party)) return null;
  return party.find((member) => `${member?.species ?? ''}`.toUpperCase() === species.toUpperCase()) ?? null;
};

const maybeUpdateLateGameGrindingFromSave = (context, saveBlob) => {
  const charizard = savePartyMember(saveBlob, 'CHARIZARD');
  if (!charizard) return;
  const mapId = `${saveBlob?.data?.payload?.mapId ?? ''}`;
  const isLateGameMap = /^MAP_(?:VICTORY_ROAD_(?:1F|2F|3F)|ROUTE23|INDIGO_PLATEAU)/iu.test(mapId);
  if (isLateGameMap && context.earthBadgeEarned && context.victoryRoadEntered) {
    context.lateGameGrinding = true;
  }
  if (Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel) {
    context.lateGameGrindTargetReached = true;
  }
  if (!context.lateGameGrinding) return;
  if (Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel) {
    context.lateGameGrinding = false;
    context.lateGameGrindHealNeeded = false;
    context.indigoPlateauHealed = false;
    return;
  }
  if (isLateGameMap) {
    context.lateGameGrindHealNeeded = Number(charizard.hp ?? 0) <= 0;
  }
};

const snapshotPartyMemberCanBattle = (snapshot, species) => {
  const member = snapshotPartyMember(snapshot, species);
  if (!member) return true;
  return Number(member.hp ?? 0) > 0;
};

const snapshotPartyMemberFainted = (snapshot, species) => {
  const member = snapshotPartyMember(snapshot, species);
  return member ? Number(member.hp ?? 0) <= 0 : false;
};

const battleBagOption = (enabled) => enabled.find((option) => /(?:^|:)bag\b|open bag|\bbag\b/iu.test(semanticOptionText(option)));

const hpMedicineBattleUseOption = (enabled) => enabled.find((option) => /Use FULL RESTORE|ITEM_FULL_RESTORE|full restore/iu.test(semanticOptionText(option)))
  ?? enabled.find((option) => /Use MAX POTION|ITEM_MAX_POTION|max potion/iu.test(semanticOptionText(option)));

const reviveBattleUseOption = (enabled) => enabled.find((option) => /Use REVIVE|ITEM_REVIVE|\brevive\b/iu.test(semanticOptionText(option)))
  ?? enabled.find((option) => /Use MAX REVIVE|ITEM_MAX_REVIVE|max revive/iu.test(semanticOptionText(option)));

const battlePartyOption = (enabled) => enabled.find((option) => /open pok[eé]mon party|pok[eé]mon party|pokemon party|battle:2:pokemon|:pokemon\b/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.type ?? ''}\n${option.action?.target ?? ''}`));

const laprasSwitchOption = (enabled) => enabled.find((option) => /^switch to lapras\b/iu.test(option.label))
  ?? enabled.find((option) => /^switch to /iu.test(option.label) && /lapras/iu.test(`${option.id}\n${option.description}\n${option.action?.target ?? ''}`));

const preferredBattleSwitchOption = (enabled, summary = '') => {
  const switchOptions = enabled.filter((option) => /^switch to /iu.test(option.label));
  if (switchOptions.length === 0) return null;
  const priorities = /faces\s+(?:SLOWBRO|DEWGONG|CLOYSTER|LAPRAS)\b/iu.test(summary)
    ? [/^switch to charizard\b/iu, /^switch to lapras\b/iu]
    : [/^switch to charizard\b/iu, /^switch to lapras\b/iu];
  return priorities
    .map((pattern) => switchOptions.find((option) => pattern.test(option.label)))
    .find(Boolean)
    ?? switchOptions[0];
};

const maybeChooseEliteFourFullRestoreAction = (enabled, snapshot, context) => {
  const summary = snapshot.summary;
  const useHpMedicine = hpMedicineBattleUseOption(enabled);
  if (context.pendingEliteFourFullRestore && useHpMedicine) {
    context.pendingEliteFourFullRestore = false;
    context.eliteFourFullRestoresUsed += 1;
    return useHpMedicine;
  }
  if (context.pendingEliteFourFullRestore && enabled.some((option) => /^use\s+/iu.test(option.label))) {
    context.pendingEliteFourFullRestore = false;
    context.eliteFourHpMedicineDepleted = true;
    const closeBag = enabled.find((option) => /close battle bag|cancel|back/iu.test(semanticOptionText(option)));
    if (closeBag) return closeBag;
  }

  if (!LORELEI_FULL_RESTORE_BATTLE_SUMMARY_PATTERN.test(summary)) return null;
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  if (context.lateGameGrindTargetReached
    || charizard && Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel) return null;
  if (context.eliteFourFullRestoresUsed >= 9) return null;
  if (context.eliteFourHpMedicineDepleted) return null;
  if (enabled.some((option) => /^use\s+/iu.test(option.label))) return null;

  const openBag = battleBagOption(enabled);
  if (!openBag) return null;

  const key = battleParticipantKey(summary);
  const commandCount = (context.loreleiBattleCommandCounts.get(key) ?? 0) + 1;
  context.loreleiBattleCommandCounts.set(key, commandCount);
  const shouldHeal = /trainer battle:\s+CHARIZARD\s+faces\s+LAPRAS\b/iu.test(summary)
    ? commandCount <= 3
    : commandCount === 1 || commandCount >= 3 && commandCount % 2 === 1;
  if (shouldHeal) {
    context.pendingEliteFourFullRestore = true;
    return openBag;
  }
  return null;
};

const LANCE_BATTLE_SUMMARY_PATTERN = /trainer battle:\s+[A-Z0-9' .-]+?\s+faces\s+(?:GYARADOS|DRAGONAIR|DRAGONITE|AERODACTYL)\b/iu;
const LANCE_RESERVE_ACTIVE_PATTERN = /trainer battle:\s+(?:PIDGEY|BULBASAUR)\s+faces\s+(?:GYARADOS|DRAGONAIR|DRAGONITE|AERODACTYL)\b/iu;
const LANCE_AERODACTYL_CORE_PATTERN = /trainer battle:\s+(?:CHARIZARD|LAPRAS)\s+faces\s+AERODACTYL\b/iu;

const maybeChooseEliteFourReviveAction = (enabled, snapshot, context) => {
  if (context.pendingEliteFourRevive) {
    const useRevive = reviveBattleUseOption(enabled);
    if (useRevive) {
      context.pendingEliteFourRevive = false;
      context.eliteFourRevivesUsed += 1;
      return useRevive;
    }
    if (enabled.some((option) => /^use\s+/iu.test(option.label))) {
      context.pendingEliteFourRevive = false;
      const closeBag = enabled.find((option) => /close battle bag|cancel|back/iu.test(semanticOptionText(option)));
      if (closeBag) return closeBag;
    }
  }

  if (context.eliteFourRevivesUsed >= 3) return null;
  if (!LANCE_BATTLE_SUMMARY_PATTERN.test(snapshot.summary)) return null;
  if (!snapshotHasInventoryItem(snapshot, 'ITEM_REVIVE') && !snapshotHasInventoryItem(snapshot, 'ITEM_MAX_REVIVE')) return null;
  if (enabled.some((option) => /^use\s+/iu.test(option.label))) return null;
  if (!LANCE_RESERVE_ACTIVE_PATTERN.test(snapshot.summary) && !LANCE_AERODACTYL_CORE_PATTERN.test(snapshot.summary)) return null;
  if (!LANCE_RESERVE_ACTIVE_PATTERN.test(snapshot.summary)
    && !snapshotPartyMemberFainted(snapshot, 'CHARIZARD')
    && !snapshotPartyMemberFainted(snapshot, 'LAPRAS')) return null;

  const openBag = battleBagOption(enabled);
  if (!openBag) return null;
  context.pendingEliteFourRevive = true;
  return openBag;
};

const maybeChooseLoreleiSlowbroSwitchAction = (enabled, summary, context, snapshot) => {
  if (context.pendingLoreleiLaprasSwitch) {
    const lapras = laprasSwitchOption(enabled);
    if (lapras) {
      context.pendingLoreleiLaprasSwitch = false;
      return lapras;
    }
    const cancel = enabled.find((option) => /cancel|back|keep current/i.test(semanticOptionText(option)));
    if (cancel) {
      context.pendingLoreleiLaprasSwitch = false;
      return cancel;
    }
    return null;
  }
  if (!CHARIZARD_VS_LORELEI_SLOWBRO_BATTLE_SUMMARY_PATTERN.test(summary)) return null;
  if (!snapshotPartyMemberCanBattle(snapshot, 'LAPRAS')) return null;
  const key = battleParticipantKey(summary);
  if ((context.loreleiBattleCommandCounts.get(key) ?? 0) < 2) return null;
  const lapras = laprasSwitchOption(enabled);
  if (lapras) return lapras;
  const party = battlePartyOption(enabled);
  if (party) {
    context.pendingLoreleiLaprasSwitch = true;
    return party;
  }
  return null;
};

const maybeChooseChampionRhydonReviveAction = (enabled, allOptions, snapshot, context) => {
  const summary = snapshot.summary;
  if (context.pendingChampionRhydonRevive) {
    const useRevive = reviveBattleUseOption(enabled);
    if (useRevive) {
      context.pendingChampionRhydonRevive = false;
      return useRevive;
    }
    if (enabled.some((option) => /^use\s+/iu.test(option.label))) {
      context.pendingChampionRhydonRevive = false;
      context.pendingChampionRhydonReviveTarget = null;
      context.championRhydonRevivesDepleted = true;
      const closeBag = enabled.find((option) => /close battle bag|cancel|back/iu.test(semanticOptionText(option)));
      if (closeBag) return closeBag;
    }
  }

  if (context.championRhydonRevivesDepleted) return null;
  const laprasCanReviveCharizard = /trainer battle:\s+LAPRAS\s+faces\s+RHYDON\b/iu.test(summary)
    && (snapshotPartyMemberFainted(snapshot, 'CHARIZARD') || context.championRhydonCharizardFullRestoreUsed);
  const sacrificeCanReviveLapras = /trainer battle:\s+(?:PIDGEY|BULBASAUR)\s+faces\s+RHYDON\b/iu.test(summary)
    && (context.championRhydonLaprasSurfUsed || snapshotPartyMemberFainted(snapshot, 'LAPRAS'));
  if (!CHARIZARD_VS_CHAMPION_RHYDON_BATTLE_SUMMARY_PATTERN.test(summary) && !laprasCanReviveCharizard && !sacrificeCanReviveLapras) return null;
  if (!laprasCanReviveCharizard
    && !sacrificeCanReviveLapras
    && !snapshotHasInventoryItem(snapshot, 'ITEM_REVIVE')
    && !snapshotHasInventoryItem(snapshot, 'ITEM_MAX_REVIVE')) return null;
  if (enabled.some((option) => /^use\s+/iu.test(option.label))) return null;
  const partyBlocked = allOptions.some((option) => /open pok[eé]mon party|pokemon party|battle:2:pokemon|:pokemon\b/iu.test(semanticOptionText(option))
    && option.enabled === false
    && /no other able|no.*able|cannot switch/iu.test(`${option.disabledReason ?? ''}\n${option.description ?? ''}`));
  if (!partyBlocked && !laprasCanReviveCharizard && !sacrificeCanReviveLapras) return null;
  const openBag = battleBagOption(enabled);
  if (!openBag) return null;
  context.pendingChampionRhydonRevive = true;
  context.pendingChampionRhydonReviveTarget = sacrificeCanReviveLapras ? 'LAPRAS' : 'CHARIZARD';
  return openBag;
};

const maybeChooseChampionRhydonCharizardFullRestoreAction = (enabled, snapshot, context) => {
  if (context.pendingChampionRhydonCharizardFullRestore) {
    const useHpMedicine = hpMedicineBattleUseOption(enabled);
    if (useHpMedicine && context.championRhydonCharizardFullRestoresUsed === 0) {
      context.championRhydonCharizardFullRestoreUsed = true;
      context.championRhydonCharizardFullRestoresUsed += 1;
      return useHpMedicine;
    }
    if (useHpMedicine) {
      context.pendingChampionRhydonCharizardFullRestore = false;
      const closeBag = enabled.find((option) => /close battle bag|cancel|back/iu.test(semanticOptionText(option)));
      if (closeBag) return closeBag;
    }
    if (enabled.some((option) => /^use\s+/iu.test(option.label))) {
      context.pendingChampionRhydonCharizardFullRestore = false;
      context.championRhydonHpMedicineDepleted = true;
      const closeBag = enabled.find((option) => /close battle bag|cancel|back/iu.test(semanticOptionText(option)));
      if (closeBag) return closeBag;
    }
  }

  if (context.championRhydonHpMedicineDepleted) return null;
  if (context.championRhydonCharizardFullRestoresUsed >= INDIGO_PLATEAU_TARGET_HP_MEDICINE) return null;
  if (context.championRhydonCharizardFullRestoresUsed >= 1) return null;
  if (!CHARIZARD_VS_CHAMPION_RHYDON_BATTLE_SUMMARY_PATTERN.test(snapshot.summary)) return null;
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  if (context.championRhydonCharizardFullRestoresUsed === 0
    && !snapshotHasInventoryItem(snapshot, 'ITEM_FULL_RESTORE')
    && !snapshotHasInventoryItem(snapshot, 'ITEM_MAX_POTION')) return null;
  if (enabled.some((option) => /^use\s+/iu.test(option.label))) return null;
  if (charizard && Number(charizard.hp ?? 0) >= Number(charizard.maxHp ?? charizard.hp ?? 0)) return null;
  if (charizard
    && Number(charizard.hp ?? 0) > 0
    && Number(charizard.maxHp ?? 0) > 0
    && Number(charizard.hp ?? 0) > Math.floor(Number(charizard.maxHp ?? 0) / 2)) return null;

  const openBag = battleBagOption(enabled);
  if (!openBag) return null;
  context.pendingChampionRhydonCharizardFullRestore = true;
  return openBag;
};

const maybeChooseChampionRhydonLaprasMoveAction = (enabled, summary, context) => {
  if (context.championRhydonPerishSongUsed) return null;
  if (!/trainer battle:\s+LAPRAS\s+faces\s+RHYDON\b/iu.test(summary)) return null;
  const surf = enabled.find((option) => /^use\s+SURF\b/iu.test(option.label));
  if (surf) {
    context.championRhydonLaprasSurfUsed = true;
    return surf;
  }
  const perishSong = enabled.find((option) => /^use\s+PERISH SONG\b/iu.test(option.label));
  if (perishSong) {
    context.championRhydonPerishSongUsed = true;
    return perishSong;
  }
  return enabled.find((option) => /^fight\b/iu.test(option.label)
    || /(?:^|:)fight\b/iu.test(`${option.id}\n${option.action?.target ?? ''}`)) ?? null;
};

const maybeChooseChampionRhydonFullRestoreAction = (enabled, allOptions, snapshot, context) => {
  if (context.pendingChampionRhydonFullRestore) {
    const useHpMedicine = hpMedicineBattleUseOption(enabled);
    if (useHpMedicine) {
      context.pendingChampionRhydonFullRestore = false;
      context.championRhydonFullRestoreUsed = true;
      return useHpMedicine;
    }
    if (enabled.some((option) => /^use\s+/iu.test(option.label))) {
      context.pendingChampionRhydonFullRestore = false;
      const closeBag = enabled.find((option) => /close battle bag|cancel|back/iu.test(semanticOptionText(option)));
      if (closeBag) return closeBag;
    }
  }

  if (context.championRhydonFullRestoreUsed) return null;
  if (!/trainer battle:\s+LAPRAS\s+faces\s+RHYDON\b/iu.test(snapshot.summary)) return null;
  if (!snapshotHasInventoryItem(snapshot, 'ITEM_FULL_RESTORE') && !snapshotHasInventoryItem(snapshot, 'ITEM_MAX_POTION')) return null;
  if (enabled.some((option) => /^use\s+/iu.test(option.label))) return null;
  const partyBlocked = allOptions.some((option) => /open pok[eé]mon party|pokemon party|battle:2:pokemon|:pokemon\b/iu.test(semanticOptionText(option))
    && option.enabled === false
    && /no other able|no.*able|cannot switch/iu.test(`${option.disabledReason ?? ''}\n${option.description ?? ''}`));
  if (!partyBlocked) return null;
  const openBag = battleBagOption(enabled);
  if (!openBag) return null;
  context.pendingChampionRhydonFullRestore = true;
  return openBag;
};

const maybeChooseChampionRhydonSwitchAction = (enabled, summary, context, snapshot) => {
  if (context.pendingChampionLaprasSwitch) {
    const lapras = laprasSwitchOption(enabled);
    if (lapras) {
      context.pendingChampionLaprasSwitch = false;
      return lapras;
    }
    const cancel = enabled.find((option) => /cancel|back|keep current/i.test(semanticOptionText(option)));
    if (cancel) {
      context.pendingChampionLaprasSwitch = false;
      return cancel;
    }
    return null;
  }
  if (!CHARIZARD_VS_CHAMPION_RHYDON_BATTLE_SUMMARY_PATTERN.test(summary)) return null;
  if (context.championRhydonCharizardFullRestoreUsed) return null;
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  const lateTargetReached = context.lateGameGrindTargetReached
    || charizard && Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel;
  if (lateTargetReached) return null;
  const laprasMember = snapshotPartyMember(snapshot, 'LAPRAS');
  if (!snapshotPartyMemberCanBattle(snapshot, 'LAPRAS')) return null;
  const lapras = laprasSwitchOption(enabled);
  if (lapras) return lapras;
  const party = battlePartyOption(enabled);
  if (party) {
    context.pendingChampionLaprasSwitch = true;
    return party;
  }
  return null;
};

const maybeChooseChampionRhydonCharizardPlanPartyCancelAction = (enabled, summary, context, snapshot) => {
  if (context.championRhydonLaprasSurfUsed && enabled.some((option) => /^switch to /iu.test(option.label))) {
    return enabled.find((option) => /cancel|back|keep current/i.test(semanticOptionText(option))) ?? null;
  }
  if (!CHARIZARD_VS_CHAMPION_RHYDON_BATTLE_SUMMARY_PATTERN.test(summary)) return null;
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  if (!context.lateGameGrindTargetReached
    && (!charizard || Number(charizard.level ?? 0) < context.lateGameGrindTargetLevel)) return null;
  if (!enabled.some((option) => /^switch to /iu.test(option.label))) return null;
  return enabled.find((option) => /cancel|back|keep current/i.test(semanticOptionText(option))) ?? null;
};

const maybeChooseChampionRhydonMoveAction = (enabled, summary, context, snapshot) => {
  if (!CHARIZARD_VS_CHAMPION_RHYDON_BATTLE_SUMMARY_PATTERN.test(summary)) return null;
  const charizard = snapshotPartyMember(snapshot, 'CHARIZARD');
  const lateTargetReached = context.lateGameGrindTargetReached
    || charizard && Number(charizard.level ?? 0) >= context.lateGameGrindTargetLevel;
  if (lateTargetReached) {
    return enabled.find((option) => /^use\s+FLAMETHROWER\b/iu.test(option.label))
      ?? enabled.find((option) => /^use\s+DRAGON RAGE\b/iu.test(option.label))
      ?? enabled.find((option) => /^use\s+SLASH\b/iu.test(option.label))
      ?? enabled.find((option) => /^use\s+FIRE SPIN\b/iu.test(option.label))
      ?? null;
  }
  const dragonRage = enabled.find((option) => /^use\s+DRAGON RAGE\b/iu.test(option.label));
  if (!dragonRage) return null;
  context.championRhydonDragonRagesUsed += 1;
  return dragonRage;
};

const maybeChooseLoreleiBattleMoveAction = (enabled, summary, context) => {
  const isSlowbro = LAPRAS_VS_LORELEI_SLOWBRO_BATTLE_SUMMARY_PATTERN.test(summary);
  const isMirror = LAPRAS_MIRROR_BATTLE_SUMMARY_PATTERN.test(summary);
  if (!isSlowbro && !isMirror) return null;
  const usableMoves = enabled.filter((option) => /^use\s+/iu.test(option.label));
  if (usableMoves.length === 0) return null;
  const key = battleParticipantKey(summary);
  const moveCount = context.loreleiBattleMoveCounts.get(key) ?? 0;
  context.loreleiBattleMoveCounts.set(key, moveCount + 1);
  if (moveCount === 0) {
    if (isSlowbro) {
      return usableMoves.find((option) => /\bCONFUSE RAY\b/iu.test(option.label))
        ?? usableMoves.find((option) => /\bSURF\b/iu.test(option.label))
        ?? null;
    }
    return usableMoves.find((option) => /\bPERISH SONG\b/iu.test(option.label))
      ?? usableMoves.find((option) => /\bCONFUSE RAY\b/iu.test(option.label))
      ?? usableMoves.find((option) => /\bBODY SLAM\b/iu.test(option.label))
      ?? usableMoves.find((option) => /\bSURF\b/iu.test(option.label))
      ?? null;
  }
  if (isSlowbro) {
    return usableMoves.find((option) => /\bSURF\b/iu.test(option.label))
      ?? usableMoves.find((option) => /\bCONFUSE RAY\b/iu.test(option.label))
      ?? usableMoves.find((option) => /\bBODY SLAM\b/iu.test(option.label))
      ?? null;
  }
  return usableMoves.find((option) => /\bBODY SLAM\b/iu.test(option.label))
    ?? usableMoves.find((option) => /\bPERISH SONG\b/iu.test(option.label))
    ?? usableMoves.find((option) => /\bCONFUSE RAY\b/iu.test(option.label))
    ?? usableMoves.find((option) => /\bSURF\b/iu.test(option.label))
    ?? null;
};

const chooseBattleMoveAction = (enabled, summary = '') => {
  const usableMoves = enabled.filter((option) => /^use\s+/iu.test(option.label));
  const priorities = FIRE_RESIST_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bSURF\b/iu,
        /\b(?:WATER GUN|BUBBLE)\b/iu,
        /\bSLASH\b/iu,
        /\bWING ATTACK\b/iu,
        /\b(?:CUT|QUICK ATTACK|BITE|PECK|GUST|SCRATCH|TACKLE)\b/iu,
        /\bMETAL CLAW\b/iu,
        /\bFLAMETHROWER\b/iu,
        /\bEMBER\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : RHYDON_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bSURF\b/iu,
        /\b(?:WATER GUN|BUBBLE)\b/iu,
        /\b(?:VINE WHIP|RAZOR LEAF)\b/iu,
        /\bDRAGON RAGE\b/iu,
        /\bSAND-ATTACK\b/iu,
        /\bGROWL\b/iu,
        /\bBODY SLAM\b/iu,
        /\bSLASH\b/iu,
        /\b(?:CUT|QUICK ATTACK|BITE|PECK|GUST|SCRATCH|TACKLE)\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : LAPRAS_VS_LORELEI_SLOWBRO_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bSURF\b/iu,
        /\bCONFUSE RAY\b/iu,
        /\bBODY SLAM\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : LAPRAS_MIRROR_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bPERISH SONG\b/iu,
        /\bBODY SLAM\b/iu,
        /\bCONFUSE RAY\b/iu,
        /\bSURF\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : CHARIZARD_VS_ICE_WATER_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bFLAMETHROWER\b/iu,
        /\bSLASH\b/iu,
        /\bDRAGON RAGE\b/iu,
        /\b(?:CUT|WING ATTACK|SCRATCH|TACKLE|QUICK ATTACK|BITE|GUST|PECK)\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : WATER_RESIST_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bBODY SLAM\b/iu,
        /\bSLASH\b/iu,
        /\bDRAGON RAGE\b/iu,
        /\b(?:WING ATTACK|SCRATCH|TACKLE|QUICK ATTACK|BITE|GUST|PECK|CUT)\b/iu,
        /\bCONFUSE RAY\b/iu,
        /\bFLAMETHROWER\b/iu,
        /\bSURF\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : WATER_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\b(?:VINE WHIP|RAZOR LEAF)\b/iu,
        /\b(?:SLASH|WING ATTACK|SCRATCH|TACKLE|QUICK ATTACK|BITE|GUST|PECK|CUT)\b/iu,
        /\bEMBER\b/iu,
        /\bFLAMETHROWER\b/iu,
        /\bMETAL CLAW\b/iu,
        /\bSTRUGGLE\b/iu
      ]
    : GHOST_BATTLE_SUMMARY_PATTERN.test(summary)
    ? [
        /\bFLAMETHROWER\b/iu,
        /\bEMBER\b/iu,
        /\bWING ATTACK\b/iu,
        /\b(?:BITE|GUST|PECK|VINE WHIP|RAZOR LEAF|WATER GUN|BUBBLE|METAL CLAW)\b/iu,
        /\bSTRUGGLE\b/iu,
        /\b(?:SLASH|CUT|QUICK ATTACK|TACKLE|SCRATCH)\b/iu
      ]
    : BATTLE_MOVE_PRIORITIES;
  return priorities
    .map((pattern) => usableMoves.find((option) => pattern.test(option.label)))
    .find(Boolean)
    ?? usableMoves.find((option) => !NON_DAMAGE_BATTLE_MOVE_PATTERN.test(option.label))
    ?? usableMoves[0];
};

const chooseFirstEnabledSemanticAction = (snapshot, context = createActionSelectionContext()) => {
  const enabled = snapshot.options.filter((option) => option.enabled);
  const hasCascadeBadge = context.cascadeBadgeEarned || snapshotHasBadge(snapshot, 2) || snapshotHasCascadeBadge(snapshot);
  const hasThunderBadge = snapshotHasBadge(snapshot, 3) || /Thunder Badge/iu.test(snapshot.summary);
  const hasRainbowBadge = snapshotHasBadge(snapshot, 4) || /Rainbow Badge/iu.test(snapshot.summary);
  const hasSoulBadge = snapshotHasBadge(snapshot, 5) || /Soul Badge/iu.test(snapshot.summary);
  const progressionFlags = debugProgressionFlags(snapshot);
  const progressionVars = snapshot.debug?.progression?.vars ?? snapshot.debug?.vars ?? {};
  const silphCoCleared = context.silphCoCleared
    || snapshotHasInventoryItem(snapshot, 'ITEM_MASTER_BALL')
    || progressionFlags.has('FLAG_HIDE_SAFFRON_ROCKETS')
    || (progressionVars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) >= 1;
  const hasSilphScope = snapshotHasInventoryItem(snapshot, 'ITEM_SILPH_SCOPE')
    || progressionFlags.has('FLAG_HIDE_SILPH_SCOPE');
  const hasPokeFlute = snapshotHasInventoryItem(snapshot, 'ITEM_POKE_FLUTE')
    || progressionFlags.has('FLAG_GOT_POKE_FLUTE');
  const hasTea = context.teaAcquired
    || snapshotHasInventoryItem(snapshot, 'ITEM_TEA')
    || progressionFlags.has('FLAG_GOT_TEA');
  const hasLiftKey = snapshotHasInventoryItem(snapshot, 'ITEM_LIFT_KEY')
    || progressionFlags.has('FLAG_CAN_USE_ROCKET_HIDEOUT_LIFT')
    || progressionFlags.has('FLAG_HIDE_LIFT_KEY');
  const hasCardKey = snapshotHasInventoryItem(snapshot, 'ITEM_CARD_KEY')
    || progressionFlags.has('FLAG_HIDE_SILPH_CO_5F_CARD_KEY');
  const needsSilphBossWarpRoute = hasCardKey
    && !silphCoCleared
    && (progressionVars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) === 0;
  const hasCutHm = context.cutObtained || snapshotHasCutHm(snapshot);
  const actualCutHm = snapshotHasInventoryItem(snapshot, 'ITEM_HM01') || progressionFlags.has('FLAG_GOT_HM01');
  const keyItems = snapshot.debug?.inventory?.keyItems;
  const hasSsTicket = context.billPcDone
    || snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')
    || Array.isArray(keyItems) && keyItems.includes('ITEM_SS_TICKET')
    || progressionFlags.has('FLAG_GOT_SS_TICKET')
    || /S\.S\.\s*TICKET/iu.test(snapshot.summary);
  const preCascadeSsAnneTraining = !hasCascadeBadge && hasSsTicket && !actualCutHm;
  const currentMapId = mapIdFromSnapshot(snapshot);
  const currentLocationText = `${currentMapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
  const parsedPosition = parsedPositionFromSummary(snapshot.summary);
  if (snapshotHasBadge(snapshot, 8) || progressionFlags.has('FLAG_BADGE08_GET')) {
    if (/^MAP_CINNABAR_ISLAND_POKEMON_CENTER_1F$/iu.test(currentMapId)) {
      const exitCenter = enabledOptionMatching(enabled, /MAP_CINNABAR_ISLAND\b|exit to cinnabar|cinnabar island/iu);
      if (exitCenter) return exitCenter;
    }
    if (/^MAP_CINNABAR_ISLAND$/iu.test(currentMapId)) {
      const route21 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE21_(?:NORTH|SOUTH)\b|route\s*21|north/iu.test(text)
          && !/gym|lab|mart|pokemon center|mansion|route\s*20|MAP_ROUTE20|no reachable|cannot/iu.test(text);
      });
      if (route21) return route21;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/^MAP_ROUTE21_(?:NORTH|SOUTH)$/iu.test(currentMapId)) {
      const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
      if (surf) return surf;
      if (/^MAP_ROUTE21_SOUTH$/iu.test(currentMapId)
        && parsedPosition.y !== null
        && parsedPosition.y <= 46
        && parsedPosition.x !== null
        && parsedPosition.x > 10) {
        const west = movementOptionByLabel(enabled, 'Walk west');
        if (west) return west;
      }
      if (/^MAP_ROUTE21_NORTH$/iu.test(currentMapId)
        && parsedPosition.y !== null
        && parsedPosition.y <= 1
        && parsedPosition.x !== null
        && parsedPosition.x > 10) {
        const west = movementOptionByLabel(enabled, 'Walk west');
        if (west) return west;
      }
      const pallet = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_PALLET_TOWN\b|pallet|north/iu.test(text)
          && !/cinnabar|MAP_CINNABAR_ISLAND|no reachable|cannot/iu.test(text);
      });
      if (pallet) return pallet;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/^MAP_PALLET_TOWN$/iu.test(currentMapId)) {
      const route1 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE1\b|route\s*1|north/iu.test(text)
          && !/route\s*21|MAP_ROUTE21|lab|house|no reachable|cannot/iu.test(text);
      });
      if (route1) return route1;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/^MAP_ROUTE1$/iu.test(currentMapId)) {
      const viridian = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VIRIDIAN_CITY\b|viridian|north/iu.test(text)
          && !/pallet|MAP_PALLET_TOWN|no reachable|cannot/iu.test(text);
      });
      if (viridian) return viridian;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
  }
  if ((snapshotHasBadge(snapshot, 7) || progressionFlags.has('FLAG_BADGE07_GET'))
    && !snapshotHasBadge(snapshot, 8)
    && /^MAP_ROUTE21_(?:NORTH|SOUTH)$/iu.test(currentMapId)) {
    const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
    if (surf) return surf;
    if (/^MAP_ROUTE21_NORTH$/iu.test(currentMapId)
      && parsedPosition.y !== null
      && parsedPosition.y <= 1
      && parsedPosition.x !== null
      && parsedPosition.x > 10) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    const pallet = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_PALLET_TOWN\b|pallet|north/iu.test(text)
        && !/cinnabar|MAP_CINNABAR_ISLAND|no reachable|cannot/iu.test(text);
    });
    if (pallet) return pallet;
    if (/^MAP_ROUTE21_NORTH$/iu.test(currentMapId)
      && parsedPosition.y !== null
      && parsedPosition.y <= 1
      && parsedPosition.x !== null
      && parsedPosition.x >= 7
      && parsedPosition.x <= 10) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (/MAP_CELADON_CITY_CONDOMINIUMS_1F\b/iu.test(currentMapId)) {
    if (!hasTea) {
      const teaWoman = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /TeaWoman|tea woman|old woman|OBJ_EVENT_GFX_OLD_WOMAN|CeladonCity[_\s-]*Condominiums[_\s-]*1F[_\s-]*ObjectEvent[_\s-]*TeaWoman/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (teaWoman) return teaWoman;
    }
    const exitCondominiums = enabledOptionMatching(enabled, /MAP_CELADON_CITY\b|exit to celadon|celadon city/iu);
    if (exitCondominiums) return exitCondominiums;
  }
  if (/MAP_ROUTE7_EAST_ENTRANCE\b/iu.test(currentMapId) && !hasTea) {
    const route7Exit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE7\b|route\s*7/iu.test(text)
        && !/MAP_SAFFRON_CITY\b|saffron|guard|no reachable|cannot/iu.test(text);
    });
    if (route7Exit) return route7Exit;
  }
  if (hasThunderBadge && /MAP_VERMILION_CITY_GYM\b/iu.test(currentMapId)) {
    const exitGym = enabledOptionMatching(enabled, /exit to vermilion city|MAP_VERMILION_CITY\b/iu);
    if (exitGym) return exitGym;
  }
  if (/S\.S\.\s*ANNE/iu.test(snapshot.summary) && !actualCutHm) {
    const captain = enabled.find((option) => /LOCALID[_\s-]*SS[_\s-]*ANNE[_\s-]*CAPTAIN|localid[-_\s]*ss[-_\s]*anne[-_\s]*captain/iu.test(semanticOptionText(option)));
    if (captain) return captain;
  }
  if ((/MAP_SSANNE_EXTERIOR\b/iu.test(currentMapId)
    || /S\.S\.\s*ANNE, facing \w+ at 32,\s*5\./iu.test(snapshot.summary))
    && !actualCutHm) {
    const oneF = enabled.find((option) => /map-ssanne-1f-corridor|MAP_SSANNE_1F_CORRIDOR|ssanne[-_\s]*1f[-_\s]*corridor/iu.test(semanticOptionText(option)));
    if (oneF) return oneF;
  }
  if ((/MAP_SSANNE_1F_CORRIDOR\b/iu.test(currentMapId)
    || /S\.S\.\s*ANNE, facing \w+ at 19,\s*2\./iu.test(snapshot.summary))
    && !actualCutHm) {
    const twoF = enabled.find((option) => /map-ssanne-2f-corridor|MAP_SSANNE_2F_CORRIDOR|ssanne[-_\s]*2f[-_\s]*corridor/iu.test(semanticOptionText(option)));
    if (twoF) return twoF;
  }
  if (/MAP_SSANNE_2F_CORRIDOR\b/iu.test(currentMapId) && !actualCutHm) {
    const rivalOrCaptain = enabled.find((option) => /LOCALID[_\s-]*SS[_\s-]*ANNE[_\s-]*RIVAL|ssanne[-_\s]*2f[-_\s]*corridor[-_\s]*objectevent[-_\s]*rival|captain|MAP_SSANNE_CAPTAINS_OFFICE|ssanne[-_\s]*captains[-_\s]*office/iu.test(semanticOptionText(option)));
    if (rivalOrCaptain) return rivalOrCaptain;
  }
  if (/MAP_SSANNE_CAPTAINS_OFFICE\b/iu.test(currentMapId) && !actualCutHm) {
    const captain = enabled.find((option) => /LOCALID[_\s-]*SS[_\s-]*ANNE[_\s-]*CAPTAIN|localid[-_\s]*ss[-_\s]*anne[-_\s]*captain|captain/iu.test(semanticOptionText(option)));
    if (captain) return captain;
  }
  if (!snapshotHasBoulderBadge(snapshot)
    && /PEWTER CITY/iu.test(snapshot.summary)
    && enabled.some((option) => /LOCALID[_\s-]*PEWTER[_\s-]*NURSE|pewter nurse/iu.test(semanticOptionText(option)))) {
    if (!context.preBrockHealNeeded) {
      const exitCenter = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /exit to pewter city|MAP_PEWTER_CITY\b|map-pewter-city:/iu.test(text)
          && !/pokemon center 2f|MAP_PEWTER_CITY_POKEMON_CENTER_2F|nurse|npc|no reachable|cannot/iu.test(text);
      });
      if (exitCenter) return exitCenter;
    }
    const talkToPewterNurse = enabled.find((option) =>
      /talk-to:localid-pewter-nurse|talk to LOCALID PEWTER NURSE/iu.test(semanticOptionText(option))
    );
    if (talkToPewterNurse) return talkToPewterNurse;
    const pewterNurse = enabledOptionMatching(enabled, /LOCALID[_\s-]*PEWTER[_\s-]*NURSE|pewter nurse/iu);
    if (pewterNurse) return pewterNurse;
  }
  if (/^MAP_(?!CINNABAR_ISLAND_MART$|INDIGO_PLATEAU_POKEMON_CENTER_1F$)[A-Z0-9_]+(?:_CITY|_TOWN)?_MART$/iu.test(currentMapId)
    && enabled.some((option) => /dialogue:shop:main:see-ya|SEE YA|see ya/iu.test(semanticOptionText(option)))) {
    const leaveShop = enabled.find((option) => /dialogue:shop:main:see-ya|SEE YA|see ya/iu.test(semanticOptionText(option)));
    if (leaveShop) return leaveShop;
  }
  if (/^MAP_(?!CINNABAR_ISLAND_MART$|INDIGO_PLATEAU_POKEMON_CENTER_1F$)[A-Z0-9_]+(?:_CITY|_TOWN)?_MART$/iu.test(currentMapId)) {
    const exitMart = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /navigate:warp:|Exit to |MAP_[A-Z0-9_]+(?:_CITY|_TOWN)\b|map-[a-z0-9-]+:/iu.test(text)
        && !/mart objectevent|clerk|woman|youngster|npc|talk-to|no reachable|cannot/iu.test(text);
    });
    if (exitMart) return exitMart;
  }
  if (!context.starterChosen && !context.oakParcelReceived) {
    if (/^MAP_PALLET_TOWN_PLAYERS_HOUSE_2F$/iu.test(currentMapId)) {
      const downstairs = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_PALLET_TOWN_PLAYERS_HOUSE_1F|players house 1f|downstairs|door/iu.test(text)
          && !/nes|pc|sign|inspect|no reachable|cannot/iu.test(text);
      });
      if (downstairs) return downstairs;
    }
    if (/^MAP_PALLET_TOWN_PLAYERS_HOUSE_1F$/iu.test(currentMapId)) {
      const exitHouse = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_PALLET_TOWN\b|exit to pallet town|pallet town/iu.test(text)
          && !/2f|upstairs|mom|tv|sign|inspect|no reachable|cannot/iu.test(text);
      });
      if (exitHouse) return exitHouse;
    }
  }
  const needsOakParcelPickup = context.starterChosen
    && !context.oakParcelReceived
    && !snapshotHasOakParcel(snapshot)
    && context.parcelPickupNeeded;
  if (needsOakParcelPickup) {
    if (/^MAP_PALLET_TOWN$/iu.test(currentMapId)) {
      const route1 = enabledOptionMatching(enabled, /route\s*1|MAP_ROUTE1/iu);
      if (route1) return route1;
    }
    if (/^MAP_ROUTE1$/iu.test(currentMapId)) {
      const viridian = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /viridian city|MAP_VIRIDIAN_CITY/iu.test(text)
          && !/pallet town|MAP_PALLET_TOWN|no reachable|cannot/iu.test(text);
      });
      if (viridian) return viridian;
    }
    if (/^MAP_VIRIDIAN_CITY_POKEMON_CENTER_1F$/iu.test(currentMapId)) {
      const exitCenter = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /exit to viridian city|MAP_VIRIDIAN_CITY\b|viridian city/iu.test(text)
          && !/nurse|gentleman|link|union|wireless|sign|no reachable|cannot/iu.test(text);
      });
      if (exitCenter) return exitCenter;
    }
    if (/^MAP_VIRIDIAN_CITY$/iu.test(currentMapId)) {
      const mart = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /viridian city mart|pok[eé]mon mart|MAP_VIRIDIAN_CITY_MART|\bmart\b/iu.test(text)
          && !/pokemon center|pok[eé]mon center|gym|route\s*(?:1|2|22)|MAP_ROUTE(?:1|2|22)|no reachable|cannot/iu.test(text);
      });
      if (mart) return mart;
    }
    if (/^MAP_VIRIDIAN_CITY_MART$/iu.test(currentMapId)) {
      const clerk = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /LOCALID[_\s-]*VIRIDIAN[_\s-]*MART[_\s-]*CLERK|mart clerk|clerk/iu.test(text)
          && !/exit to viridian city|MAP_VIRIDIAN_CITY\b|no reachable|cannot/iu.test(text);
      });
      if (clerk) return clerk;
    }
  }
  if (snapshot.mode === 'overworld'
    && currentMapId === 'MAP_POKEMON_LEAGUE_LANCES_ROOM'
    && !progressionFlags.has('FLAG_DEFEATED_LANCE')
    && parsedPosition.x === 6
    && parsedPosition.y !== null
    && parsedPosition.y <= 12) {
    if (parsedPosition.y > 5) {
      const north = enabled.find((option) => option.label === 'Walk north');
      if (north) return north;
    }
    const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
    if (interact) return interact;
  }
  const activeEliteFourTrainerAction = chooseActiveEliteFourTrainerAction(snapshot);
  if (activeEliteFourTrainerAction) return activeEliteFourTrainerAction;
  const defeatedEliteFourRoomExitAction = chooseDefeatedEliteFourRoomExitAction(snapshot);
  if (defeatedEliteFourRoomExitAction) return defeatedEliteFourRoomExitAction;
  const needsLaprasForSurf = snapshotNeedsSilphLapras(snapshot);
  const laprasElevatorDestinationMapId = !hasCardKey ? 'MAP_SILPH_CO_5F' : 'MAP_SILPH_CO_3F';
  const laprasElevatorFloorPattern = silphCoCleared
    ? /3F|third|floor\s*3/iu
    : !hasCardKey
    ? /5F|fifth|floor\s*5\b/iu
    : /3F|third|floor\s*3\b/iu;
  if (snapshot.mode === 'battle' && enabled.some((option) => option.category === 'battleItemTarget')) {
    const pendingCharizardHeal = context.pendingChampionRhydonCharizardFullRestore
      || context.pendingEliteFourFullRestore;
    if (context.pendingChampionRhydonReviveTarget) {
      const reviveTarget = enabled.find((option) => option.category === 'battleItemTarget'
        && new RegExp(`Use on ${context.pendingChampionRhydonReviveTarget}\\b`, 'iu').test(option.label));
      if (reviveTarget) {
        context.pendingChampionRhydonReviveTarget = null;
        return reviveTarget;
      }
    }
    const reviveTarget = pendingCharizardHeal
      ? enabled.find((option) => option.category === 'battleItemTarget' && /Use on CHARIZARD\b/iu.test(option.label))
      : enabled.find((option) => option.category === 'battleItemTarget' && /Use on (?:CHARIZARD|LAPRAS)\b/iu.test(option.label))
      ?? enabled.find((option) => option.category === 'battleItemTarget' && /^Use on /iu.test(option.label))
      ?? null;
    if (reviveTarget) {
      context.pendingChampionRhydonCharizardFullRestore = false;
      context.pendingEliteFourRevive = false;
      return reviveTarget;
    }
  }
  if (snapshot.mode === 'battle'
    && enabled.some((option) => option.category === 'battleParty')
    && !context.pendingChampionLaprasSwitch) {
    const cancelParty = enabled.find((option) => /cancel party selection|cancel|back|keep current/iu.test(semanticOptionText(option)));
    if (cancelParty) return cancelParty;
  }
  if (snapshot.mode === 'battle' && CHARIZARD_VS_LORELEI_SLOWBRO_BATTLE_SUMMARY_PATTERN.test(snapshot.summary)) {
    const lapras = laprasSwitchOption(enabled);
    if (lapras) return lapras;
    if (enabled.some((option) => /^switch to /iu.test(option.label))) {
      const keepCurrent = enabled.find((option) => /cancel|back|keep current/iu.test(semanticOptionText(option)));
      if (keepCurrent) return keepCurrent;
    }
  }
  const postEarthCeruleanAction = choosePostEarthCeruleanAction(snapshot, context);
  if (postEarthCeruleanAction) return postEarthCeruleanAction;
  const postEarthRoute4Action = choosePostEarthRoute4Action(snapshot, context);
  if (postEarthRoute4Action) return postEarthRoute4Action;
  const postEarthViridianAction = choosePostEarthViridianAction(snapshot, context);
  if (postEarthViridianAction) return postEarthViridianAction;
  const postEarthRoute22Action = choosePostEarthRoute22Action(snapshot, context);
  if (postEarthRoute22Action) return postEarthRoute22Action;
  const postEarthRoute22NorthEntranceAction = choosePostEarthRoute22NorthEntranceAction(snapshot, context);
  if (postEarthRoute22NorthEntranceAction) return postEarthRoute22NorthEntranceAction;
  const postEarthRoute23Action = choosePostEarthRoute23Action(snapshot, context);
  if (postEarthRoute23Action) return postEarthRoute23Action;
  const indigoPlateauExteriorAction = chooseIndigoPlateauExteriorAction(snapshot, context);
  if (indigoPlateauExteriorAction) return indigoPlateauExteriorAction;
  const indigoPlateauPokemonCenterAction = chooseIndigoPlateauPokemonCenterAction(snapshot, context);
  if (indigoPlateauPokemonCenterAction) return indigoPlateauPokemonCenterAction;
  const victoryRoadAction = chooseVictoryRoadAction(snapshot, context);
  if (victoryRoadAction) return victoryRoadAction;
  const cinnabarGymAction = chooseCinnabarGymAction(snapshot, context);
  if (cinnabarGymAction) return cinnabarGymAction;
  const viridianGymAction = chooseViridianGymAction(snapshot);
  if (viridianGymAction) return viridianGymAction;
  if (snapshotHasBadge(snapshot, 8) || context.earthBadgeEarned) {
    if (/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(currentLocationText)) {
      const exitCenter = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (exitCenter) return exitCenter;
    }
    if (/MAP_(?:CERULEAN_CITY|SAFFRON_CITY|VERMILION_CITY|VIRIDIAN_CITY)_(?!GYM\b)/iu.test(currentMapId)) {
      const exitInterior = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /exit to|MAP_(?:CERULEAN_CITY|SAFFRON_CITY|VERMILION_CITY|VIRIDIAN_CITY)\b/iu.test(text)
          && !/gym|no reachable|cannot/iu.test(text);
      });
      if (exitInterior) return exitInterior;
    }
    if (/MAP_CERULEAN_CITY\b|CERULEAN CITY/iu.test(currentLocationText)) {
      const ceruleanConnection = choosePostEarthCeruleanAction(snapshot, context);
      if (ceruleanConnection) return ceruleanConnection;
    }
    if (/MAP_ROUTE5\b|ROUTE\s*5/iu.test(currentLocationText)) {
      const saffron = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY|saffron|MAP_ROUTE5_SOUTH_ENTRANCE|south entrance/iu.test(text)
          && !/cerulean|MAP_CERULEAN_CITY|underground|day care|no reachable|cannot/iu.test(text);
      });
      if (saffron) return saffron;
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (/MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(currentLocationText)
      && !/MAP_SAFFRON_CITY_(?:GYM|POKEMON_TRAINER_FAN_CLUB)\b/iu.test(currentMapId)) {
      const route6 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE6\b|route\s*6|south/iu.test(text)
          && !/route\s*5|MAP_ROUTE5|route\s*7|MAP_ROUTE7|route\s*8|MAP_ROUTE8|silph|gym|dojo|fan club|no reachable|cannot/iu.test(text);
      });
      if (route6) return route6;
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (/MAP_ROUTE6\b|ROUTE\s*6/iu.test(currentLocationText)) {
      const vermilion = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VERMILION_CITY\b|vermilion/iu.test(text)
          && !/route\s*5|MAP_ROUTE5|underground|no reachable|cannot/iu.test(text);
      });
      if (vermilion) return vermilion;
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (/MAP_VERMILION_CITY\b|VERMILION CITY/iu.test(currentLocationText)) {
      const route11 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE11\b|route\s*11|east/iu.test(text)
          && !/route\s*6|MAP_ROUTE6|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
      });
      if (route11) return route11;
    }
    if (/MAP_ROUTE11\b|ROUTE\s*11/iu.test(currentLocationText)) {
      const diglettSouth = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE|diglett/iu.test(text)
          && !/route\s*12|MAP_ROUTE12|vermilion|MAP_VERMILION_CITY|no reachable|cannot/iu.test(text);
      });
      if (diglettSouth) return diglettSouth;
      const east = movementOptionByLabel(enabled, 'Walk east');
      if (east) return east;
    }
    if (/MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE\b/iu.test(currentMapId)) {
      const cave = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_DIGLETTS_CAVE_B1F\b|Digletts Cave B1f/iu.test(text)
          && !/MAP_ROUTE11\b|route\s*11|no reachable|cannot/iu.test(text);
      });
      if (cave) return cave;
    }
    if (/MAP_DIGLETTS_CAVE_B1F\b/iu.test(currentMapId)) {
      const northEntrance = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_DIGLETTS_CAVE_NORTH_ENTRANCE|north entrance/iu.test(text)
          && !/south entrance|MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE|no reachable|cannot/iu.test(text);
      });
      if (northEntrance) return northEntrance;
    }
    if (/MAP_DIGLETTS_CAVE_NORTH_ENTRANCE\b/iu.test(currentMapId)) {
      const route2 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE2\b|route\s*2/iu.test(text)
          && !/MAP_DIGLETTS_CAVE_B1F|diglett|no reachable|cannot/iu.test(text);
      });
      if (route2) return route2;
    }
    if (/MAP_ROUTE2\b|ROUTE\s*2/iu.test(currentLocationText)) {
      const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(`${option.id}\n${option.label}\n${option.description}`));
      if (useCut) return useCut;
      const route2CutTree = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /Route2[_\s-]*ObjectEvent[_\s-]*(?:1|2|4)|CUT_TREE|cut tree|EventScript_CutTree/iu.test(text)
          && !/Route2[_\s-]*ObjectEvent[_\s-]*3\b/iu.test(text)
          && !/diglett|MAP_DIGLETTS_CAVE|route2 house|MAP_ROUTE2_HOUSE|no reachable|cannot/iu.test(text);
      });
      if (route2CutTree) return route2CutTree;
      const viridian = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VIRIDIAN_CITY\b|viridian/iu.test(text)
          && !/diglett|MAP_DIGLETTS_CAVE|pewter|MAP_PEWTER_CITY|viridian forest|MAP_VIRIDIAN_FOREST|route2 east building|MAP_ROUTE2_EAST_BUILDING|no reachable|cannot/iu.test(text);
      });
      if (viridian) return viridian;
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (/MAP_VIRIDIAN_CITY\b|VIRIDIAN CITY/iu.test(currentLocationText)) {
      const viridianRoute22 = choosePostEarthViridianAction(snapshot, context);
      if (viridianRoute22) return viridianRoute22;
    }
    if (/MAP_ROUTE22\b|ROUTE\s*22/iu.test(currentLocationText)) {
      const route22NorthEntrance = choosePostEarthRoute22Action(snapshot, context);
      if (route22NorthEntrance) return route22NorthEntrance;
    }
    if (/^MAP_ROUTE22_NORTH_ENTRANCE$/iu.test(currentMapId)) {
      const route23North = choosePostEarthRoute22NorthEntranceAction(snapshot, context);
      if (route23North) return route23North;
    }
    if (/MAP_ROUTE23\b|ROUTE\s*23/iu.test(currentLocationText)) {
      const route23North = choosePostEarthRoute23Action(snapshot, context);
      if (route23North) return route23North;
    }
    if (/^MAP_VICTORY_ROAD_(?:1F|2F|3F)$/iu.test(currentMapId)) {
      const victoryRoadAction = chooseVictoryRoadAction(snapshot, context);
      if (victoryRoadAction) return victoryRoadAction;
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(currentLocationText)) {
      const route15 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15\b|route\s*15|east/iu.test(text)
          && !/route\s*18|MAP_ROUTE18|route\s*19|MAP_ROUTE19|gym|mart|house|safari|sign|no reachable|cannot/iu.test(text);
      });
      if (route15) return route15;
    }
    if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(currentMapId)) {
      const route15Exit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15\b|route\s*15/iu.test(text)
          && /map-route15:11:[67]\b|"x"\s*:\s*11\s*,\s*"y"\s*:\s*[67]/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(text);
      });
      if (route15Exit) return route15Exit;
    }
    if (/MAP_ROUTE15\b|ROUTE\s*15/iu.test(currentLocationText)) {
      const route14 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE14\b|route\s*14/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|route15 west entrance|MAP_ROUTE15_WEST_ENTRANCE|no reachable|cannot/iu.test(text);
      });
      if (route14) return route14;
      const westEntrance = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance|map-route15-west-entrance-1f|map-route15-west-entrance/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (westEntrance) return westEntrance;
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const entranceStep = movementOptionToward(enabled, parsed, [{ x: 9, y: 11 }, { x: 16, y: 11 }]);
      if (entranceStep) return entranceStep;
    }
    if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(currentLocationText)) {
      const route13 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE13\b|route\s*13|north/iu.test(text)
          && !/route\s*15|MAP_ROUTE15|no reachable|cannot/iu.test(text);
      });
      if (route13) return route13;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(currentLocationText)) {
      const route12 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12\b|route\s*12|north/iu.test(text)
          && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
      });
      if (route12) return route12;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/MAP_ROUTE12_NORTH_ENTRANCE_1F\b/iu.test(currentMapId)) {
      const northRoute12Exit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12\b|route\s*12/iu.test(text)
          && /map-route12:5:1(?:\b|$)|"x"\s*:\s*5\s*,\s*"y"\s*:\s*1/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (northRoute12Exit) return northRoute12Exit;
      const lavenderExit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_LAVENDER_TOWN\b|lavender/iu.test(text)
          && !/MAP_ROUTE12\b|route\s*12|no reachable|cannot/iu.test(text);
      });
      if (lavenderExit) return lavenderExit;
    }
    if (/^MAP_ROUTE12_(?!NORTH_ENTRANCE_1F\b)/iu.test(currentMapId)) {
      const route12Exit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12\b|exit/iu.test(text)
          && !/objectevent|fishinggurubrother|npc|sign|no reachable|cannot/iu.test(text);
      });
      if (route12Exit) return route12Exit;
    }
    if (/MAP_ROUTE12\b|ROUTE\s*12/iu.test(currentLocationText)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const northEntrance = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance|north entrance|map-route12-north-entrance-1f/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (northEntrance && (parsed.y === null || parsed.y >= 21)) return northEntrance;
      const lavender = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_LAVENDER_TOWN\b|lavender|north/iu.test(text)
          && !/route\s*13|MAP_ROUTE13|MAP_ROUTE12_NORTH_ENTRANCE|route12 north entrance|north entrance|no reachable|cannot/iu.test(text);
      });
      if (lavender) return lavender;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(currentLocationText)) {
      const route8 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE8\b|route\s*8|west/iu.test(text)
          && !/pokemon tower|MAP_POKEMON_TOWER|route\s*12|MAP_ROUTE12|no reachable|cannot/iu.test(text);
      });
      if (route8) return route8;
    }
    if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(currentLocationText)) {
      const saffron = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE8_WEST_ENTRANCE|MAP_SAFFRON_CITY|saffron|west entrance/iu.test(text)
          && !/lavender|MAP_LAVENDER_TOWN|celadon|MAP_CELADON_CITY|no reachable|cannot/iu.test(text);
      });
      if (saffron) return saffron;
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (/MAP_ROUTE8_WEST_ENTRANCE\b/iu.test(currentMapId)) {
      const saffronExit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY\b|saffron/iu.test(text)
          && !/MAP_ROUTE8\b|route\s*8|no reachable|cannot/iu.test(text);
      });
      if (saffronExit) return saffronExit;
    }
  }
  if (snapshotHasBadge(snapshot, 7) && !snapshotHasBadge(snapshot, 8)) {
    if (/MAP_(?:FUCHSIA_CITY|LAVENDER_TOWN|SAFFRON_CITY|VERMILION_CITY|VIRIDIAN_CITY)_(?!GYM\b)/iu.test(currentMapId)) {
      const exitInterior = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /exit to|MAP_(?:FUCHSIA_CITY|LAVENDER_TOWN|SAFFRON_CITY|VERMILION_CITY|VIRIDIAN_CITY)\b/iu.test(text)
          && !/gym|no reachable|cannot/iu.test(text);
      });
      if (exitInterior) return exitInterior;
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(currentLocationText)) {
      const route15 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15\b|route\s*15/iu.test(text)
          && !/route\s*19|MAP_ROUTE19|route\s*18|MAP_ROUTE18|gym|mart|house|safari|pokemon center|sign|no reachable|cannot/iu.test(text);
      });
      if (route15) return route15;
    }
    if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(currentMapId)) {
      const route15Exit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15\b|route\s*15/iu.test(text)
          && /map-route15:11:[67]\b|"x"\s*:\s*11\s*,\s*"y"\s*:\s*[67]/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(text);
      });
      if (route15Exit) return route15Exit;
    }
    if (/MAP_ROUTE15\b|ROUTE\s*15/iu.test(currentLocationText)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.x === 9 && (parsed.y === 10 || parsed.y === 11)) {
        const westEntrance = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance/iu.test(text)
            && /map-route15-west-entrance-1f:9:11|"x"\s*:\s*9\s*,\s*"y"\s*:\s*11/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (westEntrance) return westEntrance;
      }
      if (parsed.x === 9 && parsed.y === 10) {
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (parsed.x === 9 && parsed.y === 9) {
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      const route14 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE14\b|route\s*14/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|west entrance|MAP_ROUTE15_WEST_ENTRANCE|no reachable|cannot/iu.test(text);
      });
      if (route14) return route14;
      const east = movementOptionByLabel(enabled, 'Walk east');
      if (east) return east;
    }
    if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(currentLocationText)) {
      const route13 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE13\b|route\s*13/iu.test(text)
          && !/route\s*15|MAP_ROUTE15|no reachable|cannot/iu.test(text);
      });
      if (route13) return route13;
      const east = movementOptionByLabel(enabled, 'Walk east');
      if (east) return east;
    }
    if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(currentLocationText)) {
      const route12 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12\b|route\s*12/iu.test(text)
          && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
      });
      if (route12) return route12;
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/MAP_ROUTE12_NORTH_ENTRANCE_1F\b/iu.test(currentMapId)) {
      const lavenderExit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_LAVENDER_TOWN\b|lavender/iu.test(text)
          && !/MAP_ROUTE12\b|route\s*12|no reachable|cannot/iu.test(text);
      });
      if (lavenderExit) return lavenderExit;
    }
    if (/MAP_ROUTE12\b|ROUTE\s*12/iu.test(currentLocationText)) {
      const lavender = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_LAVENDER_TOWN\b|lavender|MAP_ROUTE12_NORTH_ENTRANCE_1F|north entrance/iu.test(text)
          && !/route\s*13|MAP_ROUTE13|no reachable|cannot/iu.test(text);
      });
      if (lavender) return lavender;
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(currentLocationText)) {
      const route8 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE8\b|route\s*8|west/iu.test(text)
          && !/pokemon tower|MAP_POKEMON_TOWER|route\s*12|MAP_ROUTE12|no reachable|cannot/iu.test(text);
      });
      if (route8) return route8;
    }
    if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(currentLocationText)) {
      const saffron = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE8_WEST_ENTRANCE|MAP_SAFFRON_CITY|saffron|west entrance/iu.test(text)
          && !/lavender|MAP_LAVENDER_TOWN|celadon|MAP_CELADON_CITY|no reachable|cannot/iu.test(text);
      });
      if (saffron) return saffron;
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (/MAP_ROUTE8_WEST_ENTRANCE\b/iu.test(currentMapId)) {
      const saffronExit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY\b|saffron/iu.test(text)
          && !/MAP_ROUTE8\b|route\s*8|no reachable|cannot/iu.test(text);
      });
      if (saffronExit) return saffronExit;
    }
    if (/MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(currentLocationText)
      && !/MAP_SAFFRON_CITY_(?:GYM|POKEMON_TRAINER_FAN_CLUB)\b/iu.test(currentMapId)) {
      const route6 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE6\b|route\s*6|south/iu.test(text)
          && !/route\s*5|MAP_ROUTE5|route\s*7|MAP_ROUTE7|route\s*8|MAP_ROUTE8|silph|gym|dojo|fan club|no reachable|cannot/iu.test(text);
      });
      if (route6) return route6;
    }
    if (/MAP_ROUTE6\b|ROUTE\s*6/iu.test(currentLocationText)) {
      const vermilion = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VERMILION_CITY\b|vermilion/iu.test(text)
          && !/route\s*5|MAP_ROUTE5|underground|no reachable|cannot/iu.test(text);
      });
      if (vermilion) return vermilion;
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
    if (/MAP_VERMILION_CITY\b|VERMILION CITY/iu.test(currentLocationText)) {
      const route11 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE11\b|route\s*11|east/iu.test(text)
          && !/route\s*6|MAP_ROUTE6|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
      });
      if (route11) return route11;
    }
    if (/MAP_ROUTE11\b|ROUTE\s*11/iu.test(currentLocationText)) {
      const diglettSouth = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE|diglett/iu.test(text)
          && !/route\s*12|MAP_ROUTE12|vermilion|MAP_VERMILION_CITY|no reachable|cannot/iu.test(text);
      });
      if (diglettSouth) return diglettSouth;
      const east = movementOptionByLabel(enabled, 'Walk east');
      if (east) return east;
    }
    if (/MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE\b/iu.test(currentMapId)) {
      const cave = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_DIGLETTS_CAVE_B1F\b|Digletts Cave B1f/iu.test(text)
          && !/MAP_ROUTE11\b|route\s*11|no reachable|cannot/iu.test(text);
      });
      if (cave) return cave;
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.x === 4 && parsed.y === 6) {
        const north = movementOptionByLabel(enabled, 'Walk north');
        if (north) return north;
      }
      if (parsed.y === 5 && parsed.x !== null && parsed.x < 6) {
        const east = movementOptionByLabel(enabled, 'Walk east');
        if (east) return east;
      }
      if (parsed.x === 6 && parsed.y === 5) {
        const north = movementOptionByLabel(enabled, 'Walk north');
        if (north) return north;
      }
    }
    if (/MAP_DIGLETTS_CAVE_B1F\b/iu.test(currentMapId)) {
      const northEntrance = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_DIGLETTS_CAVE_NORTH_ENTRANCE|north entrance/iu.test(text)
          && !/south entrance|MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE|no reachable|cannot/iu.test(text);
      });
      if (northEntrance) return northEntrance;
    }
    if (/MAP_DIGLETTS_CAVE_NORTH_ENTRANCE\b/iu.test(currentMapId)) {
      const route2 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE2\b|route\s*2/iu.test(text)
          && !/MAP_DIGLETTS_CAVE_B1F|diglett|no reachable|cannot/iu.test(text);
      });
      if (route2) return route2;
    }
    if (/MAP_ROUTE2\b|ROUTE\s*2/iu.test(currentLocationText)) {
      const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(`${option.id}\n${option.label}\n${option.description}`));
      if (useCut) return useCut;
      const route2CutTree = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /Route2[_\s-]*ObjectEvent[_\s-]*(?:1|2|4)|CUT_TREE|cut tree|EventScript_CutTree/iu.test(text)
          && !/Route2[_\s-]*ObjectEvent[_\s-]*3\b/iu.test(text)
          && !/diglett|MAP_DIGLETTS_CAVE|route2 house|MAP_ROUTE2_HOUSE|no reachable|cannot/iu.test(text);
      });
      if (route2CutTree) return route2CutTree;
      const viridian = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_VIRIDIAN_CITY\b|viridian/iu.test(text)
          && !/diglett|MAP_DIGLETTS_CAVE|pewter|MAP_PEWTER_CITY|viridian forest|MAP_VIRIDIAN_FOREST|route2 east building|MAP_ROUTE2_EAST_BUILDING|no reachable|cannot/iu.test(text);
      });
      if (viridian) return viridian;
      const south = movementOptionByLabel(enabled, 'Walk south');
      if (south) return south;
    }
  }
  if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(currentLocationText)
    && snapshotHasBadge(snapshot, 7)) {
    const route21 = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE21_(?:NORTH|SOUTH)\b|route\s*21/iu.test(text)
        && !/MAP_POKEMON_MANSION|pokemon mansion|gym|lab|mart|route\s*20|MAP_ROUTE20|no reachable|cannot/iu.test(text);
    });
    if (route21) return route21;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (/MAP_POKEMON_MANSION_[123]F\b|MAP_POKEMON_MANSION_B1F\b/iu.test(currentMapId)
    && snapshotHasBadge(snapshot, 7)) {
    const exit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_CINNABAR_ISLAND\b|cinnabar|MAP_POKEMON_MANSION_1F\b|Pokemon Mansion 1f/iu.test(text)
        && !/MAP_POKEMON_MANSION_[23]F\b|MAP_POKEMON_MANSION_B1F\b|no reachable|cannot/iu.test(text);
    });
    if (exit) return exit;
  }
  if (/MAP_ROUTE21_(?:NORTH|SOUTH)\b|ROUTE\s*21/iu.test(currentLocationText)
    && snapshotHasBadge(snapshot, 7)) {
    const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
    if (surf) return surf;
    const parsed = parsedPositionFromSummary(snapshot.summary);
    if (/MAP_ROUTE21_NORTH\b/iu.test(currentMapId)
      && parsed.y !== null
      && parsed.y <= 1
      && parsed.x !== null
      && parsed.x > 10) {
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    const pallet = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_PALLET_TOWN\b|pallet|north/iu.test(text)
        && !/cinnabar|MAP_CINNABAR_ISLAND|no reachable|cannot/iu.test(text);
    });
    if (pallet) return pallet;
    if (parsed.y !== null
      && parsed.y <= 1
      && parsed.x !== null
      && parsed.x >= 7
      && parsed.x <= 10) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
    if (parsed.y !== null && parsed.y > 1) {
      const north = movementOptionByLabel(enabled, 'Walk north');
      if (north) return north;
    }
  }
  if (/MAP_PALLET_TOWN\b|PALLET TOWN/iu.test(currentLocationText)
    && snapshotHasBadge(snapshot, 7)) {
    const route1 = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE1\b|route\s*1|north/iu.test(text)
        && !/route\s*21|MAP_ROUTE21|lab|house|no reachable|cannot/iu.test(text);
    });
    if (route1) return route1;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (/MAP_ROUTE1\b|ROUTE\s*1/iu.test(currentLocationText)
    && snapshotHasBadge(snapshot, 7)) {
    const viridian = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_VIRIDIAN_CITY\b|viridian|north/iu.test(text)
        && !/pallet|MAP_PALLET_TOWN|no reachable|cannot/iu.test(text);
    });
    if (viridian) return viridian;
    const north = movementOptionByLabel(enabled, 'Walk north');
    if (north) return north;
  }
  if (/MAP_VIRIDIAN_CITY\b|VIRIDIAN CITY/iu.test(currentLocationText)
    && snapshotHasBadge(snapshot, 7)
    && !snapshotHasBadge(snapshot, 8)) {
    const gym = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_VIRIDIAN_CITY_GYM\b|viridian city gym|viridian gym|map-viridian-city-gym:36:10/iu.test(text)
        && !/pokemon center|mart|house|school|route|MAP_ROUTE|no reachable|cannot/iu.test(text);
    });
    if (gym) return gym;
  }
  if (/MAP_POKEMON_MANSION_1F\b/iu.test(currentMapId)
    && !snapshotHasSecretKey(snapshot)) {
    const secondFloor = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_POKEMON_MANSION_2F\b|Pokemon Mansion 2f|map-pokemon-mansion-2f:10:13/iu.test(text)
        && !/MAP_CINNABAR_ISLAND\b|cinnabar|Use ESCAPE ROPE|no reachable|cannot/iu.test(text);
    });
    if (secondFloor) return secondFloor;
    const statue = !progressionFlags.has('FLAG_POKEMON_MANSION_SWITCH_STATE')
      ? enabled.find((option) => /PokemonMansion[_\s-]*1F[_\s-]*EventScript[_\s-]*Statue|mansion-1f-eventscript-statue|statue/iu.test(semanticOptionText(option)))
      : null;
    if (statue) return statue;
  }
  if (/MAP_CINNABAR_ISLAND_MART\b/iu.test(currentMapId)) {
    if (!snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
      const buy = enabled.find((option) => /^BUY items|buy items/iu.test(semanticOptionText(option)));
      if (buy) return buy;
      const escapeRope = enabled.find((option) => /Buy ESCAPE ROPE|ITEM_ESCAPE_ROPE|escape rope/iu.test(semanticOptionText(option)));
      if (escapeRope) return escapeRope;
      const confirmBuy = enabled.find((option) => /^Buy \d+ ESCAPE ROPE\b|Yes, confirm transaction/iu.test(semanticOptionText(option)));
      if (confirmBuy) return confirmBuy;
      const continueShop = enabled.find((option) => /Continue shop message|thank you|here you are/iu.test(semanticOptionText(option)));
      if (continueShop) return continueShop;
      const clerk = enabled.find((option) => /clerk/iu.test(semanticOptionText(option)) && !/Exit to Cinnabar Island|map-cinnabar-island:3:7|map-cinnabar-island:4:7|map-cinnabar-island:5:7/iu.test(semanticOptionText(option)));
      if (clerk) return clerk;
    }
    const exitMart = enabled.find((option) => /Leave shop|Stop buying|Exit to Cinnabar Island|MAP_CINNABAR_ISLAND\b/iu.test(semanticOptionText(option)));
    if (exitMart) return exitMart;
  }
  if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(currentLocationText)
    && snapshotHasSecretKey(snapshot)
    && !snapshotHasBadge(snapshot, 7)) {
    const gym = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_CINNABAR_ISLAND_GYM\b|cinnabar island gym|cinnabar gym|map-cinnabar-island-gym:20:4/iu.test(text)
        && !/pokemon mansion|MAP_POKEMON_MANSION|lab|mart|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(text);
    });
    if (gym) return gym;
  }
  if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(currentLocationText)
    && !snapshotHasSecretKey(snapshot)
    && !snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
    const mart = enabled.find((option) => /MAP_CINNABAR_ISLAND_MART\b|cinnabar island mart|mart/iu.test(semanticOptionText(option))
      && !/gym|lab|mansion|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (mart) return mart;
  }
  if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(currentLocationText)
    && !snapshotHasSecretKey(snapshot)
    && snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
    const mansion = enabled.find((option) => /MAP_POKEMON_MANSION_1F\b|pokemon mansion/iu.test(semanticOptionText(option))
      && !/gym|lab|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (mansion) return mansion;
  }
  if (/MAP_ROUTE19\b|ROUTE\s*19/iu.test(currentLocationText) && !snapshotHasSecretKey(snapshot)) {
    const fuchsia = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_FUCHSIA_CITY\b|fuchsia|north/iu.test(text)
        && !/route\s*20|MAP_ROUTE20|no reachable|cannot/iu.test(text);
    });
    if (fuchsia) return fuchsia;
    const north = enabled.find((option) => option.label === 'Walk north');
    if (north) return north;
  }
  if (/MAP_ROUTE20\b|ROUTE\s*20/iu.test(currentLocationText) && !snapshotHasSecretKey(snapshot)) {
    const cinnabar = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_CINNABAR_ISLAND\b|cinnabar/iu.test(text)
        && !/seafoam|MAP_SEAFOAM|route\s*19|MAP_ROUTE19|no reachable|cannot/iu.test(text);
    });
    if (cinnabar) return cinnabar;
    const parsed = parsedPositionFromSummary(snapshot.summary);
    const westCinnabarPath = route20WestCinnabarAction(enabled, parsed);
    if (westCinnabarPath) return westCinnabarPath;
    const route19 = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE19\b|route\s*19/iu.test(text)
        && !/seafoam|MAP_SEAFOAM|no reachable|cannot/iu.test(text);
    });
    if (route19) return route19;
    if (parsed.x !== null && parsed.x >= 52) {
      const route19Path = route20EastRoute19Action(enabled, parsed);
      if (route19Path) return route19Path;
    }
    const seafoam = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_SEAFOAM_ISLANDS_1F\b|seafoam islands 1f|map-seafoam-islands-1f:60:8/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (parsed.x === 60 && parsed.y === 8) {
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (seafoam) return seafoam;
    const seafoamPath = route20EastSeafoamAction(enabled, parsed);
    if (seafoamPath) return seafoamPath;
    const west = enabled.find((option) => option.label === 'Walk west');
    if (west) return west;
    const north = enabled.find((option) => option.label === 'Walk north');
    if (north) return north;
    const east = enabled.find((option) => option.label === 'Walk east');
    if (east) return east;
  }
  if (/MAP_SEAFOAM_ISLANDS_1F\b/iu.test(currentLocationText) && !snapshotHasSecretKey(snapshot)) {
    const westSideRoute20Exit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-route20:32:21/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (westSideRoute20Exit) return westSideRoute20Exit;
    const eastSideTransferLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b1f:21:8/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (eastSideTransferLadder) return eastSideTransferLadder;
    const farExitLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b1f:28:19/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (farExitLadder) return farExitLadder;
    const westRoute20Exit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-route20:6:21/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (westRoute20Exit) return westRoute20Exit;
  }
  if (/MAP_SEAFOAM_ISLANDS_B3F\b/iu.test(currentLocationText) && !snapshotHasSecretKey(snapshot)) {
    const b2fFarTransferLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b2f:24:9/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b2fFarTransferLadder) return b2fFarTransferLadder;
    const b4fProgressLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_SEAFOAM_ISLANDS_B4F\b|seafoam islands b4f|map-seafoam-islands-b4f:29:5/iu.test(text)
        && /map-seafoam-islands-b4f:29:5|"x"\s*:\s*29\s*,\s*"y"\s*:\s*5/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b4fProgressLadder) return b4fProgressLadder;
    const b2fFallbackLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b2f:8:14/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b2fFallbackLadder) return b2fFallbackLadder;
  }
  if (/MAP_SEAFOAM_ISLANDS_B2F\b/iu.test(currentLocationText) && !snapshotHasSecretKey(snapshot)) {
    const b3fTransferLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b3f:24:8/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b3fTransferLadder) return b3fTransferLadder;
    const farB1fLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b1f:32:14/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (farB1fLadder) return farB1fLadder;
    const b1fProgressLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b1f:/iu.test(text)
        && !/map-seafoam-islands-b1f:7:4|map-seafoam-islands-b1f:22:7|map-seafoam-islands-b1f:29:8/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b1fProgressLadder) return b1fProgressLadder;
  }
  if (/MAP_SEAFOAM_ISLANDS_B1F\b/iu.test(currentLocationText) && !snapshotHasSecretKey(snapshot)) {
    const farFirstFloorLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-1f:28:19/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (farFirstFloorLadder) return farFirstFloorLadder;
    const b2fTransferLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b2f:23:8/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b2fTransferLadder) return b2fTransferLadder;
    const firstFloorExit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-1f:10:6/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (firstFloorExit) return firstFloorExit;
    const b2fProgressLadder = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /map-seafoam-islands-b2f:28:8/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    if (b2fProgressLadder) return b2fProgressLadder;
  }
  if (!snapshotHasSurfHm(snapshot) && /FUCHSIA CITY/iu.test(snapshot.summary)) {
    const parsed = parsedPositionFromSummary(snapshot.summary);
    const center = enabled.find((option) => /MAP_SAFARI_ZONE_CENTER|safari zone center/iu.test(semanticOptionText(option))
      && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (center && parsed.y !== null && parsed.y <= 3) return center;
  }
  if (!snapshotHasSurfHm(snapshot) && /MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE\b/iu.test(currentLocationText)) {
    const enterSafariChoice = enabledOptionMatching(enabled, /choose\s+yes|\byes\b|play|500|safari game/iu);
    if (enterSafariChoice) return enterSafariChoice;
    const center = enabled.find((option) => /MAP_SAFARI_ZONE_CENTER|safari zone center/iu.test(semanticOptionText(option))
      && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (center) return center;
    const parsed = parsedPositionFromSummary(snapshot.summary);
    if (parsed.y !== null && parsed.y > 3) {
      const north = enabled.find((option) => option.label === 'Walk north');
      if (north) return north;
    }
  }
  if (hasSoulBadge && !snapshotHasBadge(snapshot, 7) && !snapshotHasSurfHm(snapshot)) {
    if (/MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE\b/iu.test(currentLocationText)) {
      const enterSafariChoice = enabledOptionMatching(enabled, /choose\s+yes|\byes\b|play|500|safari game/iu);
      if (enterSafariChoice) return enterSafariChoice;
      const center = enabled.find((option) => /MAP_SAFARI_ZONE_CENTER|safari zone center/iu.test(semanticOptionText(option))
        && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(semanticOptionText(option)));
      if (center) return center;
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.y !== null && parsed.y > 3) {
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(currentLocationText)
      && !/MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE\b/iu.test(currentLocationText)) {
      const safariEntrance = enabled.find((option) => /MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE|safari zone entrance|safari/iu.test(semanticOptionText(option))
        && !/route\s*19|MAP_ROUTE19|route\s*15|MAP_ROUTE15|route\s*18|MAP_ROUTE18|gym|mart|house|pokemon center|no reachable|cannot/iu.test(semanticOptionText(option)));
      if (safariEntrance) return safariEntrance;
    }
  }
  if (/MAP_SILPH_CO_ELEVATOR\b/iu.test(currentMapId) || hasSilphElevatorFloorSelect(enabled)) {
    if (/Which floor do you want\?/iu.test(snapshot.summary)) {
      const laprasFloor = needsLaprasForSurf ? enabledOptionMatching(enabled, laprasElevatorFloorPattern) : null;
      if (laprasFloor) return laprasFloor;
      const cardKeyFloor = !hasCardKey ? enabledOptionMatching(enabled, /5F|fifth|floor\s*5/iu) : null;
      if (cardKeyFloor) return cardKeyFloor;
      const bossWarpFloor = needsSilphBossWarpRoute ? enabledOptionMatching(enabled, /3F|third|floor\s*3/iu) : null;
      if (bossWarpFloor) return bossWarpFloor;
      const exitFloor = silphCoCleared ? enabledOptionMatching(enabled, /(?:^|[^\d])1F\b|first|floor\s*1\b/iu) : null;
      if (exitFloor) return exitFloor;
      const eleventh = enabledOptionMatching(enabled, /11F|eleventh|floor\s*11/iu);
      if (eleventh) return eleventh;
    }
    const desiredDynamicWarpMapId = needsLaprasForSurf
      ? laprasElevatorDestinationMapId
      : !hasCardKey
      ? 'MAP_SILPH_CO_5F'
      : needsSilphBossWarpRoute
      ? 'MAP_SILPH_CO_3F'
      : silphCoCleared
      ? 'MAP_SILPH_CO_1F'
      : 'MAP_SILPH_CO_11F';
    const dynamicWarpMapId = `${snapshot.debug?.internal?.dynamicWarpMapId ?? ''}`;
    const elevatorControl = enabledOptionMatching(enabled, /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu);
    if (elevatorControl && !needsLaprasForSurf && hasCardKey && !silphCoCleared && dynamicWarpMapId !== 'MAP_SILPH_CO_3F') return elevatorControl;
    if (elevatorControl && dynamicWarpMapId !== desiredDynamicWarpMapId) return elevatorControl;
    if (/^MAP_SILPH_CO_/iu.test(dynamicWarpMapId)) {
      const elevatorExit = enabledOptionMatching(enabled, /navigate:warp:map-dynamic|Exit to Dynamic/iu);
      if (elevatorExit) return elevatorExit;
    }
    if (elevatorControl) return elevatorControl;
    const localMove = enabled.find((option) => option.category === 'movement');
    if (localMove) return localMove;
  }
  if (snapshot.mode === 'battle') {
    if (/^Safari battle:/iu.test(snapshot.summary)) {
      const run = enabled.find((option) => /^try to flee$/iu.test(option.label))
        ?? enabled.find((option) => /(?:^|:)flee\b|run/iu.test(`${option.id}\n${option.label}\n${option.action?.type ?? ''}`));
      if (run) return run;
    }
    if (/^wild battle:/iu.test(snapshot.summary)) {
      if (context.earthBadgeEarned && !context.indigoPlateauHealed) {
        const flee = enabled.find((option) => /^try to flee$/iu.test(option.label))
          ?? enabled.find((option) => /(?:^|:)flee\b|run/iu.test(`${option.id}\n${option.label}\n${option.action?.type ?? ''}`));
        if (flee) return flee;
      }
      if (context.lateGameGrinding) {
        const openFight = enabled.find((option) => /^fight\b/iu.test(option.label)
          || /(?:^|:)fight\b/iu.test(`${option.id}\n${option.action?.target ?? ''}`));
        if (openFight && !enabled.some((option) => /^use\s+/iu.test(option.label))) return openFight;
        const moveAction = chooseBattleMoveAction(enabled, snapshot.summary);
        if (moveAction) return moveAction;
        const continueBattle = enabled.find((option) => /continue/iu.test(option.label));
        if (continueBattle) return continueBattle;
      }
      const flee = enabled.find((option) => /^try to flee$/iu.test(option.label));
      if (flee) return flee;
    }
    const optionalSwitchPrompt = enabled.some((option) => /switch pok[eé]mon before opponent sends out/iu.test(`${option.label}\n${option.description}`));
    if (optionalSwitchPrompt && /trainer battle:\s+CHARMELEON\s+faces\s+STARMIE\b/iu.test(snapshot.summary)) {
      const acceptSwitch = enabled.find((option) => /switch pok[eé]mon before opponent sends out|choose\s+yes|\byes\b/iu.test(`${option.label}\n${option.description}`));
      if (acceptSwitch) return acceptSwitch;
    }
    const declineOptionalSwitch = enabled.find((option) => /(?:keep battling|do not switch|don't switch|choose\s+no|\bno\b)/iu.test(`${option.label}\n${option.description}`));
    if (declineOptionalSwitch && optionalSwitchPrompt) {
      return declineOptionalSwitch;
    }
    if (/trainer battle:\s+CHARMELEON\s+faces\s+STARMIE\b/iu.test(snapshot.summary)) {
      const pidgeySwitch = enabled.find((option) => /^switch to pidgey\b/iu.test(option.label));
      if (pidgeySwitch) return pidgeySwitch;
    }
    if (/trainer battle:\s+PIDGEY\s+faces\s+STARMIE\b/iu.test(snapshot.summary)) {
      const charmeleonSwitch = enabled.find((option) => /^switch to charmeleon\b/iu.test(option.label));
      if (charmeleonSwitch) return charmeleonSwitch;
      const sandAttack = enabled.find((option) => /^use\s+SAND-ATTACK\b/iu.test(option.label));
      if (sandAttack) return sandAttack;
    }
    if (/trainer battle:\s+CHARMELEON\s+faces\s+STARMIE\b/iu.test(snapshot.summary)) {
      const smokescreen = enabled.find((option) => /^use\s+SMOKESCREEN\b/iu.test(option.label));
      if (smokescreen && context.mistyStarmieSmokescreensUsed < 6) {
        context.mistyStarmieSmokescreensUsed += 1;
        return smokescreen;
      }
    } else if (/trainer battle:\s+CHARMELEON\s+faces\s+STARYU\b/iu.test(snapshot.summary)) {
      context.mistyStarmieSmokescreensUsed = 0;
    }
    if (/trainer battle:\s+CHARIZARD\s+faces\s+(?:GROWLITHE|ARCANINE|VULPIX|NINETALES|PONYTA|RAPIDASH|MAGMAR|FLAREON|MOLTRES)\b/iu.test(snapshot.summary)) {
      const laprasSwitch = enabled.find((option) => /^switch to lapras\b/iu.test(option.label))
        ?? enabled.find((option) => /^switch to /iu.test(option.label) && /lapras/iu.test(`${option.id}\n${option.description}\n${option.action?.target ?? ''}`));
      if (laprasSwitch) return laprasSwitch;
      const openParty = enabled.find((option) => /open pok[eé]mon party|pok[eé]mon party|pokemon party|battle:2:pokemon|:pokemon\b/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.type ?? ''}\n${option.action?.target ?? ''}`));
      if (openParty) return openParty;
    }
    if (GHOST_BATTLE_SUMMARY_PATTERN.test(snapshot.summary)) {
      const partySwitch = enabled.find((option) => /^switch to pidgey\b/iu.test(option.label))
        ?? enabled.find((option) => /^switch to /iu.test(option.label) && /pidgey/iu.test(`${option.id}\n${option.description}\n${option.action?.target ?? ''}`));
      if (partySwitch) return partySwitch;
      if (/trainer battle:\s+CHARIZARD\s+faces/iu.test(snapshot.summary) && !context.lavenderPokemonCenterHealed) {
        const hasGhostEffectiveMove = enabled.some((option) => /^use\s+/iu.test(option.label) && GHOST_EFFECTIVE_MOVE_PATTERN.test(option.label));
        const openParty = enabled.find((option) => /open pok[eé]mon party|pok[eé]mon party|pokemon party|battle:2:pokemon|:pokemon\b/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.type ?? ''}\n${option.action?.target ?? ''}`));
        if (!hasGhostEffectiveMove && openParty) return openParty;
      }
    }
    const eliteFourFullRestoreAction = maybeChooseEliteFourFullRestoreAction(enabled, snapshot, context);
    if (eliteFourFullRestoreAction) return eliteFourFullRestoreAction;
    const eliteFourReviveAction = maybeChooseEliteFourReviveAction(enabled, snapshot, context);
    if (eliteFourReviveAction) return eliteFourReviveAction;
    const loreleiSlowbroSwitchAction = maybeChooseLoreleiSlowbroSwitchAction(enabled, snapshot.summary, context, snapshot);
    if (loreleiSlowbroSwitchAction) return loreleiSlowbroSwitchAction;
    const championRhydonCharizardFullRestoreAction = maybeChooseChampionRhydonCharizardFullRestoreAction(enabled, snapshot, context);
    if (championRhydonCharizardFullRestoreAction) return championRhydonCharizardFullRestoreAction;
    const championRhydonLaprasMoveAction = maybeChooseChampionRhydonLaprasMoveAction(enabled, snapshot.summary, context);
    if (championRhydonLaprasMoveAction) return championRhydonLaprasMoveAction;
    const championRhydonReviveAction = maybeChooseChampionRhydonReviveAction(enabled, snapshot.options, snapshot, context);
    if (championRhydonReviveAction) return championRhydonReviveAction;
    const championRhydonSwitchAction = maybeChooseChampionRhydonSwitchAction(enabled, snapshot.summary, context, snapshot);
    if (championRhydonSwitchAction) return championRhydonSwitchAction;
    const championRhydonCharizardPlanPartyCancelAction = maybeChooseChampionRhydonCharizardPlanPartyCancelAction(enabled, snapshot.summary, context, snapshot);
    if (championRhydonCharizardPlanPartyCancelAction) return championRhydonCharizardPlanPartyCancelAction;
    const championRhydonFullRestoreAction = maybeChooseChampionRhydonFullRestoreAction(enabled, snapshot.options, snapshot, context);
    if (championRhydonFullRestoreAction) return championRhydonFullRestoreAction;
    const openFight = enabled.find((option) => /^fight\b/iu.test(option.label)
      || /(?:^|:)fight\b/iu.test(`${option.id}\n${option.action?.target ?? ''}`));
    if (openFight && !enabled.some((option) => /^use\s+/iu.test(option.label))) return openFight;
    const moveAction = maybeChooseChampionRhydonMoveAction(enabled, snapshot.summary, context, snapshot)
      ?? maybeChooseLoreleiBattleMoveAction(enabled, snapshot.summary, context)
      ?? chooseBattleMoveAction(enabled, snapshot.summary);
    if (moveAction) return moveAction;
    const battleAction = enabled.find((option) => /continue/iu.test(option.label))
      ?? openFight
      ?? preferredBattleSwitchOption(enabled, snapshot.summary)
      ?? enabled.find((option) => !/^review active /iu.test(option.label));
    if (battleAction) return battleAction;
  }
  if (/nickname/iu.test(snapshot.summary)) {
    const declineNickname = enabled.find((option) => /choose\s+no|\bno\b/iu.test(`${option.label}\n${option.description}`));
    if (declineNickname) return declineNickname;
  }
  if (snapshot.mode === 'overworld' && /S\.S\.\s*ANNE/iu.test(snapshot.summary)) {
    const shipExitProgress = shipNavigationOption(enabled, [
      /MAP_SSANNE_EXTERIOR|map-ssanne-exterior|Ssanne Exterior/iu,
      /MAP_VERMILION_CITY\b|map-vermilion-city|vermilion-city/iu,
      /MAP_SSANNE_1F_CORRIDOR|map-ssanne-1f-corridor|ssanne-1f-corridor/iu,
      /MAP_SSANNE_2F_CORRIDOR|map-ssanne-2f-corridor|ssanne-2f-corridor/iu
    ]);
    if (shipExitProgress) return shipExitProgress;
  }
  if (/PEWTER CITY, facing \w+ at 20,\s*39\./iu.test(snapshot.summary) || context.boulderBadgeEarned && /PEWTER CITY/iu.test(snapshot.summary)) {
    const route3 = enabledOptionMatching(enabled, /route\s*3|MAP_ROUTE3/iu);
    if (route3) return route3;
  }
  if (context.recoveryNeeded) {
    const tile = /facing\s+(\w+)\s+at\s+(\d+),\s*(\d+)\./iu.exec(snapshot.summary);
    const facing = tile?.[1]?.toLowerCase() ?? null;
    const y = tile ? Number.parseInt(tile[3], 10) : null;
    if (facing === 'up' && y !== null && y >= 3 && enabledOptionMatching(enabled, /LOCALID[_\s-]*(?:PEWTER|ROUTE4|CERULEAN|VERMILION|CELADON|FUCHSIA|SAFFRON|CINNABAR|VIRIDIAN)[_\s-]*NURSE/iu)) {
      const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
      if (interact) return interact;
    }
    if (y !== null && y > 3 && enabledOptionMatching(enabled, /LOCALID[_\s-]*(?:PEWTER|ROUTE4|CERULEAN|VERMILION|CELADON|FUCHSIA|SAFFRON|CINNABAR|VIRIDIAN)[_\s-]*NURSE/iu)) {
      const north = enabled.find((option) => option.label === 'Walk north');
      if (north) return north;
    }
    if (y !== null && y <= 3 && enabledOptionMatching(enabled, /LOCALID[_\s-]*(?:PEWTER|ROUTE4|CERULEAN|VERMILION|CELADON|FUCHSIA|SAFFRON|CINNABAR|VIRIDIAN)[_\s-]*NURSE/iu)) {
      const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
      if (interact) return interact;
    }
    const nurse = enabledOptionMatching(enabled, /nurse|LOCALID[_\s-]*(?:PEWTER|ROUTE4|CERULEAN|VERMILION|CELADON|FUCHSIA|SAFFRON|CINNABAR|VIRIDIAN)[_\s-]*NURSE/iu);
    if (nurse) return nurse;
  }
  {
    const mapId = mapIdFromSnapshot(snapshot);
    const mapText = `${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
    const hasSoulBadgeProof = hasSoulBadge || /FLAG_BADGE05_GET|Soul Badge/iu.test(snapshotSearchText(snapshot));
    if (/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(mapText)) {
      if (!hasSoulBadgeProof && !context.fuchsiaPokemonCenterHealed) {
        const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*FUCHSIA[_\s-]*NURSE/iu);
        if (nurse) return nurse;
      }
      const exitCenter = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (exitCenter) return exitCenter;
    }
  }
  {
    const mapId = mapIdFromSnapshot(snapshot);
    const mapText = `${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
    if (snapshotNeedsSilphLapras(snapshot)
      && /MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(mapText)
      && !/MAP_FUCHSIA_CITY_(?:POKEMON_CENTER_1F|SAFARI_ZONE_ENTRANCE)\b/iu.test(mapText)) {
      const route15 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15\b|route\s*15/iu.test(text)
          && !/route\s*19|MAP_ROUTE19|route\s*18|MAP_ROUTE18|gym|mart|house|safari|pokemon center|no reachable|cannot/iu.test(text);
      });
      if (route15) return route15;
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.x !== null && parsed.x < 47) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (parsed.y !== null && parsed.y > 32) {
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
    }
  }
  if (!hasSoulBadge) {
    const mapId = mapIdFromSnapshot(snapshot);
    const fuchsiaMapText = `${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
    if (/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(fuchsiaMapText)) {
      if (!context.fuchsiaPokemonCenterHealed) {
        const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*FUCHSIA[_\s-]*NURSE/iu);
        if (nurse) return nurse;
      }
      const exitCenter = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (exitCenter) return exitCenter;
    }
    if (/MAP_FUCHSIA_CITY_GYM\b/iu.test(fuchsiaMapText)) {
      const koga = enabledOptionMatching(enabled, /koga|FuchsiaCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Koga/iu);
      if (koga) return koga;
      const trainer = enabledOptionMatching(enabled, /FuchsiaCity[_\s-]*Gym[_\s-]*ObjectEvent|gym trainer|juggler|tamer/iu);
      if (trainer) return trainer;
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapId}\n${snapshot.summary}`)
      && !/MAP_FUCHSIA_CITY_(?:POKEMON_CENTER_1F|GYM)\b/iu.test(fuchsiaMapText)) {
      if (!context.fuchsiaPokemonCenterHealed) {
        const center = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY_POKEMON_CENTER_1F|pokemon center|pok[eé]mon center/iu);
        if (center) return center;
      }
      const gym = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY_GYM\b|fuchsia city gym|koga/iu);
      if (gym) return gym;
    }
  }
  if (hasSoulBadge && snapshotHasBadge(snapshot, 6) && /MAP_SAFFRON_CITY_GYM\b/iu.test(mapIdFromSnapshot(snapshot))) {
    const gymWarpAt = (x, y) => enabled.find((option) => {
      const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
      return new RegExp(`map-saffron-city-gym:${x}:${y}`, 'iu').test(option.id)
        && /MAP_SAFFRON_CITY_GYM|saffron city gym/iu.test(text)
        && !/no reachable|cannot/iu.test(text);
    });
    const parsed = parsedPositionFromSummary(snapshot.summary);
    const saffronExit = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu.test(text)
        && !/MAP_SAFFRON_CITY_GYM|gym|no reachable|cannot/iu.test(text);
    });
    if (saffronExit) return saffronExit;
    const exitWarp = parsed.x === 18 && parsed.y === 15
      ? gymWarpAt(18, 15)
      : parsed.x === 0 && parsed.y === 7
      ? gymWarpAt(8, 7)
      : parsed.x === 3 && parsed.y === 15
      ? gymWarpAt(0, 12)
      : (parsed.x === 26 || parsed.x === 25) && parsed.y === 15
      ? gymWarpAt(28, 12)
      : parsed.x === 28 && parsed.y === 20
      ? gymWarpAt(20, 23)
      : parsed.x === 18 && parsed.y === 23
      ? enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu)
      : parsed.x !== null && parsed.y !== null && parsed.x >= 13 && parsed.x <= 15 && parsed.y === 23
      ? enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu)
      : null;
    if (exitWarp) return exitWarp;
  }
  if (hasSoulBadge && snapshotHasBadge(snapshot, 6) && !snapshotHasBadge(snapshot, 7)) {
    const mapId = mapIdFromSnapshot(snapshot);
    const hasSurfHm = snapshotHasSurfHm(snapshot);
    const hasSurfMove = context.surfTaughtForCinnabar || snapshotHasSurfMove(snapshot);
    const needsSilphLapras = snapshotNeedsSilphLapras(snapshot);
    if (hasSurfHm && !hasSurfMove) {
      const teachSurf = enabledOptionMatching(enabled, /teach.*surf|teach-hm03-surf|HM03/iu);
      if (teachSurf) return teachSurf;
    }
    if (needsSilphLapras && /MAP_SAFFRON_CITY_POKEMON_CENTER_1F\b/iu.test(mapId)) {
      if (!context.saffronPokemonCenterHealed) {
        const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*SAFFRON[_\s-]*NURSE/iu);
        if (nurse) return nurse;
      }
      const exitCenter = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu.test(text)
          && !/POKEMON_CENTER_2F|2F|nurse|no reachable|cannot/iu.test(text);
      });
      if (exitCenter) return exitCenter;
    }
    if (needsSilphLapras && /MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (!context.saffronPokemonCenterHealed) {
        const center = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SAFFRON_CITY_POKEMON_CENTER_1F\b|pok[eé]mon center|pokemon center/iu.test(text)
            && !/2F|gym|silph|mart|fan club|dojo|house|no reachable|cannot/iu.test(text);
        });
        if (center) return center;
      }
      const silph = enabledOptionMatching(enabled, /MAP_SILPH_CO_1F\b|silph co\.?|silph/iu);
      if (silph) return silph;
    }
    if (needsSilphLapras && /MAP_SILPH_CO_1F\b/iu.test(mapId)) {
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
    }
    if (needsSilphLapras && /MAP_SILPH_CO_ELEVATOR\b/iu.test(mapId)) {
      const laprasFloor = !hasCardKey
        ? enabledOptionMatching(enabled, /5F|fifth|floor\s*5|SilphCo[_\s-]*5F|MAP_SILPH_CO_5F/iu)
        : enabledOptionMatching(enabled, /3F|third|floor\s*3|SilphCo[_\s-]*3F|MAP_SILPH_CO_3F/iu);
      if (laprasFloor) return laprasFloor;
      const floorSelect = enabledOptionMatching(enabled, /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu);
      if (floorSelect) return floorSelect;
    }
    if (needsSilphLapras && /MAP_SILPH_CO_3F\b/iu.test(mapId)) {
      const warp7f = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_7F\b|silph\s*co\.?\s*7f|7F/iu.test(text)
          && !/MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
      });
      if (warp7f) return warp7f;
    }
    if (needsSilphLapras && /MAP_SILPH_CO_7F\b/iu.test(mapId)) {
      const rival = enabledOptionMatching(enabled, /Joshua|rival|SilphCo[_\s-]*7F[_\s-]*ObjectEvent[_\s-]*Joshua/iu);
      if (rival) return rival;
      const lapras = enabledOptionMatching(enabled, /Lapras|SilphCo[_\s-]*7F[_\s-]*ObjectEvent[_\s-]*(?:LaprasGuy|WorkerM2)|LOCALID[_\s-]*SILPH[_\s-]*CO[_\s-]*7F[_\s-]*WORKER[_\s-]*M2|gift/iu);
      if (lapras) return lapras;
      if (!debugProgressionFlags(snapshot).has('FLAG_SILPH_7F_DOOR_1')) {
        const door1 = enabledOptionMatching(enabled, /SilphCo[_\s-]*7F[_\s-]*EventScript[_\s-]*Door1|silphco-7f-eventscript-door1|Door1/iu);
        if (door1) return door1;
      }
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
    }
    const routeViaPalletToCinnabar = !needsSilphLapras && hasSurfMove;
    if (routeViaPalletToCinnabar) {
      if (/MAP_(?:FUCHSIA_CITY|LAVENDER_TOWN|SAFFRON_CITY|VERMILION_CITY|VIRIDIAN_CITY|PALLET_TOWN)_(?!GYM\b)/iu.test(mapId)) {
        const exitInterior = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /exit to|MAP_(?:FUCHSIA_CITY|LAVENDER_TOWN|SAFFRON_CITY|VERMILION_CITY|VIRIDIAN_CITY|PALLET_TOWN|ROUTE2|ROUTE11)\b/iu.test(text)
            && !/gym|no reachable|cannot/iu.test(text);
        });
        if (exitInterior) return exitInterior;
      }
      if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route15 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15\b|route\s*15/iu.test(text)
            && !/route\s*19|MAP_ROUTE19|route\s*18|MAP_ROUTE18|gym|mart|house|safari|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route15) return route15;
      }
      if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(mapId)) {
        const route15Exit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15\b|route\s*15/iu.test(text)
            && /map-route15:11:[67]\b|"x"\s*:\s*11\s*,\s*"y"\s*:\s*[67]/iu.test(text)
            && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(text);
        });
        if (route15Exit) return route15Exit;
      }
      if (/MAP_ROUTE15\b|ROUTE\s*15/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route14 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE14\b|route\s*14/iu.test(text)
            && !/fuchsia|MAP_FUCHSIA_CITY|west entrance|MAP_ROUTE15_WEST_ENTRANCE|no reachable|cannot/iu.test(text);
        });
        if (route14) return route14;
        const westEntrance = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance/iu.test(text)
            && /map-route15-west-entrance-1f:9:11|"x"\s*:\s*9\s*,\s*"y"\s*:\s*11/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (westEntrance) return westEntrance;
        const east = movementOptionByLabel(enabled, 'Walk east');
        if (east) return east;
      }
      if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route13 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE13\b|route\s*13/iu.test(text)
            && !/route\s*15|MAP_ROUTE15|no reachable|cannot/iu.test(text);
        });
        if (route13) return route13;
        const east = movementOptionByLabel(enabled, 'Walk east');
        if (east) return east;
      }
      if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route12 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE12\b|route\s*12/iu.test(text)
            && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
        });
        if (route12) return route12;
        const west = movementOptionByLabel(enabled, 'Walk west');
        if (west) return west;
        const north = movementOptionByLabel(enabled, 'Walk north');
        if (north) return north;
      }
      if (/MAP_ROUTE12_NORTH_ENTRANCE_1F\b/iu.test(mapId)) {
        const lavenderExit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_LAVENDER_TOWN\b|lavender/iu.test(text)
            && !/MAP_ROUTE12\b|route\s*12|no reachable|cannot/iu.test(text);
        });
        if (lavenderExit) return lavenderExit;
      }
      if (/MAP_ROUTE12\b|ROUTE\s*12/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const lavender = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_LAVENDER_TOWN\b|lavender|MAP_ROUTE12_NORTH_ENTRANCE_1F|north entrance/iu.test(text)
            && !/route\s*13|MAP_ROUTE13|no reachable|cannot/iu.test(text);
        });
        if (lavender) return lavender;
        const north = movementOptionByLabel(enabled, 'Walk north');
        if (north) return north;
      }
      if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route8 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE8\b|route\s*8|west/iu.test(text)
            && !/pokemon tower|MAP_POKEMON_TOWER|route\s*12|MAP_ROUTE12|no reachable|cannot/iu.test(text);
        });
        if (route8) return route8;
      }
      if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const saffron = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE8_WEST_ENTRANCE|MAP_SAFFRON_CITY|saffron|west entrance/iu.test(text)
            && !/lavender|MAP_LAVENDER_TOWN|celadon|MAP_CELADON_CITY|no reachable|cannot/iu.test(text);
        });
        if (saffron) return saffron;
        const west = movementOptionByLabel(enabled, 'Walk west');
        if (west) return west;
      }
      if (/MAP_ROUTE8_WEST_ENTRANCE\b/iu.test(mapId)) {
        const saffronExit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SAFFRON_CITY\b|saffron/iu.test(text)
            && !/MAP_ROUTE8\b|route\s*8|no reachable|cannot/iu.test(text);
        });
        if (saffronExit) return saffronExit;
      }
      if (/MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(`${mapId}\n${snapshot.summary}`)
        && !/MAP_SAFFRON_CITY_(?:GYM|POKEMON_TRAINER_FAN_CLUB)\b/iu.test(mapId)) {
        const route6 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE6\b|route\s*6|south/iu.test(text)
            && !/route\s*5|MAP_ROUTE5|route\s*7|MAP_ROUTE7|route\s*8|MAP_ROUTE8|silph|gym|dojo|fan club|no reachable|cannot/iu.test(text);
        });
        if (route6) return route6;
      }
      if (/MAP_ROUTE6\b|ROUTE\s*6/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const vermilion = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_VERMILION_CITY\b|vermilion/iu.test(text)
            && !/route\s*5|MAP_ROUTE5|underground|no reachable|cannot/iu.test(text);
        });
        if (vermilion) return vermilion;
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (/MAP_VERMILION_CITY\b|VERMILION CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route11 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE11\b|route\s*11|east/iu.test(text)
            && !/route\s*6|MAP_ROUTE6|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route11) return route11;
      }
      if (/MAP_ROUTE11\b|ROUTE\s*11/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const diglettSouth = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE|diglett/iu.test(text)
            && !/route\s*12|MAP_ROUTE12|vermilion|MAP_VERMILION_CITY|no reachable|cannot/iu.test(text);
        });
        if (diglettSouth) return diglettSouth;
        const east = movementOptionByLabel(enabled, 'Walk east');
        if (east) return east;
      }
      if (/MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE\b/iu.test(mapId)) {
        const cave = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_DIGLETTS_CAVE_B1F\b|Digletts Cave B1f/iu.test(text)
            && !/MAP_ROUTE11\b|route\s*11|no reachable|cannot/iu.test(text);
        });
        if (cave) return cave;
        const parsed = parsedPositionFromSummary(snapshot.summary);
        if (parsed.x === 4 && parsed.y === 6) {
          const north = movementOptionByLabel(enabled, 'Walk north');
          if (north) return north;
        }
        if (parsed.y === 5 && parsed.x !== null && parsed.x < 6) {
          const east = movementOptionByLabel(enabled, 'Walk east');
          if (east) return east;
        }
        if (parsed.x === 6 && parsed.y === 5) {
          const north = movementOptionByLabel(enabled, 'Walk north');
          if (north) return north;
        }
      }
      if (/MAP_DIGLETTS_CAVE_B1F\b/iu.test(mapId)) {
        const northEntrance = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_DIGLETTS_CAVE_NORTH_ENTRANCE|north entrance/iu.test(text)
            && !/south entrance|MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE|no reachable|cannot/iu.test(text);
        });
        if (northEntrance) return northEntrance;
      }
      if (/MAP_DIGLETTS_CAVE_NORTH_ENTRANCE\b/iu.test(mapId)) {
        const route2 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE2\b|route\s*2/iu.test(text)
            && !/MAP_DIGLETTS_CAVE_B1F|diglett|no reachable|cannot/iu.test(text);
        });
        if (route2) return route2;
      }
      if (/MAP_ROUTE2\b|ROUTE\s*2/iu.test(`${mapId}\n${snapshot.summary}`)) {
        if (snapshotHasCutHm(snapshot) && !snapshotHasCutMove(snapshot)) {
          const teachCut = enabledOptionMatching(enabled, /teach.*cut|teach-hm01-cut|HM01/iu);
          if (teachCut) return teachCut;
        }
        const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(`${option.id}\n${option.label}\n${option.description}`));
        if (useCut) return useCut;
        const route2CutTree = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /Route2[_\s-]*ObjectEvent[_\s-]*(?:1|2|4)|CUT_TREE|cut tree|EventScript_CutTree/iu.test(text)
            && !/Route2[_\s-]*ObjectEvent[_\s-]*3\b/iu.test(text)
            && !/diglett|MAP_DIGLETTS_CAVE|route2 house|MAP_ROUTE2_HOUSE|no reachable|cannot/iu.test(text);
        });
        if (route2CutTree) return route2CutTree;
        const viridian = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_VIRIDIAN_CITY\b|viridian/iu.test(text)
            && !/diglett|MAP_DIGLETTS_CAVE|pewter|MAP_PEWTER_CITY|viridian forest|MAP_VIRIDIAN_FOREST|route2 east building|MAP_ROUTE2_EAST_BUILDING|no reachable|cannot/iu.test(text);
        });
        if (viridian) return viridian;
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (/MAP_VIRIDIAN_CITY\b|VIRIDIAN CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route1 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE1\b|route\s*1|south/iu.test(text)
            && !/route\s*2|MAP_ROUTE2|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route1) return route1;
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (/MAP_ROUTE1\b|ROUTE\s*1/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const pallet = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_PALLET_TOWN\b|pallet|south/iu.test(text)
            && !/viridian|MAP_VIRIDIAN_CITY|no reachable|cannot/iu.test(text);
        });
        if (pallet) return pallet;
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (/MAP_PALLET_TOWN\b|PALLET TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
        if (surf) return surf;
        if (parsed.x !== null && parsed.y !== null) {
          if (parsed.y < 16) {
            const south = movementOptionByLabel(enabled, 'Walk south');
            if (south) return south;
          }
          if (parsed.y >= 16 && parsed.x > 10) {
            const west = movementOptionByLabel(enabled, 'Walk west');
            if (west) return west;
          }
          if (parsed.y >= 16 && parsed.x < 7) {
            const east = movementOptionByLabel(enabled, 'Walk east');
            if (east) return east;
          }
          if (parsed.y === 16 && parsed.x >= 7 && parsed.x <= 10) {
            const south = movementOptionByLabel(enabled, 'Walk south');
            if (south) return south;
          }
        }
        const route21 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE21_NORTH\b|route\s*21/iu.test(text)
            && !/route\s*1|MAP_ROUTE1|lab|house|sign|npc|LOCALID|no reachable|cannot/iu.test(text);
        });
        if (route21) return route21;
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (/MAP_ROUTE21_(?:NORTH|SOUTH)\b|ROUTE\s*21/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
        if (surf) return surf;
        const cinnabar = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_CINNABAR_ISLAND\b|cinnabar/iu.test(text)
            && !/pallet|MAP_PALLET_TOWN|no reachable|cannot/iu.test(text);
        });
        if (cinnabar) return cinnabar;
        const south = movementOptionByLabel(enabled, 'Walk south');
        if (south) return south;
      }
      if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(`${mapId}\n${snapshot.summary}`)) {
        if (!snapshotHasSecretKey(snapshot)) {
          if (!snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
            const mart = enabled.find((option) => {
              const text = semanticOptionText(option);
              return /MAP_CINNABAR_ISLAND_MART\b|cinnabar island mart|mart/iu.test(text)
                && !/gym|lab|mansion|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(text);
            });
            if (mart) return mart;
          }
          const mansion = enabled.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_POKEMON_MANSION_1F\b|pokemon mansion/iu.test(text)
              && !/gym|lab|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(text);
          });
          if (mansion) return mansion;
        }
      }
      if (/MAP_CINNABAR_ISLAND_MART\b/iu.test(mapId)) {
        if (!snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
          const buy = enabledOptionMatching(enabled, /^BUY items|buy items/iu);
          if (buy) return buy;
          const escapeRope = enabledOptionMatching(enabled, /Buy ESCAPE ROPE|ITEM_ESCAPE_ROPE|escape rope/iu);
          if (escapeRope) return escapeRope;
          const confirmBuy = enabledOptionMatching(enabled, /^Buy \d+ ESCAPE ROPE\b|Yes, confirm transaction/iu);
          if (confirmBuy) return confirmBuy;
          const continueShop = enabledOptionMatching(enabled, /Continue shop message|thank you|here you are/iu);
          if (continueShop) return continueShop;
          const clerk = enabledOptionMatching(enabled, /mart[-_ ]objectevent[-_ ]clerk|mart.*clerk|shop clerk|LOCALID.*CLERK|Go to .*Clerk/iu);
          if (clerk) return clerk;
        }
        const exitMart = enabledOptionMatching(enabled, /Leave shop|Stop buying|Exit to Cinnabar Island|MAP_CINNABAR_ISLAND\b/iu);
        if (exitMart) return exitMart;
      }
      if (/MAP_POKEMON_MANSION_3F\b/iu.test(mapId)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        if (!snapshotHasSecretKey(snapshot)
          && parsed.x === 8 && parsed.y === 3
          && !progressionFlags.has('FLAG_POKEMON_MANSION_SWITCH_STATE')) {
          const statue = enabledOptionMatching(enabled, /PokemonMansion[_\s-]*3F[_\s-]*EventScript[_\s-]*Statue|mansion-3f-eventscript-statue|statue/iu);
          if (statue) return statue;
        }
        if (!context.pokemonMansionSwitchPressed && !progressionFlags.has('FLAG_POKEMON_MANSION_SWITCH_STATE')) {
          const statue = enabledOptionMatching(enabled, /PokemonMansion[_\s-]*3F[_\s-]*EventScript[_\s-]*Statue|mansion-3f-eventscript-statue|statue/iu);
          if (statue) return statue;
        }
        if (!snapshotHasSecretKey(snapshot)) {
          const firstFloor = enabled.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_POKEMON_MANSION_1F\b|Pokemon Mansion 1f|map-pokemon-mansion-1f:1[89]:18|map-pokemon-mansion-1f:20:18/iu.test(text)
              && !/MAP_POKEMON_MANSION_2F\b|no reachable|cannot/iu.test(text);
          });
          if (firstFloor) return firstFloor;
        }
        const secondFloor = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_POKEMON_MANSION_2F\b|Pokemon Mansion 2f/iu.test(text)
            && !/MAP_POKEMON_MANSION_3F\b|no reachable|cannot/iu.test(text);
        });
        if (secondFloor) return secondFloor;
      }
      if (/MAP_POKEMON_MANSION_2F\b/iu.test(mapId)) {
        if (!snapshotHasSecretKey(snapshot)) {
          const eastThirdFloor = enabled.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_POKEMON_MANSION_3F\b|Pokemon Mansion 3f|map-pokemon-mansion-3f:27:17/iu.test(text)
              && !/map-pokemon-mansion-3f:9:14|map-pokemon-mansion-3f:9:3|no reachable|cannot/iu.test(text);
          });
          if (eastThirdFloor) return eastThirdFloor;
          const thirdFloor = enabled.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_POKEMON_MANSION_3F\b|Pokemon Mansion 3f|map-pokemon-mansion-3f:9:3|map-pokemon-mansion-3f:9:14/iu.test(text)
              && !/no reachable|cannot/iu.test(text);
          });
          if (thirdFloor) return thirdFloor;
        }
        const firstFloor = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_POKEMON_MANSION_1F\b|Pokemon Mansion 1f|map-pokemon-mansion-1f:6:14/iu.test(text)
            && !/MAP_POKEMON_MANSION_3F\b|no reachable|cannot/iu.test(text);
        });
        if (firstFloor) return firstFloor;
      }
      if (/MAP_POKEMON_MANSION_1F\b/iu.test(mapId)) {
        if (!snapshotHasSecretKey(snapshot)) {
          const basement = enabled.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_POKEMON_MANSION_B1F\b|Pokemon Mansion B1f|map-pokemon-mansion-b1f:25:27/iu.test(text)
              && !/MAP_POKEMON_MANSION_2F\b|MAP_POKEMON_MANSION_3F\b|no reachable|cannot/iu.test(text);
          });
          if (basement) return basement;
          const statue = !progressionFlags.has('FLAG_POKEMON_MANSION_SWITCH_STATE')
            ? enabledOptionMatching(enabled, /PokemonMansion[_\s-]*1F[_\s-]*EventScript[_\s-]*Statue|mansion-1f-eventscript-statue|statue/iu)
            : null;
          if (statue) return statue;
          const secondFloor = enabled.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_POKEMON_MANSION_2F\b|Pokemon Mansion 2f|map-pokemon-mansion-2f:10:13/iu.test(text)
              && !/MAP_CINNABAR_ISLAND\b|cinnabar|no reachable|cannot/iu.test(text);
          });
          if (secondFloor) return secondFloor;
        }
        const cinnabarExit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_CINNABAR_ISLAND\b|cinnabar/iu.test(text)
            && !/MAP_POKEMON_MANSION_[23]F\b|MAP_POKEMON_MANSION_B1F\b|no reachable|cannot/iu.test(text);
        });
        if (cinnabarExit) return cinnabarExit;
      }
      if (/MAP_POKEMON_MANSION_B1F\b/iu.test(mapId)) {
        if (!snapshotHasSecretKey(snapshot)) {
          const secretKey = enabledOptionMatching(enabled, /PokemonMansion[_\s-]*B1F[_\s-]*ObjectEvent[_\s-]*ItemSecretKey|secret key|ITEM_SECRET_KEY/iu);
          if (secretKey) return secretKey;
          const statuePattern = progressionFlags.has('FLAG_POKEMON_MANSION_SWITCH_STATE')
            ? /PokemonMansion[_\s-]*B1F[_\s-]*EventScript[_\s-]*Statue|mansion-b1f-eventscript-statue|statue/iu
            : /(?:PokemonMansion[_\s-]*B1F[_\s-]*EventScript[_\s-]*Statue|mansion-b1f-eventscript-statue|statue)[\s\S]*(?:"x"\s*:\s*27\s*,\s*"y"\s*:\s*6|:27:6\b)/iu;
          const statue = enabledOptionMatching(enabled, statuePattern);
          if (statue) return statue;
        } else {
          const escapeRope = enabledOptionMatching(enabled, /Use ESCAPE ROPE|escape rope/iu);
          if (escapeRope) return escapeRope;
        }
        if (snapshotHasSecretKey(snapshot) && progressionFlags.has('FLAG_POKEMON_MANSION_SWITCH_STATE')) {
          const farStatue = enabledOptionMatching(
            enabled,
            /(?:PokemonMansion[_\s-]*B1F[_\s-]*EventScript[_\s-]*Statue|mansion-b1f-eventscript-statue|statue)[\s\S]*(?:"x"\s*:\s*27\s*,\s*"y"\s*:\s*6|:27:6\b)/iu
          );
          if (farStatue) return farStatue;
        }
        const firstFloor = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_POKEMON_MANSION_1F\b|Pokemon Mansion 1f/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (firstFloor) return firstFloor;
      }
    }
    if (/MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(`${mapId}\n${snapshot.summary}`)
      && !/MAP_SAFFRON_CITY_(?:GYM|POKEMON_TRAINER_FAN_CLUB)\b/iu.test(mapId)) {
      const route8 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE8_WEST_ENTRANCE|route\s*8|east/iu.test(text)
          && !/fan club|gym|dojo|mart|house|pokemon center|silph|route\s*7|MAP_ROUTE7|route\s*6|MAP_ROUTE6|no reachable|cannot/iu.test(text);
      });
      if (route8) return route8;
    }
    if (/MAP_SAFFRON_CITY_POKEMON_TRAINER_FAN_CLUB\b/iu.test(mapId)) {
      const exitFanClub = enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu);
      if (exitFanClub) return exitFanClub;
    }
    if (/MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE\b/iu.test(`${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`)) {
      const enterSafariChoice = enabledOptionMatching(enabled, /choose\s+yes|\byes\b|play|500|safari game/iu);
      if (!hasSurfHm && enterSafariChoice) return enterSafariChoice;
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (!hasSurfHm && parsed.y !== null && parsed.y > 3) {
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      const centerWarp = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFARI_ZONE_CENTER|safari zone center/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(text);
      });
      if (!hasSurfHm && centerWarp) return centerWarp;
      const fuchsiaExit = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (fuchsiaExit) return fuchsiaExit;
    }
    if (/MAP_FUCHSIA_CITY_WARDENS_HOUSE\b/iu.test(mapId)) {
      if (snapshotHasGoldTeeth(snapshot) && !snapshotHasStrengthHm(snapshot)) {
        const warden = enabledOptionMatching(enabled, /FuchsiaCity[_\s-]*WardensHouse[_\s-]*ObjectEvent[_\s-]*Warden|warden/iu);
        if (warden) return warden;
        const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
        if (interact) return interact;
      }
      const exitWardenHouse = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (exitWardenHouse) return exitWardenHouse;
    }
    if (/MAP_SAFARI_ZONE_SECRET_HOUSE\b/iu.test(mapId)) {
      if (!hasSurfHm) {
        const attendant = enabledOptionMatching(enabled, /attendant|SecretHouse[_\s-]*ObjectEvent|HM03|surf/iu);
        if (attendant) return attendant;
        const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
        if (interact) return interact;
      }
      const exitSecretHouse = enabledOptionMatching(enabled, /MAP_SAFARI_ZONE_WEST\b|safari zone west|exit/iu);
      if (exitSecretHouse) return exitSecretHouse;
    }
    if (/MAP_SAFARI_ZONE_/iu.test(mapId)) {
      if (hasSurfHm) {
        if (/MAP_SAFARI_ZONE_WEST\b/iu.test(mapId) && !snapshotHasGoldTeeth(snapshot)) {
          const goldTeeth = enabledOptionMatching(enabled, /SafariZone[_\s-]*West[_\s-]*ObjectEvent[_\s-]*ItemGoldTeeth|GOLD\s+TEETH|ITEM_GOLD_TEETH/iu);
          if (goldTeeth) return goldTeeth;
        }
        const retire = enabledOptionMatching(enabled, /\bretire\b|Safari Zone retire|RETIRE/iu);
        if (retire) return retire;
        const fuchsia = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|fuchsia/iu);
        if (fuchsia) return fuchsia;
        if (/MAP_SAFARI_ZONE_CENTER\b/iu.test(mapId)) {
          const parsed = parsedPositionFromSummary(snapshot.summary);
          if (parsed.x === 25 && parsed.y !== null && parsed.y < 12) return movementOptionByLabel(enabled, 'Walk south');
          if (parsed.y === 12 && parsed.x !== null && parsed.x < 34) return movementOptionByLabel(enabled, 'Walk east');
          if (parsed.x === 34 && parsed.y !== null && parsed.y < 19) return movementOptionByLabel(enabled, 'Walk south');
          if (parsed.y === 19 && parsed.x !== null && parsed.x < 39) return movementOptionByLabel(enabled, 'Walk east');
          if (parsed.x === 39 && parsed.y !== null && parsed.y < 29) return movementOptionByLabel(enabled, 'Walk south');
          if (parsed.y === 29 && parsed.x !== null && parsed.x > 25) return movementOptionByLabel(enabled, 'Walk west');
          if (parsed.x === 25 && parsed.y !== null && parsed.y < 30) return movementOptionByLabel(enabled, 'Walk south');
        }
        const center = enabled.find((option) => /MAP_SAFARI_ZONE_CENTER\b|safari zone center/iu.test(semanticOptionText(option))
          && !/no reachable|cannot/iu.test(semanticOptionText(option)));
        if (center) return center;
        if (/MAP_SAFARI_ZONE_(?:WEST|EAST)\b/iu.test(mapId)) {
          const north = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
            && !/no reachable|cannot/iu.test(semanticOptionText(option)));
          if (north) return north;
        }
        const openMenu = enabled.find((option) => option.label === 'Open main menu');
        if (openMenu) return openMenu;
      }
      if (!hasSurfHm && /MAP_SAFARI_ZONE_CENTER\b/iu.test(mapId)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const northWarp = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
          && !/no reachable|cannot/iu.test(semanticOptionText(option)));
        if (northWarp && parsed.y !== null && parsed.y <= 5) return northWarp;
        const centerStep = movementOptionToward(enabled, parsed, [
          { x: 27, y: 30 },
          { x: 27, y: 22 },
          { x: 32, y: 22 },
          { x: 32, y: 18 },
          { x: 26, y: 18 },
          { x: 26, y: 5 }
        ]);
        if (centerStep) return centerStep;
        const west = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SAFARI_ZONE_WEST\b|safari zone west/iu.test(text)
            && !/MAP_SAFARI_ZONE_EAST|MAP_SAFARI_ZONE_NORTH|no reachable|cannot/iu.test(text);
        });
        if (west) return west;
        const walkWest = enabled.find((option) => option.label === 'Walk west');
        if (walkWest) return walkWest;
      }
      if (!hasSurfHm && /MAP_SAFARI_ZONE_EAST\b/iu.test(mapId)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const northWarp = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
          && !/no reachable|cannot/iu.test(semanticOptionText(option)));
        if (northWarp && parsed.y !== null && parsed.y <= 11) return northWarp;
        const eastStep = movementOptionToward(enabled, parsed, [
          { x: 17, y: 26 },
          { x: 17, y: 28 },
          { x: 36, y: 28 },
          { x: 36, y: 24 },
          { x: 26, y: 24 },
          { x: 26, y: 22 },
          { x: 24, y: 22 },
          { x: 24, y: 11 },
          { x: 23, y: 11 },
          { x: 23, y: 8 },
          { x: 18, y: 8 },
          { x: 18, y: 9 },
          { x: 8, y: 9 }
        ]);
        if (eastStep) return eastStep;
      }
      if (!hasSurfHm && /MAP_SAFARI_ZONE_NORTH\b/iu.test(mapId)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const westernWestWarp = enabled.find((option) => /MAP_SAFARI_ZONE_WEST\b|safari zone west/iu.test(semanticOptionText(option))
          && /map-safari-zone-west:1[01]:34\b|"x"\s*:\s*1[01]\s*,\s*"y"\s*:\s*34/iu.test(semanticOptionText(option))
          && !/no reachable|cannot/iu.test(semanticOptionText(option)));
        if (westernWestWarp) return westernWestWarp;
        const westWarp = enabled.find((option) => /MAP_SAFARI_ZONE_WEST\b|safari zone west/iu.test(semanticOptionText(option))
          && !/no reachable|cannot|MAP_SAFARI_ZONE_EAST|MAP_SAFARI_ZONE_CENTER/iu.test(semanticOptionText(option)));
        if (westWarp && parsed.y !== null && parsed.y >= 34) return westWarp;
        const northStep = movementOptionToward(enabled, parsed, [
          { x: 30, y: 34 },
          { x: 30, y: 23 },
          { x: 24, y: 23 },
          { x: 24, y: 28 },
          { x: 21, y: 28 },
          { x: 21, y: 34 }
        ]);
        if (northStep) return northStep;
      }
      if (!hasSurfHm && /MAP_SAFARI_ZONE_WEST\b/iu.test(mapId)) {
        const secretHouse = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SAFARI_ZONE_SECRET_HOUSE\b|secret house/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (!hasSurfHm && secretHouse) return secretHouse;
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const northExit = enabled.find((option) => /MAP_SAFARI_ZONE_NORTH\b|safari zone north/iu.test(semanticOptionText(option))
          && !/no reachable|cannot/iu.test(semanticOptionText(option)));
        if (northExit && parsed.x !== null && parsed.y !== null
          && parsed.x >= 19 && parsed.x <= 24 && parsed.y >= 12 && parsed.y <= 14) {
          return northExit;
        }
        const westStep = movementOptionToward(enabled, parsed, [
          { x: 37, y: 5 },
          { x: 37, y: 11 },
          { x: 36, y: 11 },
          { x: 36, y: 22 },
          { x: 33, y: 22 },
          { x: 33, y: 24 },
          { x: 29, y: 24 },
          { x: 29, y: 22 },
          { x: 24, y: 22 },
          { x: 24, y: 14 },
          { x: 19, y: 14 },
          { x: 19, y: 11 },
          { x: 12, y: 11 },
          { x: 12, y: 9 }
        ]);
        if (westStep) return westStep;
        if (parsed.x !== null && parsed.x > 12) {
          const west = enabled.find((option) => option.label === 'Walk west');
          if (west) return west;
        }
        if (parsed.y !== null && parsed.y > 7) {
          const north = enabled.find((option) => option.label === 'Walk north');
          if (north) return north;
        }
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      const center = enabledOptionMatching(enabled, /MAP_SAFARI_ZONE_CENTER\b|safari zone center/iu);
      if (center) return center;
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (snapshotHasGoldTeeth(snapshot) && !snapshotHasStrengthHm(snapshot)) {
        const wardenHouse = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return (/^MAP_FUCHSIA_CITY_WARDENS_HOUSE$/iu.test(`${option.action?.target ?? ''}`)
            || /navigate:door:map-fuchsia-city-wardens-house|enter .*warden'?s house|enter .*wardens house|warden'?s house/iu.test(text))
            && !/gym|mart|safari|pokemon center|route\s*(?:15|18|19)|MAP_ROUTE(?:15|18|19)|no reachable|cannot/iu.test(text);
        });
        if (wardenHouse) return wardenHouse;
      }
      if (needsSilphLapras) {
        const route15 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15\b|route\s*15/iu.test(text)
            && !/route\s*19|MAP_ROUTE19|route\s*18|MAP_ROUTE18|gym|mart|house|safari|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route15) return route15;
      }
      if (!hasSurfHm) {
        const safariEntrance = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE|safari zone entrance|safari/iu.test(text)
            && !/route\s*19|MAP_ROUTE19|route\s*15|MAP_ROUTE15|route\s*18|MAP_ROUTE18|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (safariEntrance) return safariEntrance;
      }
      const route19 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return hasSurfMove
          && /MAP_ROUTE19\b|route\s*19|south/iu.test(text)
          && !/route\s*15|MAP_ROUTE15|route\s*18|MAP_ROUTE18|gym|mart|house|safari|pokemon center|no reachable|cannot/iu.test(text);
      });
      if (route19) return route19;
    }
    if (/MAP_ROUTE8_WEST_ENTRANCE\b/iu.test(mapId)) {
      if (needsSilphLapras) {
        if (hasTea) {
          const saffronExit = enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|saffron/iu);
          if (saffronExit) return saffronExit;
        }
        const route8Backtrack = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;
          return /MAP_ROUTE8\b|route\s*8|map-route8:11:/iu.test(text)
            && !/MAP_SAFFRON_CITY\b|saffron|map-saffron-city|guard|no reachable|cannot/iu.test(text);
        });
        if (route8Backtrack) return route8Backtrack;
      }
      const route8Exit = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;
        return /MAP_ROUTE8\b|route\s*8|map-route8:11:/iu.test(text)
          && !/MAP_SAFFRON_CITY\b|saffron|map-saffron-city|no reachable|cannot/iu.test(text);
      });
      if (route8Exit) return route8Exit;
    }
    if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (needsSilphLapras) {
        const saffron = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE8_WEST_ENTRANCE|MAP_SAFFRON_CITY|saffron|west entrance/iu.test(text)
            && !/lavender|MAP_LAVENDER_TOWN|celadon|MAP_CELADON_CITY|no reachable|cannot/iu.test(text);
        });
        if (saffron) return saffron;
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
      }
      const lavender = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_LAVENDER_TOWN\b|lavender/iu.test(text)
          && !/saffron|MAP_SAFFRON_CITY|celadon|MAP_CELADON_CITY|underground|no reachable|cannot/iu.test(text);
      });
      if (lavender) return lavender;
      const east = enabled.find((option) => option.label === 'Walk east');
      if (east) return east;
    }
    if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (needsSilphLapras) {
        const route8 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE8\b|route\s*8|west/iu.test(text)
            && !/pokemon tower|MAP_POKEMON_TOWER|route\s*12|MAP_ROUTE12|no reachable|cannot/iu.test(text);
        });
        if (route8) return route8;
      }
      const route12 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12\b|route\s*12/iu.test(text)
          && !/pokemon tower|MAP_POKEMON_TOWER|route\s*8|MAP_ROUTE8|no reachable|cannot/iu.test(text);
      });
      if (route12) return route12;
    }
    if (/MAP_ROUTE12_NORTH_ENTRANCE_1F\b/iu.test(mapId)) {
      if (needsSilphLapras) {
        const lavenderExit = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN\b|lavender/iu);
        if (lavenderExit) return lavenderExit;
        const northRoute12Exit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE12\b|route\s*12/iu.test(text)
            && /map-route12:5:1(?:\b|$)|"x"\s*:\s*5\s*,\s*"y"\s*:\s*1/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (northRoute12Exit) return northRoute12Exit;
      }
      const southRoute12Exit = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;
        return /MAP_ROUTE12\b|route\s*12/iu.test(text)
          && /:5:11(?:\b|$)|:6:11(?:\b|$)|"y":11/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (southRoute12Exit) return southRoute12Exit;
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (/MAP_ROUTE12\b|ROUTE\s*12/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (needsSilphLapras) {
        const northEntrance = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance|north entrance|MAP_LAVENDER_TOWN|lavender/iu.test(text)
            && !/route\s*13|MAP_ROUTE13|no reachable|cannot/iu.test(text);
        });
        if (northEntrance) return northEntrance;
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      const northEntrance = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance|north entrance/iu.test(text)
          && !/lavender|MAP_LAVENDER_TOWN|no reachable|cannot/iu.test(text);
      });
      if (northEntrance && parsed.y !== null && parsed.y >= 9 && parsed.y <= 15) return northEntrance;
      const route13 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE13\b|route\s*13/iu.test(text)
          && !/lavender|MAP_LAVENDER_TOWN|no reachable|cannot/iu.test(text);
      });
      if (route13) return route13;
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (needsSilphLapras) {
        const route12 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE12\b|route\s*12|north/iu.test(text)
            && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
        });
        if (route12 && parsed.y !== null && parsed.y <= 1) return route12;
        if (parsed.x !== null && parsed.y !== null) {
          if (parsed.y === 11 && parsed.x < 7) {
            const east = movementOptionByLabel(enabled, 'Walk east');
            if (east) return east;
          }
          if (parsed.x === 7 && parsed.y > 9) {
            const north = movementOptionByLabel(enabled, 'Walk north');
            if (north) return north;
          }
          if (parsed.y === 9 && parsed.x < 15) {
            const east = movementOptionByLabel(enabled, 'Walk east');
            if (east) return east;
          }
          if (parsed.x === 15 && parsed.y > 7) {
            const north = movementOptionByLabel(enabled, 'Walk north');
            if (north) return north;
          }
          if (parsed.y === 7 && parsed.x < 21) {
            const east = movementOptionByLabel(enabled, 'Walk east');
            if (east) return east;
          }
          if (parsed.x === 21 && parsed.y > 5) {
            const north = movementOptionByLabel(enabled, 'Walk north');
            if (north) return north;
          }
          if (parsed.y === 5 && parsed.x < 33) {
            const east = movementOptionByLabel(enabled, 'Walk east');
            if (east) return east;
          }
          if (parsed.x === 33 && parsed.y < 6) {
            const south = movementOptionByLabel(enabled, 'Walk south');
            if (south) return south;
          }
          if (parsed.x >= 33 && parsed.x < 43 && parsed.y <= 10) {
            const east = movementOptionByLabel(enabled, 'Walk east');
            if (east) return east;
          }
          if (parsed.x === 43 && parsed.y > 0) {
            const north = movementOptionByLabel(enabled, 'Walk north');
            if (north) return north;
          }
        }
        if (route12) return route12;
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (parsed.x !== null && parsed.x > 5) {
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      const route14 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE14\b|route\s*14/iu.test(text)
          && !/route\s*12|MAP_ROUTE12|no reachable|cannot/iu.test(text);
      });
      if (route14) return route14;
      const west = enabled.find((option) => option.label === 'Walk west');
      if (west) return west;
    }
    if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (needsSilphLapras) {
        const route13 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE13\b|route\s*13|north/iu.test(text)
            && !/route\s*15|MAP_ROUTE15|no reachable|cannot/iu.test(text);
        });
        if (route13) return route13;
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      const route15 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE15\b|route\s*15/iu.test(text)
          && !/route\s*13|MAP_ROUTE13|no reachable|cannot/iu.test(text);
      });
      if (route15) return route15;
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(mapId)) {
      if (needsSilphLapras) {
        const route15Exit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15\b|route\s*15/iu.test(text)
            && /map-route15:11:[67]\b|"x"\s*:\s*11\s*,\s*"y"\s*:\s*[67]/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        }) ?? enabledOptionMatching(enabled, /MAP_ROUTE15\b|route\s*15/iu);
        if (route15Exit) return route15Exit;
      }
      const fuchsiaExit = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|fuchsia/iu);
      if (fuchsiaExit) return fuchsiaExit;
      const route15Exit = enabledOptionMatching(enabled, /MAP_ROUTE15\b|route\s*15/iu);
      if (route15Exit) return route15Exit;
    }
    if (/MAP_ROUTE15\b|ROUTE\s*15/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (needsSilphLapras) {
        const route14 = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE14\b|route\s*14/iu.test(text)
            && !/fuchsia|MAP_FUCHSIA_CITY|west entrance|MAP_ROUTE15_WEST_ENTRANCE|no reachable|cannot/iu.test(text);
        });
        if (route14) return route14;
        const westEntrance = enabledOptionMatching(enabled, /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance/iu);
        if (westEntrance) return westEntrance;
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      const fuchsia = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_FUCHSIA_CITY\b|fuchsia/iu.test(text)
          && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
      });
      if (fuchsia) return fuchsia;
      const westEntrance = enabledOptionMatching(enabled, /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance/iu);
      if (westEntrance) return westEntrance;
      const west = enabled.find((option) => option.label === 'Walk west');
      if (west) return west;
    }
	    if (/MAP_ROUTE19\b|ROUTE\s*19/iu.test(`${mapId}\n${snapshot.summary}`)) {
	      if (!snapshotHasSecretKey(snapshot)) {
	        const fuchsia = enabled.find((option) => {
	          const text = semanticOptionText(option);
	          return /MAP_FUCHSIA_CITY\b|fuchsia|north/iu.test(text)
	            && !/route\s*20|MAP_ROUTE20|no reachable|cannot/iu.test(text);
	        });
	        if (fuchsia) return fuchsia;
	        const north = enabled.find((option) => option.label === 'Walk north');
	        if (north) return north;
	      }
	      if (needsSilphLapras) {
	        const fuchsia = enabled.find((option) => {
	          const text = semanticOptionText(option);
          return /MAP_FUCHSIA_CITY\b|fuchsia|north/iu.test(text)
            && !/route\s*20|MAP_ROUTE20|no reachable|cannot/iu.test(text);
        });
        if (fuchsia) return fuchsia;
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      const surf = enabledOptionMatching(enabled, /use surf|surf/iu);
      if (surf) return surf;
      const route20 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE20\b|route\s*20/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|no reachable|cannot/iu.test(text);
      });
      if (route20) return route20;
      if (!snapshotHasSecretKey(snapshot)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        if (parsed.x !== null && parsed.y !== null && parsed.x > 2) {
          const west = enabled.find((option) => option.label === 'Walk west');
          if (west) return west;
        }
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.x !== null && parsed.y !== null && parsed.x <= 10 && parsed.y >= 10) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      const route19TrainerOption = (option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route19[_\s-]*objectevent|swimmer|trainer|reece|richard/iu.test(text)
          && !/sign|no reachable|cannot/iu.test(text);
      };
      const trainer = enabled.find((option) => route19TrainerOption(option) && /talk-to/iu.test(option.id))
        ?? enabled.find((option) => route19TrainerOption(option) && /richard/iu.test(`${option.id}\n${option.action?.target ?? ''}`))
        ?? enabled.find(route19TrainerOption);
      if (trainer) return trainer;
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (/MAP_ROUTE20\b|ROUTE\s*20/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const cinnabar = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_CINNABAR_ISLAND\b|cinnabar/iu.test(text)
          && !/seafoam|MAP_SEAFOAM|route\s*19|MAP_ROUTE19|no reachable|cannot/iu.test(text);
      });
	      if (cinnabar) return cinnabar;
	      if (!snapshotHasSecretKey(snapshot)) {
	        const route19 = enabled.find((option) => {
	          const text = semanticOptionText(option);
	          return /MAP_ROUTE19\b|route\s*19/iu.test(text)
	            && !/seafoam|MAP_SEAFOAM|no reachable|cannot/iu.test(text);
	        });
	        if (route19) return route19;
	        const parsed = parsedPositionFromSummary(snapshot.summary);
	        if (parsed.x !== null && parsed.x >= 52) {
	          const route19Path = route20EastRoute19Action(enabled, parsed);
	          if (route19Path) return route19Path;
	        }
	        const west = enabled.find((option) => option.label === 'Walk west');
	        if (west) return west;
	        if (parsed.x !== null && parsed.y !== null && parsed.x >= 110 && parsed.y > 14) {
	          const north = enabled.find((option) => option.label === 'Walk north');
          if (north) return north;
        }
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      const west = enabled.find((option) => option.label === 'Walk west');
      if (west) return west;
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (/MAP_SEAFOAM_ISLANDS_1F\b/iu.test(mapId)) {
      const farRoute20Exit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE20\b|route\s*20|map-route20:32:21/iu.test(text)
          && /map-route20:32:21|"x"\s*:\s*32\s*,\s*"y"\s*:\s*21/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (farRoute20Exit) return farRoute20Exit;
      const farB1fLadder = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SEAFOAM_ISLANDS_B1F\b|seafoam islands b1f|map-seafoam-islands-b1f:31:4/iu.test(text)
          && /map-seafoam-islands-b1f:31:4|"x"\s*:\s*31\s*,\s*"y"\s*:\s*4/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (farB1fLadder) return farB1fLadder;
      const route20Exit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE20\b|route\s*20|map-route20:6:21/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (route20Exit) return route20Exit;
      const south = enabled.find((option) => option.label === 'Walk south');
      if (south) return south;
    }
    if (/MAP_SEAFOAM_ISLANDS_B1F\b/iu.test(mapId)) {
      const b2fProgressLadder = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SEAFOAM_ISLANDS_B2F\b|seafoam islands b2f|map-seafoam-islands-b2f:28:8/iu.test(text)
          && /map-seafoam-islands-b2f:28:8|"x"\s*:\s*28\s*,\s*"y"\s*:\s*8/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (b2fProgressLadder) return b2fProgressLadder;
      const firstFloor = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SEAFOAM_ISLANDS_1F\b|seafoam islands 1f|map-seafoam-islands-1f:10:6/iu.test(text)
          && !/MAP_SEAFOAM_ISLANDS_B2F|b2f|no reachable|cannot/iu.test(text);
      });
      if (firstFloor) return firstFloor;
    }
    if (/MAP_SEAFOAM_ISLANDS_B3F\b/iu.test(mapId)) {
      const b4fProgressLadder = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SEAFOAM_ISLANDS_B4F\b|seafoam islands b4f|map-seafoam-islands-b4f:29:5/iu.test(text)
          && /map-seafoam-islands-b4f:29:5|"x"\s*:\s*29\s*,\s*"y"\s*:\s*5/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (b4fProgressLadder) return b4fProgressLadder;
      const b2fFallbackLadder = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SEAFOAM_ISLANDS_B2F\b|seafoam islands b2f|map-seafoam-islands-b2f:8:14/iu.test(text)
          && /map-seafoam-islands-b2f:8:14|"x"\s*:\s*8\s*,\s*"y"\s*:\s*14/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (b2fFallbackLadder) return b2fFallbackLadder;
    }
  }
  if (hasSoulBadge && !snapshotHasBadge(snapshot, 6)) {
    const mapId = mapIdFromSnapshot(snapshot);
    const postSoulMapText = `${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
    if (/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(postSoulMapText)) {
      const exitCenter = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (exitCenter) return exitCenter;
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const route15 = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*15|MAP_ROUTE15/iu.test(text)
          && !/sign|route\s*19|MAP_ROUTE19|route\s*18|MAP_ROUTE18|no reachable|cannot/iu.test(text);
      });
      if (route15) return route15;
    }
    if (/MAP_SAFFRON_CITY_POKEMON_TRAINER_FAN_CLUB\b/iu.test(mapId)) {
      const exitFanClub = enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu);
      if (exitFanClub) return exitFanClub;
    }
    if (/MAP_SAFFRON_CITY_GYM\b/iu.test(mapId)) {
      const gymWarpAt = (x, y) => enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return new RegExp(`map-saffron-city-gym:${x}:${y}`, 'iu').test(option.id)
          && /MAP_SAFFRON_CITY_GYM|saffron city gym/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (snapshotHasBadge(snapshot, 6)) {
        const saffronExit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu.test(text)
            && !/MAP_SAFFRON_CITY_GYM|gym|no reachable|cannot/iu.test(text);
        });
        if (saffronExit) return saffronExit;
        const exitWarp = parsed.x === 18 && parsed.y === 15
          ? gymWarpAt(18, 15)
          : parsed.x === 0 && parsed.y === 7
          ? gymWarpAt(8, 7)
          : parsed.x === 3 && parsed.y === 15
          ? gymWarpAt(0, 12)
          : (parsed.x === 26 || parsed.x === 25) && parsed.y === 15
          ? gymWarpAt(28, 12)
          : parsed.x === 28 && parsed.y === 20
          ? gymWarpAt(20, 23)
          : parsed.x === 18 && parsed.y === 23
          ? enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu)
          : parsed.x !== null && parsed.y !== null && parsed.x >= 13 && parsed.x <= 15 && parsed.y === 23
          ? enabledOptionMatching(enabled, /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu)
          : null;
        if (exitWarp) return exitWarp;
      }
      const sabrina = enabledOptionMatching(enabled, /sabrina|SaffronCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Sabrina/iu);
      if (sabrina) return sabrina;
      if (parsed.x === 0 && parsed.y === 7) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (parsed.x === 1 && parsed.y === 7) {
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
      }
      const nextGymWarp = parsed.x !== null && parsed.y !== null
        ? parsed.y >= 20 && parsed.x >= 20
          ? gymWarpAt(20, 20)
          : parsed.y >= 12 && parsed.y <= 15 && parsed.x >= 20
          ? gymWarpAt(20, 12)
          : parsed.y <= 7 && parsed.x >= 20
          ? gymWarpAt(20, 7)
          : parsed.y <= 7 && parsed.x <= 8
          ? gymWarpAt(0, 7)
          : parsed.y >= 20 && parsed.x >= 13
          ? gymWarpAt(18, 20)
          : null
        : null;
      if (nextGymWarp) return nextGymWarp;
      const gymWarp = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_SAFFRON_CITY_GYM|saffron city gym/iu.test(text)
          && !/MAP_SAFFRON_CITY\b|exit to saffron|no reachable|cannot/iu.test(text);
      });
      if (gymWarp) return gymWarp;
      const trainer = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /SaffronCity[_\s-]*Gym[_\s-]*ObjectEvent|psychic|channeler|gym trainer/iu.test(text)
          && !/GymGuy|gym guy|statue|sign|no reachable|cannot/iu.test(text);
      });
      if (trainer) return trainer;
    }
    if (snapshotNeedsSilphLapras(snapshot) && /MAP_SAFFRON_CITY_POKEMON_CENTER_1F\b/iu.test(mapId)) {
      if (!context.saffronPokemonCenterHealed) {
        const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*SAFFRON[_\s-]*NURSE/iu);
        if (nurse) return nurse;
      }
      const exitCenter = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY\b|exit to saffron|saffron city/iu.test(text)
          && !/POKEMON_CENTER_2F|2F|nurse|no reachable|cannot/iu.test(text);
      });
      if (exitCenter) return exitCenter;
    }
    if (snapshotNeedsSilphLapras(snapshot) && /MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (!context.saffronPokemonCenterHealed) {
        const center = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SAFFRON_CITY_POKEMON_CENTER_1F\b|pok[eé]mon center|pokemon center/iu.test(text)
            && !/2F|gym|silph|mart|fan club|dojo|house|no reachable|cannot/iu.test(text);
        });
        if (center) return center;
      }
      const silph = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_1F\b|silph co\.?|silph/iu.test(text)
          && !/sign|product|fan club|no reachable|cannot/iu.test(text);
      });
      if (silph) return silph;
    }
    if (/MAP_SILPH_CO_ELEVATOR\b/iu.test(mapId)) {
      if (/Which floor do you want\?/iu.test(snapshot.summary)) {
        const cardKeyFloor = !hasCardKey ? enabledOptionMatching(enabled, /5F|fifth|floor\s*5/iu) : null;
        if (cardKeyFloor) return cardKeyFloor;
        const laprasFloor = snapshotNeedsSilphLapras(snapshot) ? enabledOptionMatching(enabled, /3F|third|floor\s*3\b/iu) : null;
        if (laprasFloor) return laprasFloor;
        const bossWarpFloor = needsSilphBossWarpRoute ? enabledOptionMatching(enabled, /3F|third|floor\s*3/iu) : null;
        if (bossWarpFloor) return bossWarpFloor;
        const exitFloor = silphCoCleared ? enabledOptionMatching(enabled, /(?:^|[^\d])1F\b|first|floor\s*1\b/iu) : null;
        if (exitFloor) return exitFloor;
        const eleventh = enabledOptionMatching(enabled, /11F|eleventh|floor\s*11/iu);
        if (eleventh) return eleventh;
      }
      const desiredDynamicWarpMapId = !hasCardKey
        ? 'MAP_SILPH_CO_5F'
        : needsSilphBossWarpRoute
        ? 'MAP_SILPH_CO_3F'
        : silphCoCleared
        ? 'MAP_SILPH_CO_1F'
        : 'MAP_SILPH_CO_11F';
      const dynamicWarpMapId = `${snapshot.debug?.internal?.dynamicWarpMapId ?? ''}`;
      const elevatorControl = enabledOptionMatching(enabled, /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu);
      if (elevatorControl && hasCardKey && !silphCoCleared && dynamicWarpMapId !== 'MAP_SILPH_CO_3F') return elevatorControl;
      if (elevatorControl && dynamicWarpMapId !== desiredDynamicWarpMapId) return elevatorControl;
      if (/^MAP_SILPH_CO_/iu.test(dynamicWarpMapId)) {
        const elevatorExit = enabledOptionMatching(enabled, /navigate:warp:map-dynamic|Exit to Dynamic/iu);
        if (elevatorExit) return elevatorExit;
      }
      if (elevatorControl) return elevatorControl;
      const localMove = enabled.find((option) => option.category === 'movement');
      if (localMove) return localMove;
    }
    if (/MAP_SILPH_CO_11F\b/iu.test(mapId)) {
      if (!hasCardKey && progressionFlags.has('TRAINER_DEFEATED_TRAINER_TEAM_ROCKET_GRUNT_40')) {
        const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
        if (elevator) return elevator;
      }
      const giovanni = enabledOptionMatching(enabled, /giovanni|LOCALID[_\s-]*SILPH[_\s-]*CO[_\s-]*GIOVANNI|SilphCo[_\s-]*11F[_\s-]*ObjectEvent[_\s-]*Giovanni/iu);
      if (giovanni) return giovanni;
      if (silphCoCleared) {
        const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
        if (elevator) return elevator;
        const cardKeyDoor = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /SilphCo[_\s-]*11F[_\s-]*EventScript[_\s-]*Door|silphco-11f-eventscript-door|Door/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (cardKeyDoor && !context.silph11DoorOpened) return cardKeyDoor;
        const warp7f = enabledOptionMatching(enabled, /MAP_SILPH_CO_7F|silph co 7f|7F/iu);
        if (warp7f) return warp7f;
      }
      const president = enabledOptionMatching(enabled, /president|SilphCo[_\s-]*11F[_\s-]*ObjectEvent[_\s-]*President/iu);
      if (president && !silphCoCleared) return president;
      if (hasCardKey && (progressionVars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) === 0) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        if (parsed.x !== null && parsed.y !== null) {
          if (parsed.x > 10) {
            const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
            if (elevator) return elevator;
          }
          const west = enabled.find((option) => option.label === 'Walk west');
          const south = enabled.find((option) => option.label === 'Walk south');
          if (parsed.x > 6 && west) return west;
          if (parsed.y < 15 && south) return south;
          if (parsed.x > 5 && west) return west;
          if (south) return south;
          if (west) return west;
        }
      }
      const rocket = enabledOptionMatching(enabled, /rocket|grunt|SilphCo[_\s-]*11F[_\s-]*ObjectEvent/iu);
      if (rocket) return rocket;
    }
    if (context.surfTaughtForCinnabar && /MAP_SILPH_CO_3F\b/iu.test(mapId)) {
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
    }
    if (/MAP_SILPH_CO_3F\b/iu.test(mapId) && needsSilphBossWarpRoute) {
      const bossSideWarp = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_7F|silph\s*co\.?\s*7f|7F/iu.test(text)
          && !/MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
      });
      if (bossSideWarp && context.silph3Door1Opened) return bossSideWarp;
      const cardKeyDoor = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /SilphCo[_\s-]*3F[_\s-]*EventScript[_\s-]*Door1|silphco-3f-eventscript-door1|Door1/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (cardKeyDoor && !context.silph3Door1Opened) return cardKeyDoor;
      if (bossSideWarp) return bossSideWarp;
    }
    if (context.surfTaughtForCinnabar && /MAP_SILPH_CO_7F\b/iu.test(mapId)) {
      const thirdFloorWarp = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_3F|silph\s*co\.?\s*3f|3F/iu.test(text)
          && !/MAP_SILPH_CO_11F|11F|no reachable|cannot/iu.test(text);
      });
      if (thirdFloorWarp) return thirdFloorWarp;
    }
    if (/MAP_SILPH_CO_7F\b/iu.test(mapId) && snapshotNeedsSilphLapras(snapshot)) {
      const rival = enabledOptionMatching(enabled, /Joshua|rival|SilphCo[_\s-]*7F[_\s-]*ObjectEvent[_\s-]*Joshua/iu);
      if (rival) return rival;
      const lapras = enabledOptionMatching(enabled, /Lapras|SilphCo[_\s-]*7F[_\s-]*ObjectEvent[_\s-]*(?:LaprasGuy|WorkerM2)|LOCALID[_\s-]*SILPH[_\s-]*CO[_\s-]*7F[_\s-]*WORKER[_\s-]*M2|gift/iu);
      if (lapras) return lapras;
      const cardKeyDoor = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /SilphCo[_\s-]*7F[_\s-]*EventScript[_\s-]*Door1|silphco-7f-eventscript-door1|Door1/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (cardKeyDoor && !context.silph7Door1Opened) return cardKeyDoor;
    }
    if (/MAP_SILPH_CO_7F\b/iu.test(mapId) && needsSilphBossWarpRoute) {
      const bossSideWarp = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_11F|silph\s*co\.?\s*11f|11F/iu.test(text)
          && !/MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
      });
      if (bossSideWarp) return bossSideWarp;
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
      if (context.silph7Door1Opened) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        if (parsed.x !== null && parsed.y !== null) {
          const north = enabled.find((option) => option.label === 'Walk north');
          const west = enabled.find((option) => option.label === 'Walk west');
          const east = enabled.find((option) => option.label === 'Walk east');
          const south = enabled.find((option) => option.label === 'Walk south');
          if (parsed.y > 9 && north) return north;
          if (parsed.y === 9 && parsed.x > 11 && west) return west;
          if (parsed.y > 8 && parsed.x >= 11 && north) return north;
          if (parsed.y === 8 && parsed.x > 5 && west) return west;
          if (parsed.x <= 5 && parsed.y > 8 && north) return north;
          if (parsed.y < 8 && parsed.x < 11 && east) return east;
          if (parsed.y < 8 && parsed.x >= 11 && south) return south;
          if (parsed.x > 5 && west) return west;
          if (parsed.y > 8 && north) return north;
          if (parsed.y < 8 && south) return south;
          if (west) return west;
          if (south) return south;
          if (east) return east;
          if (north) return north;
        }
      }
      const cardKeyDoor = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /SilphCo[_\s-]*7F[_\s-]*EventScript[_\s-]*Door1|silphco-7f-eventscript-door1|Door1/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (cardKeyDoor && !context.silph7Door1Opened) return cardKeyDoor;
    }
    if (context.surfTaughtForCinnabar && /MAP_SILPH_CO_7F\b/iu.test(mapId)) {
      const thirdFloorWarp = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_3F|silph\s*co\.?\s*3f|3F/iu.test(text)
          && !/MAP_SILPH_CO_11F|11F|no reachable|cannot/iu.test(text);
      });
      if (thirdFloorWarp) return thirdFloorWarp;
    }
    if (/MAP_SILPH_CO_7F\b/iu.test(mapId) && silphCoCleared) {
      const thirdFloorWarp = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_3F|silph\s*co\.?\s*3f|3F/iu.test(text)
          && !/MAP_SILPH_CO_11F|11F|no reachable|cannot/iu.test(text);
      });
      if (thirdFloorWarp) return thirdFloorWarp;
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
    }
    if (context.surfTaughtForCinnabar && /MAP_SILPH_CO_3F\b/iu.test(mapId)) {
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
    }
    if (/MAP_SILPH_CO_5F\b/iu.test(mapId)) {
      if (!hasCardKey) {
        const cardKey = silphCoCardKeyOption(enabled);
        if (cardKey) return cardKey;
        const warpToCardKeyRoute = silphCoWarpOption(enabled, 'MAP_SILPH_CO_9F', 10, 20);
        if (warpToCardKeyRoute) return warpToCardKeyRoute;
        const anyNonElevatorCardKeyRoute = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SILPH_CO_9F|silph\s*co\.?\s*9f|9F/iu.test(text)
            && !/MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
        });
        if (anyNonElevatorCardKeyRoute) return anyNonElevatorCardKeyRoute;
      }
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
      if (hasCardKey) {
        const warpToElevatorRoute = silphCoWarpOption(enabled, 'MAP_SILPH_CO_9F', 10, 20);
        if (warpToElevatorRoute) return warpToElevatorRoute;
        const anyNonNpcWarp = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /navigate:warp|MAP_SILPH_CO_\d+F|silph\s*co\.?\s*\d+f/iu.test(text)
            && !/navigate:npc|ObjectEvent|MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
        });
        if (anyNonNpcWarp) return anyNonNpcWarp;
      }
    }
    if (/MAP_SILPH_CO_9F\b/iu.test(mapId) && !hasCardKey) {
      const warpToCardKeyArea = silphCoWarpOption(enabled, 'MAP_SILPH_CO_5F', 22, 18);
      if (warpToCardKeyArea) return warpToCardKeyArea;
      const anyNonElevatorCardKeyRoute = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SILPH_CO_5F|silph\s*co\.?\s*5f|5F/iu.test(text)
          && !/MAP_SILPH_CO_ELEVATOR|elevator|no reachable|cannot/iu.test(text);
      });
      if (anyNonElevatorCardKeyRoute) return anyNonElevatorCardKeyRoute;
    }
    if (/MAP_SILPH_CO_1F\b/iu.test(mapId) && silphCoCleared) {
      const saffronExit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY|saffron city/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      if (saffronExit) return saffronExit;
    }
    if (/MAP_SILPH_CO_/iu.test(mapId)) {
      const eleventh = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_SILPH_CO_11F|silph co 11f|11F/iu.test(text)
          && !/MAP_SILPH_CO_10F|10F|no reachable|cannot/iu.test(text);
      });
      if (eleventh) return eleventh;
      const elevator = enabledOptionMatching(enabled, /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu);
      if (elevator) return elevator;
      const rocket = enabledOptionMatching(enabled, /rocket|grunt|giovanni|SilphCo/iu);
      if (rocket) return rocket;
    }
    if (/MAP_SAFFRON_CITY\b|SAFFRON CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (!silphCoCleared) {
        const silph = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /MAP_SILPH_CO_1F\b|silph co 1f|silph co\./iu.test(text)
            && !/sign|product|fan club|no reachable|cannot/iu.test(text);
        });
        if (silph) return silph;
      }
      const gym = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_SAFFRON_CITY_GYM\b|saffron city gym|sabrina/iu.test(text)
          && !/sign|fan club|dojo|mart|house|pokemon center|silph|no reachable|cannot/iu.test(text);
      });
      if (gym) return gym;
    }
    if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(mapId)) {
      const eastRoute15Exit = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;
        return /MAP_ROUTE15\b|route\s*15/iu.test(text)
          && /:11:6\b|:11:7\b|"x":11/iu.test(text)
          && !/MAP_ROUTE15_WEST_ENTRANCE_2F|2f|no reachable|cannot/iu.test(text);
      });
      if (eastRoute15Exit) return eastRoute15Exit;
    }
    if (/MAP_ROUTE15\b|ROUTE\s*15/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const westEntrance = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance/iu.test(text)
          && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
      });
      if (westEntrance && parsed.x !== null && parsed.x <= 10) return westEntrance;
      const route14 = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*14|MAP_ROUTE14/iu.test(text)
          && !/fuchsia|MAP_FUCHSIA_CITY|west entrance|MAP_ROUTE15_WEST_ENTRANCE|no reachable|cannot/iu.test(text);
      });
      if (route14) return route14;
      const east = enabled.find((option) => option.label === 'Walk east');
      if (east) return east;
    }
    if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const route13 = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*13|MAP_ROUTE13/iu.test(text)
          && !/route\s*15|MAP_ROUTE15|no reachable|cannot/iu.test(text);
      });
      if (route13) return route13;
      const north = enabled.find((option) => option.label === 'Walk north');
      if (north) return north;
    }
    if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.x !== null && parsed.x < 55) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      const route12 = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*12|MAP_ROUTE12|lavender/iu.test(text)
          && !/route\s*14|MAP_ROUTE14|fuchsia|no reachable|cannot/iu.test(text);
      });
      if (route12) return route12;
      const east = enabled.find((option) => option.label === 'Walk east');
      if (east) return east;
    }
    if (/MAP_ROUTE12\b|ROUTE\s*12/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.y !== null && parsed.y > 1) {
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      const lavender = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /lavender|MAP_LAVENDER_TOWN/iu.test(text)
          && !/pokemon tower|MAP_POKEMON_TOWER|no reachable|cannot/iu.test(text);
      });
      if (lavender) return lavender;
    }
    if (/MAP_ROUTE12_NORTH_ENTRANCE_1F\b/iu.test(mapId)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      if (parsed.y !== null && parsed.y < 11) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      const southRoute12Exit = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;
        return /MAP_ROUTE12\b|route\s*12/iu.test(text)
          && /:5:11(?:\b|$)|:6:11(?:\b|$)/iu.test(text)
          && !/no reachable|cannot/iu.test(text);
      });
      const lavenderExit = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_LAVENDER_TOWN\b|lavender/iu.test(text)
          && !/MAP_ROUTE12\b|route\s*12|no reachable|cannot/iu.test(text);
      });
      if (lavenderExit) return lavenderExit;
      if (southRoute12Exit) return southRoute12Exit;
      const north = enabled.find((option) => option.label === 'Walk north');
      if (north) return north;
    }
    if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const westProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*8|MAP_ROUTE8|saffron|MAP_SAFFRON_CITY|underground|MAP_UNDERGROUND_PATH|celadon/iu.test(text)
          && !/pokemon tower|MAP_POKEMON_TOWER|volunteer|pokemon house|route\s*10|MAP_ROUTE10|no reachable|cannot/iu.test(text);
      });
      if (westProgress) return westProgress;
    }
    if (/MAP_POKEMON_TOWER_1F\b/iu.test(mapId)) {
      const lavender = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN\b|lavender town/iu);
      if (lavender) return lavender;
    }
    if (/MAP_POKEMON_TOWER_2F\b/iu.test(mapId)) {
      const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_1F|Pokemon Tower 1f/iu);
      if (lowerFloor) return lowerFloor;
    }
    if (/MAP_POKEMON_TOWER_3F\b/iu.test(mapId)) {
      const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_2F|Pokemon Tower 2f/iu);
      if (lowerFloor) return lowerFloor;
    }
    if (/MAP_POKEMON_TOWER_4F\b/iu.test(mapId)) {
      const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_3F|Pokemon Tower 3f/iu);
      if (lowerFloor) return lowerFloor;
    }
    if (/MAP_POKEMON_TOWER_5F\b/iu.test(mapId)) {
      const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_4F|Pokemon Tower 4f/iu);
      if (lowerFloor) return lowerFloor;
    }
    if (/MAP_POKEMON_TOWER_6F\b/iu.test(mapId)) {
      const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_5F|Pokemon Tower 5f/iu);
      if (lowerFloor) return lowerFloor;
    }
    if (/MAP_POKEMON_TOWER_7F\b/iu.test(mapId)) {
      const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_6F|Pokemon Tower 6f/iu);
      if (lowerFloor) return lowerFloor;
    }
    if (/MAP_ROUTE8_WEST_ENTRANCE\b/iu.test(mapId)) {
      if (!hasTea) {
        const route8Exit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE8\b|Exit to Route8|route\s*8/iu.test(text)
            && !/MAP_SAFFRON_CITY|saffron|guard|no reachable|cannot/iu.test(text);
        });
        if (route8Exit) return route8Exit;
      }
      const saffronExit = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_SAFFRON_CITY\b|saffron/iu.test(text)
          && !/MAP_ROUTE8\b|route\s*8|no reachable|cannot/iu.test(text);
      });
      if (saffronExit) return saffronExit;
    }
    if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (hasTea) {
        const saffron = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /saffron|MAP_SAFFRON_CITY|MAP_ROUTE8_WEST_ENTRANCE/iu.test(text)
            && !/lavender|MAP_LAVENDER_TOWN|celadon|MAP_CELADON_CITY|underground path east entrance|MAP_UNDERGROUND_PATH_EAST_ENTRANCE|no reachable|cannot/iu.test(text);
        });
        if (saffron) return saffron;
      }
      const westProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /underground|celadon|MAP_UNDERGROUND_PATH|MAP_ROUTE8_WEST_ENTRANCE|MAP_CELADON_CITY/iu.test(text)
          && !/lavender|MAP_LAVENDER_TOWN|no reachable|cannot/iu.test(text);
      });
      if (westProgress) return westProgress;
    }
    if (/MAP_UNDERGROUND_PATH_EAST_ENTRANCE\b/iu.test(mapId)) {
      const tunnel = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL|east[-_\s]*west tunnel|underground path tunnel/iu);
      if (tunnel) return tunnel;
    }
    if (/MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL\b/iu.test(mapId)) {
      const westEntrance = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_UNDERGROUND_PATH_WEST_ENTRANCE|west entrance/iu.test(text)
          && !/MAP_UNDERGROUND_PATH_EAST_ENTRANCE|east entrance/iu.test(text);
      });
      if (westEntrance) return westEntrance;
    }
    if (/MAP_UNDERGROUND_PATH_WEST_ENTRANCE\b/iu.test(mapId)) {
      const route7Exit = enabledOptionMatching(enabled, /MAP_ROUTE7\b|route\s*7/iu);
      if (route7Exit) return route7Exit;
    }
    if (/MAP_ROUTE7\b|ROUTE\s*7/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (hasTea) {
        const saffron = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /saffron|MAP_SAFFRON_CITY|MAP_ROUTE7_EAST_ENTRANCE/iu.test(text)
            && !/celadon|MAP_CELADON_CITY|underground|MAP_UNDERGROUND_PATH|no reachable|cannot/iu.test(text);
        });
        if (saffron) return saffron;
      }
      const celadon = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /celadon|MAP_CELADON_CITY/iu.test(text)
          && !/underground|MAP_UNDERGROUND_PATH|saffron|MAP_SAFFRON_CITY|no reachable|cannot/iu.test(text);
      });
      if (celadon) return celadon;
    }
    if (/MAP_CELADON_CITY_CONDOMINIUMS_1F\b/iu.test(mapId)) {
      if (!hasTea) {
        const teaWoman = enabledOptionMatching(enabled, /TeaWoman|tea woman|old woman|OBJ_EVENT_GFX_OLD_WOMAN|CeladonCity[_\s-]*Condominiums[_\s-]*1F[_\s-]*ObjectEvent[_\s-]*TeaWoman/iu);
        if (teaWoman) return teaWoman;
      }
      const exitCondominiums = enabledOptionMatching(enabled, /MAP_CELADON_CITY\b|exit to celadon|celadon city/iu);
      if (exitCondominiums) return exitCondominiums;
    }
    if (/MAP_CELADON_CITY\b|CELADON CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (!hasTea) {
        const condominiums = enabledOptionMatching(enabled, /MAP_CELADON_CITY_CONDOMINIUMS_1F|condominiums|mansion/iu);
        if (condominiums) return condominiums;
      }
      const route7 = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*7|MAP_ROUTE7|saffron|MAP_SAFFRON_CITY/iu.test(text)
          && !/game corner|rocket hideout|route\s*16|MAP_ROUTE16|gym|MAP_CELADON_CITY_GYM|no reachable|cannot/iu.test(text);
      });
      if (route7) return route7;
    }
    if (/MAP_ROUTE7_EAST_ENTRANCE\b/iu.test(mapId)) {
      if (!hasTea) {
        const route7Exit = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE7\b|route\s*7/iu.test(text)
            && !/MAP_SAFFRON_CITY|saffron|guard|no reachable|cannot/iu.test(text);
        });
        if (route7Exit) return route7Exit;
      }
      const saffronExit = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_SAFFRON_CITY|saffron/iu.test(text)
          && !/MAP_ROUTE7\b|route\s*7|no reachable|cannot/iu.test(text);
      });
      if (saffronExit) return saffronExit;
    }
  }
  if (!hasCascadeBadge && !preCascadeSsAnneTraining) {
    const misty = enabled.find((option) => /CeruleanCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Misty|LOCALID[_\s-]*MISTY|talk-to:.*misty/iu.test(semanticOptionText(option)));
    if (misty) return misty;
  }
  const parcelActive = context.oakParcelReceived || snapshotHasOakParcel(snapshot);
  if (parcelActive && /PALLET TOWN/iu.test(snapshot.summary)) {
    const professorOak = enabledOptionMatching(enabled, /LOCALID[_\s-]*OAKS[_\s-]*LAB[_\s-]*PROF[_\s-]*OAK|\bPROF[._\s-]*OAK\b/iu);
    const labExit = enabledOptionMatching(enabled, /(?:^|\n)Exit to Pallet Town\b|MAP_PALLET_TOWN/iu);
    if (professorOak && labExit) return professorOak;
  }
  if (parcelActive) {
    context.oakParcelReceived = true;
    context.parcelPickupNeeded = false;
    const parcelDeliveryAction = /VIRIDIAN CITY/iu.test(snapshot.summary)
      ? enabledOptionMatching(enabled, /route\s*1|MAP_ROUTE1/iu)
      : /ROUTE\s*1/iu.test(snapshot.summary)
        ? enabledOptionMatching(enabled, /pallet town|MAP_PALLET_TOWN/iu)
        : /PALLET TOWN/iu.test(snapshot.summary)
          ? enabledOptionMatching(enabled, /oak'?s lab|professor oak|MAP_PALLET_TOWN_PROFESSOR_OAKS_LAB/iu)
          : null;
    if (parcelDeliveryAction) return parcelDeliveryAction;
    const professorOak = enabledOptionMatching(enabled, /LOCALID[_\s-]*OAKS[_\s-]*LAB[_\s-]*PROF[_\s-]*OAK|\bPROF[._\s-]*OAK\b/iu);
    if (professorOak) return professorOak;
  }
  if (context.starterChosen && !parcelActive && /PALLET TOWN/iu.test(snapshot.summary)) {
    const route1 = enabledOptionMatching(enabled, /route\s*1|MAP_ROUTE1/iu);
    if (route1) return route1;
  }
  if (context.starterChosen
    && !parcelActive
    && !context.parcelPickupNeeded
    && !context.boulderBadgeEarned
    && !snapshotHasBoulderBadge(snapshot)) {
    if (/^MAP_VIRIDIAN_CITY_POKEMON_CENTER_1F$/iu.test(currentMapId)) {
      const exitCenter = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /exit to viridian city|MAP_VIRIDIAN_CITY\b|viridian city/iu.test(text)
          && !/nurse|gentleman|link|union|wireless|sign|no reachable|cannot/iu.test(text);
      });
      if (exitCenter) return exitCenter;
    }
    if (/^MAP_VIRIDIAN_CITY$/iu.test(currentMapId)) {
      const route2 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /route\s*2|MAP_ROUTE2/iu.test(text)
          && !/pokemon center|pok[eé]mon center|mart|gym|route\s*(?:1|22)|MAP_ROUTE(?:1|22)|no reachable|cannot/iu.test(text);
      });
      if (route2) return route2;
      if (parsedPosition.y !== null && parsedPosition.y > 0) {
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
    }
    if (/^MAP_VIRIDIAN_CITY_MART$/iu.test(currentMapId)) {
      const leaveShop = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /see ya|stop buying|leave shop|exit to viridian city|MAP_VIRIDIAN_CITY\b/iu.test(text)
          && !/^BUY items|Buy [A-Z0-9é .'-]+ -|confirm transaction/iu.test(option.label);
      });
      if (leaveShop) return leaveShop;
    }
  }
  if (!snapshotHasBoulderBadge(snapshot)
    && /^MAP_PEWTER_CITY_POKEMON_CENTER_1F$/iu.test(currentMapId)) {
    const y = snapshot.debug?.player?.y ?? snapshot.debug?.player?.tile?.y ?? parsedPosition.y;
    const nurse = enabledOptionMatching(enabled, /LOCALID[_\s-]*PEWTER[_\s-]*NURSE|pewter nurse|nurse/iu);
    if (nurse) return nurse;
    if (y !== null && y > 3) {
      const north = enabled.find((option) =>
        option.action?.target === 'north'
        || /overworld:move:north|move north|walk north/iu.test(semanticOptionText(option))
      );
      if (north) return north;
    }
    if (y !== null && y <= 3) {
      const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
      if (interact) return interact;
    }
  }
  if (!context.boulderBadgeEarned && context.preBrockHealNeeded) {
    const mapId = mapIdFromSnapshot(snapshot);
    const inPewterCenter = /MAP_PEWTER_CITY_POKEMON_CENTER_1F|Pewter City Pokemon Center/iu.test(`${mapId}\n${snapshot.details ?? ''}`);
    const inPewterArea = /MAP_PEWTER_CITY\b|PEWTER CITY|MAP_ROUTE2\b|ROUTE\s*2/iu.test(`${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`);
    if (inPewterCenter) {
      const tile = /tile\s+(\d+),(\d+)/iu.exec(snapshot.details ?? '');
      const y = tile
        ? Number.parseInt(tile[2], 10)
        : snapshot.debug?.player?.y ?? snapshot.debug?.player?.tile?.y ?? parsedPosition.y;
      if (y !== null && y > 3) {
        const north = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /walk north|move north|overworld:move:north|\bnorth\b/iu.test(text)
            && !/npc|door|warp|2f|no reachable|cannot/iu.test(text);
        });
        if (north) return north;
      }
      const nurseAtCounter = enabledOptionMatching(enabled, /LOCALID[_\s-]*PEWTER[_\s-]*NURSE|nurse/iu);
      if (nurseAtCounter) return nurseAtCounter;
      if (y !== null && y <= 3) {
        const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
        if (interact) return interact;
      }
    }
    const nurse = enabledOptionMatching(enabled, /LOCALID[_\s-]*PEWTER[_\s-]*NURSE|nurse/iu);
    if (nurse) return nurse;
    if (inPewterArea) {
      const center = enabledOptionMatching(enabled, /pokemon center|pok[eé]mon center|MAP_PEWTER_CITY_POKEMON_CENTER_1F/iu);
      if (center) return center;
    }
    const exitGym = enabledOptionMatching(enabled, /exit to pewter city|MAP_PEWTER_CITY/iu);
    if (exitGym && enabled.some((option) => /brock|PewterCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Brock/iu.test(`${option.label}\n${option.description}\n${option.action?.target ?? ''}`))) {
      return exitGym;
    }
    if (/MAP_PEWTER_CITY_POKEMON_CENTER_1F/iu.test(mapId)) {
      const centerExit = enabledOptionMatching(enabled, /exit to pewter city|MAP_PEWTER_CITY/iu);
      if (centerExit) return centerExit;
    }
    if (/MAP_PEWTER_CITY_GYM/iu.test(mapId)) {
      const debugExitGym = enabledOptionMatching(enabled, /exit to pewter city|MAP_PEWTER_CITY/iu);
      if (debugExitGym) return debugExitGym;
    }
    if (/MAP_PEWTER_CITY$/iu.test(mapId)) {
      const center = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /pokemon center|pok[eé]mon center|MAP_PEWTER_CITY_POKEMON_CENTER_1F/iu.test(text)
          && !/route\s*3|MAP_ROUTE3|museum|mart|no reachable|cannot/iu.test(text);
      });
      if (center) return center;
    }
  }
  if (!context.boulderBadgeEarned && !context.preBrockHealNeeded) {
    const mapId = mapIdFromSnapshot(snapshot);
    if (/MAP_PEWTER_CITY_POKEMON_CENTER_1F|Pewter City Pokemon Center/iu.test(`${mapId}\n${snapshot.details ?? ''}`)) {
      const exitCenter = enabledOptionMatching(enabled, /exit to pewter city|MAP_PEWTER_CITY/iu);
      if (exitCenter) return exitCenter;
    }
  }
  if (!context.boulderBadgeEarned) {
    const brock = enabledOptionMatching(enabled, /brock|PewterCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Brock/iu);
    if (brock) return brock;
  }
  if (!context.boulderBadgeEarned && /PEWTER CITY/iu.test(snapshot.summary)) {
    const pewterGym = enabledOptionMatching(enabled, /pewter (?:city )?gym|MAP_PEWTER_CITY_GYM/iu);
    if (pewterGym) return pewterGym;
  }
  if (/PEWTER CITY/iu.test(snapshot.summary)) {
    const pewterCenterExit = enabledOptionMatching(enabled, /exit to pewter city|MAP_PEWTER_CITY/iu);
    if (pewterCenterExit && enabled.some((option) => /PEWTER[_\s-]*NURSE|PokemonCenter|POK[eé]MON CENTER/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`))) {
      return pewterCenterExit;
    }
    const route3 = enabledOptionMatching(enabled, /route\s*3|MAP_ROUTE3/iu);
    if (route3) return route3;
  }
  if (!context.boulderBadgeEarned && /PEWTER (?:CITY )?GYM/iu.test(snapshot.summary)) {
    const brock = enabledOptionMatching(enabled, /brock|gym leader|trainer_brock|PewterCity_Gym_ObjectEvent_Brock/iu);
    if (brock) return brock;
  }
  if (context.boulderBadgeEarned && /PEWTER (?:CITY )?GYM/iu.test(snapshot.summary)) {
    const exitGym = enabledOptionMatching(enabled, /exit to pewter city|MAP_PEWTER_CITY/iu);
    if (exitGym) return exitGym;
  }
  if (!hasCascadeBadge && /MAP_CERULEAN_CITY_GYM/iu.test(mapIdFromSnapshot(snapshot))) {
    if (preCascadeSsAnneTraining || (!context.billPcDone && !snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET'))) {
      const exitGym = enabledOptionMatching(enabled, /exit to cerulean city|MAP_CERULEAN_CITY/iu);
      if (exitGym) return exitGym;
    }
    const misty = enabledOptionMatching(enabled, /misty|CeruleanCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Misty/iu);
    if (misty) return misty;
  }
  if (!hasCascadeBadge
    && (context.billPcDone || snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET'))
    && /^MAP_CERULEAN_CITY_POKEMON_CENTER_1F$/iu.test(mapIdFromSnapshot(snapshot))) {
    const exitCenter = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /exit to cerulean city|MAP_CERULEAN_CITY\b|map-cerulean-city:/iu.test(text)
        && !/pokemon center 2f|MAP_CERULEAN_CITY_POKEMON_CENTER_2F|nurse|npc|no reachable|cannot/iu.test(text);
    });
    if (exitCenter) return exitCenter;
  }
  if (!hasCascadeBadge
    && !context.billPcDone
    && !snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')
    && /^MAP_CERULEAN_CITY_POKEMON_CENTER_1F$/iu.test(mapIdFromSnapshot(snapshot))) {
    if (snapshotPartyNeedsHealing(snapshot, 1)) {
      const nurse = enabledOptionMatching(enabled, /nurse|LOCALID[_\s-]*CERULEAN[_\s-]*NURSE/iu);
      if (nurse) return nurse;
      const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
      if (interact) return interact;
    }
    const exitCenter = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /exit to cerulean city|MAP_CERULEAN_CITY\b|map-cerulean-city:/iu.test(text)
        && !/pokemon center 2f|MAP_CERULEAN_CITY_POKEMON_CENTER_2F|nurse|npc|no reachable|cannot/iu.test(text);
    });
    if (exitCenter) return exitCenter;
  }
  if (!hasCascadeBadge && /^MAP_CERULEAN_CITY$/iu.test(mapIdFromSnapshot(snapshot))) {
    if (preCascadeSsAnneTraining) {
      const southProgress = enabledOptionMatching(enabled, /route\s*5|route\s*6|vermilion|s\.s\. anne|underground|MAP_ROUTE5|MAP_ROUTE6|MAP_VERMILION_CITY|MAP_SSANNE|MAP_UNDERGROUND_PATH/iu);
      if (southProgress) return southProgress;
      const burgledHouse = enabledOptionMatching(enabled, /MAP_CERULEAN_CITY_HOUSE2\b|burgled|robbed|house2/iu);
      if (burgledHouse) return burgledHouse;
      const walkSouth = enabled.find((option) => option.label === 'Walk south');
      if (walkSouth) return walkSouth;
    }
    if (!context.billPcDone
      && !snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')
      && snapshotPartyNeedsHealing(snapshot, 0.75)) {
      const center = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /pokemon center|pok[eé]mon center|MAP_CERULEAN_CITY_POKEMON_CENTER_1F/iu.test(text)
          && !/mart|gym|bike shop|house|route\s*(?:4|24)|MAP_ROUTE(?:4|24)|no reachable|cannot/iu.test(text);
      });
      if (center) return center;
    }
    if (!context.billPcDone && !snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')) {
      const rivalVisible = enabled.some((option) => /LOCALID[_\s-]*CERULEAN[_\s-]*RIVAL|localid-cerulean-rival/iu.test(semanticOptionText(option)));
      const player = snapshot.debug?.player ?? parsedPositionFromSummary(snapshot.summary);
      if (rivalVisible && player && typeof player.x === 'number' && typeof player.y === 'number' && player.x >= 22 && player.x <= 24) {
        if (player.y === 6) {
          const walkSouth = enabled.find((option) => option.label === 'Walk south');
          if (walkSouth) return walkSouth;
        }
        if (player.y === 7) {
          const walkNorth = enabled.find((option) => option.label === 'Walk north');
          if (walkNorth) return walkNorth;
        }
      }
      const route24 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE24\b|route\s*24|nugget|rival/iu.test(text)
          && !/mart|pokemon center|bike shop|house|MAP_CERULEAN_CITY_MART|no reachable|cannot/iu.test(text);
      });
      if (route24) return route24;
    }
    const gym = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_CERULEAN_CITY_GYM\b|cerulean (?:city )?gym/iu.test(text)
        && !/mart|pokemon center|bike shop|house|route\s*(?:4|24)|MAP_ROUTE(?:4|24)|no reachable|cannot/iu.test(text);
    });
    if (gym) return gym;
    const route24 = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE24\b|route\s*24|nugget|rival/iu.test(text)
        && !/mart|pokemon center|bike shop|house|MAP_CERULEAN_CITY_MART|no reachable|cannot/iu.test(text);
    });
    if (route24) return route24;
  }
  if (!hasCascadeBadge
    && /MAP_ROUTE24|ROUTE\s*24|MAP_ROUTE25|ROUTE\s*25|MAP_ROUTE25_SEA_COTTAGE|SEA COTTAGE/iu.test(`${mapIdFromSnapshot(snapshot)}\n${snapshot.summary}`)) {
    const mapId = mapIdFromSnapshot(snapshot);
    if (context.billPcDone || snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')) {
      if (/MAP_ROUTE25_SEA_COTTAGE/iu.test(mapId)) {
        const exitCottage = enabledOptionMatching(enabled, /exit to route25|MAP_ROUTE25\b/iu);
        if (exitCottage) return exitCottage;
      }
      if (/MAP_ROUTE25|ROUTE\s*25|MAP_ROUTE25_SEA_COTTAGE|SEA COTTAGE/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route24 = enabled.find((option) => /MAP_ROUTE24\b/iu.test(option.action?.target ?? '') || /route\s*24/iu.test(semanticOptionText(option)));
        if (route24) return route24;
      }
      const cerulean = enabled.find((option) => /MAP_CERULEAN_CITY\b/iu.test(option.action?.target ?? '') || /cerulean/iu.test(semanticOptionText(option)));
      if (cerulean) return cerulean;
    }
    if (context.billPcNeeded && /MAP_ROUTE25_SEA_COTTAGE/iu.test(mapId)) {
      const computer = enabled.find((option) => /Route25[_\s-]*SeaCottage[_\s-]*EventScript[_\s-]*Computer|route25-seacottage-eventscript-computer/iu.test(semanticOptionText(option)));
      if (computer) return computer;
      const player = snapshot.debug?.player ?? parsedPositionFromSummary(snapshot.summary);
      if (player && typeof player.x === 'number' && typeof player.y === 'number') {
        if (player.x > 4) return enabled.find((option) => option.label === 'Walk west') ?? enabled[0];
        if (player.x < 4) return enabled.find((option) => option.label === 'Walk east') ?? enabled[0];
        if (player.y > 6) return enabled.find((option) => option.label === 'Walk north') ?? enabled[0];
        if (player.y < 6) return enabled.find((option) => option.label === 'Walk south') ?? enabled[0];
      }
      const interact = enabled.find((option) => option.label === 'Inspect object')
        ?? enabled.find((option) => option.label === 'Interact with what is ahead');
      if (interact) return interact;
    }
    const onRoute24 = /MAP_ROUTE24|ROUTE\s*24/iu.test(`${mapId}\n${snapshot.summary}`);
    const onRoute25 = /MAP_ROUTE25|ROUTE\s*25/iu.test(`${mapId}\n${snapshot.summary}`);
    const route25 = onRoute24
      ? enabled.find((option) => /MAP_ROUTE25\b/iu.test(option.action?.target ?? '') || /route\s*25/iu.test(semanticOptionText(option)))
      : onRoute25
        ? enabled.find((option) => /MAP_ROUTE25_SEA_COTTAGE\b/iu.test(option.action?.target ?? '') || /sea cottage/iu.test(semanticOptionText(option)))
        : enabledOptionMatching(enabled, /sea cottage|MAP_ROUTE25_SEA_COTTAGE/iu);
    if (route25) return route25;
    const billProgress = enabled.find((option) => {
      const text = semanticOptionText(option);
      if (context.route24RocketRecruitmentDone && /LOCALID[_\s-]*ROUTE24[_\s-]*ROCKET|localid-route24-rocket/iu.test(text)) return false;
      if (onRoute25 && /MAP_ROUTE24\b|route\s*24/iu.test(text)) return false;
      return /bill|clefairy|nugget|trainer|rival|rocket/iu.test(text);
    });
    if (billProgress) return billProgress;
  }
  if (hasCascadeBadge && /MAP_CERULEAN_CITY_GYM/iu.test(mapIdFromSnapshot(snapshot))) {
    const exitGym = enabledOptionMatching(enabled, /exit to cerulean city|MAP_CERULEAN_CITY/iu);
    if (exitGym) return exitGym;
  }
  if (/S\.S\.\s*ANNE/iu.test(snapshot.summary) && !actualCutHm) {
    const oneF = enabledOptionMatching(enabled, /MAP_SSANNE_1F_CORRIDOR|map-ssanne-1f-corridor|ssanne[-_\s]*1f[-_\s]*corridor/iu);
    if (oneF) return oneF;
  }
  if ((/MAP_SSANNE_EXTERIOR\b/iu.test(currentMapId)
    || /S\.S\.\s*ANNE, facing \w+ at 32,\s*5\./iu.test(snapshot.summary))
    && !actualCutHm) {
    const oneF = enabledOptionMatching(enabled, /MAP_SSANNE_1F_CORRIDOR|map-ssanne-1f-corridor|ssanne[-_\s]*1f[-_\s]*corridor/iu);
    if (oneF) return oneF;
  }
  if ((hasCascadeBadge || preCascadeSsAnneTraining || (!hasCascadeBadge && actualCutHm)) && !hasThunderBadge) {
    const mapId = mapIdFromSnapshot(snapshot);
    if (!hasCascadeBadge && actualCutHm) {
      if (/MAP_VERMILION_CITY_(?!GYM\b)/iu.test(mapId)) {
        const exitInterior = enabledOptionMatching(enabled, /exit to vermilion city|MAP_VERMILION_CITY\b/iu);
        if (exitInterior) return exitInterior;
      }
      if (/MAP_VERMILION_CITY\b|VERMILION CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const northRoute = enabledOptionMatching(enabled, /route\s*6|route\s*5|cerulean|MAP_ROUTE6|MAP_ROUTE5|MAP_CERULEAN_CITY/iu);
        if (northRoute) return northRoute;
      }
      if (/MAP_ROUTE6\b|ROUTE\s*6/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const northProgress = enabledOptionMatching(enabled, /underground|route\s*5|cerulean|MAP_UNDERGROUND_PATH|MAP_ROUTE5|MAP_CERULEAN_CITY/iu);
        if (northProgress) return northProgress;
      }
      if (/MAP_UNDERGROUND_PATH_SOUTH_ENTRANCE\b/iu.test(mapId)) {
        const tunnel = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_NORTH_SOUTH_TUNNEL/iu);
        if (tunnel) return tunnel;
      }
      if (/MAP_UNDERGROUND_PATH_NORTH_SOUTH_TUNNEL\b/iu.test(mapId)) {
        const northEntrance = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_NORTH_ENTRANCE/iu);
        if (northEntrance) return northEntrance;
      }
      if (/MAP_UNDERGROUND_PATH_NORTH_ENTRANCE\b/iu.test(mapId)) {
        const route5Exit = enabledOptionMatching(enabled, /MAP_ROUTE5\b|route\s*5/iu);
        if (route5Exit) return route5Exit;
      }
      if (/MAP_ROUTE5\b|ROUTE\s*5/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const cerulean = enabledOptionMatching(enabled, /cerulean|MAP_CERULEAN_CITY/iu);
        if (cerulean) return cerulean;
      }
    }
    const ssAnneCaptain = !actualCutHm
      ? enabled.find((option) => /localid-ss-anne-captain|ssanne.*captain|captain/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`))
      : null;
    if (ssAnneCaptain) return ssAnneCaptain;
    if (hasCascadeBadge && context.postCascadeCeruleanHealNeeded && /MAP_CERULEAN_CITY_POKEMON_CENTER_1F/iu.test(mapId)) {
      const nurse = enabledOptionMatching(enabled, /nurse|LOCALID[_\s-]*CERULEAN[_\s-]*NURSE/iu);
      if (nurse) return nurse;
      const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
      if (interact) return interact;
    }
    if (/MAP_CERULEAN_CITY_(?!GYM\b)/iu.test(mapId)) {
      if (/MAP_CERULEAN_CITY_HOUSE2\b/iu.test(mapId) && (hasSsTicket || context.billPcDone)) {
        const rearExit = enabled.find((option) => /:4:1\b/iu.test(option.id) || /destWarpId"?:\s*9/iu.test(JSON.stringify(option.action?.value ?? '')));
        if (rearExit) return rearExit;
      }
      const exitInterior = enabledOptionMatching(enabled, /exit to cerulean city|MAP_CERULEAN_CITY\b/iu);
      if (exitInterior) return exitInterior;
    }
    if (/MAP_CERULEAN_CITY$/iu.test(mapId) || /CERULEAN CITY/iu.test(snapshot.summary)) {
      if (hasCascadeBadge && context.postCascadeCeruleanHealNeeded) {
        const center = enabledOptionMatching(enabled, /pokemon center|pok[eé]mon center|MAP_CERULEAN_CITY_POKEMON_CENTER_1F/iu);
        if (center) return center;
      }
      const southProgress = enabledOptionMatching(enabled, /route\s*5|route\s*6|vermilion|s\.s\. anne|MAP_ROUTE5|MAP_ROUTE6|MAP_VERMILION_CITY|MAP_SS_ANNE/iu);
      if (southProgress) return southProgress;
      if (hasSsTicket || context.billPcDone) {
        const burgledHouse = enabledOptionMatching(enabled, /MAP_CERULEAN_CITY_HOUSE2\b|burgled|robbed|house2/iu);
        if (burgledHouse) return burgledHouse;
      }
      const billProgress = enabledOptionMatching(enabled, /route\s*24|route\s*25|nugget|bill|sea cottage|MAP_ROUTE24|MAP_ROUTE25|MAP_ROUTE25_SEA_COTTAGE/iu);
      if (!hasSsTicket && billProgress) return billProgress;
      const walkSouth = enabled.find((option) => option.label === 'Walk south');
      if (walkSouth) return walkSouth;
    }
    if (/MAP_ROUTE24|ROUTE\s*24|MAP_ROUTE25|ROUTE\s*25|MAP_ROUTE25_SEA_COTTAGE|SEA COTTAGE/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (/MAP_ROUTE25_SEA_COTTAGE/iu.test(mapId) && (hasSsTicket || context.billPcDone)) {
        const exitCottage = enabledOptionMatching(enabled, /exit to route25|MAP_ROUTE25\b/iu);
        if (exitCottage) return exitCottage;
      }
      if (hasSsTicket) {
        const vermilionRoute = enabledOptionMatching(enabled, /cerulean|route\s*5|route\s*6|vermilion|MAP_CERULEAN_CITY|MAP_ROUTE5|MAP_ROUTE6|MAP_VERMILION_CITY/iu);
        if (vermilionRoute) return vermilionRoute;
        if (/MAP_ROUTE25|ROUTE\s*25/iu.test(`${mapId}\n${snapshot.summary}`)) {
          const route24 = enabled.find((option) => /MAP_ROUTE24\b/iu.test(option.action?.target ?? '') || /route\s*24/iu.test(`${option.label}\n${option.description}`));
          if (route24) return route24;
        }
        if (/MAP_ROUTE24|ROUTE\s*24/iu.test(`${mapId}\n${snapshot.summary}`)) {
          const cerulean = enabled.find((option) => /MAP_CERULEAN_CITY\b/iu.test(option.action?.target ?? '') || /cerulean/iu.test(`${option.label}\n${option.description}`));
          if (cerulean) return cerulean;
        }
      }
      if (context.billPcNeeded && /MAP_ROUTE25_SEA_COTTAGE/iu.test(mapId)) {
        const computer = enabled.find((option) => /Route25[_\s-]*SeaCottage[_\s-]*EventScript[_\s-]*Computer|route25-seacottage-eventscript-computer/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
        if (computer) return computer;
        const parsedPlayer = parsedPositionFromSummary(snapshot.summary);
        const player = snapshot.debug?.player ?? parsedPlayer;
        if (player && typeof player.x === 'number' && typeof player.y === 'number') {
          if (player.x > 4) {
            const west = enabled.find((option) => option.label === 'Walk west');
            if (west) return west;
          }
          if (player.x < 4) {
            const east = enabled.find((option) => option.label === 'Walk east');
            if (east) return east;
          }
          if (player.y > 6) {
            const north = enabled.find((option) => option.label === 'Walk north');
            if (north) return north;
          }
          if (player.y < 6) {
            const south = enabled.find((option) => option.label === 'Walk south');
            if (south) return south;
          }
          if (player.facing !== 'up') {
            const north = enabled.find((option) => option.label === 'Walk north');
            if (north) return north;
            if (player.x === 4 && player.y === 6) {
              const south = enabled.find((option) => option.label === 'Walk south');
              if (south) return south;
            }
          }
        } else {
          const west = enabled.find((option) => option.label === 'Walk west');
          if (west) return west;
        }
        const interact = enabled.find((option) => option.label === 'Inspect object')
          ?? enabled.find((option) => option.label === 'Interact with what is ahead');
        if (interact) return interact;
      }
      const onRoute24 = /MAP_ROUTE24|ROUTE\s*24/iu.test(`${mapId}\n${snapshot.summary}`);
      const onRoute25 = /MAP_ROUTE25|ROUTE\s*25/iu.test(`${mapId}\n${snapshot.summary}`);
      if (context.billPcDone && onRoute25) {
        const route24 = enabled.find((option) => /MAP_ROUTE24\b/iu.test(option.action?.target ?? '') || /route\s*24/iu.test(`${option.label}\n${option.description}`));
        if (route24) return route24;
      }
      if (context.billPcDone && onRoute24) {
        const cerulean = enabled.find((option) => /MAP_CERULEAN_CITY\b/iu.test(option.action?.target ?? '') || /cerulean/iu.test(`${option.label}\n${option.description}`));
        if (cerulean) return cerulean;
      }
      const route25 = onRoute24
        ? enabled.find((option) => /MAP_ROUTE25\b/iu.test(option.action?.target ?? '') || /route\s*25/iu.test(`${option.label}\n${option.description}`))
        : onRoute25
          ? enabled.find((option) => /MAP_ROUTE25_SEA_COTTAGE\b/iu.test(option.action?.target ?? '') || /sea cottage/iu.test(`${option.label}\n${option.description}`))
          : enabledOptionMatching(enabled, /sea cottage|MAP_ROUTE25_SEA_COTTAGE/iu);
      if (route25) return route25;
      const billProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        if (context.route24RocketRecruitmentDone && /LOCALID[_\s-]*ROUTE24[_\s-]*ROCKET|localid-route24-rocket/iu.test(text)) return false;
        if (onRoute25 && /MAP_ROUTE24\b|route\s*24/iu.test(text)) return false;
        return /bill|clefairy|nugget|trainer/iu.test(text);
      }) ?? (onRoute25 ? null : enabledOptionMatching(enabled, /route\s*24|MAP_ROUTE24/iu));
      if (billProgress) return billProgress;
    }
    if (/MAP_ROUTE5|ROUTE\s*5|MAP_ROUTE6|ROUTE\s*6|MAP_UNDERGROUND_PATH/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (/MAP_UNDERGROUND_PATH_NORTH_ENTRANCE\b/iu.test(mapId)) {
        const tunnel = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_NORTH_SOUTH_TUNNEL/iu);
        if (tunnel) return tunnel;
      }
      if (/MAP_UNDERGROUND_PATH_NORTH_SOUTH_TUNNEL\b/iu.test(mapId)) {
        const southEntrance = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_SOUTH_ENTRANCE/iu);
        if (southEntrance) return southEntrance;
      }
      if (/MAP_UNDERGROUND_PATH_SOUTH_ENTRANCE\b/iu.test(mapId)) {
        const route6Exit = enabledOptionMatching(enabled, /MAP_ROUTE6\b|route\s*6/iu);
        if (route6Exit) return route6Exit;
      }
      const vermilionProgress = enabledOptionMatching(enabled, /route\s*6|vermilion|underground|MAP_ROUTE6|MAP_VERMILION_CITY|MAP_UNDERGROUND_PATH/iu);
      if (vermilionProgress) return vermilionProgress;
    }
    if (/MAP_SSANNE|S\.S\.\s*ANNE/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const shipOptionMatching = (pattern) => enabled.find((option) => pattern.test(semanticOptionText(option)));
      if (/MAP_SSANNE_CAPTAINS_OFFICE\b/iu.test(mapId)) {
        const exitCaptain = enabledOptionMatching(enabled, /MAP_SSANNE_2F_CORRIDOR|exit/i);
        if (exitCaptain) return exitCaptain;
      }
      if (!hasCutHm) {
        const forwardShipProgress = shipOptionMatching(/captain|rival|LOCALID_SS_ANNE_RIVAL|MAP_SSANNE_CAPTAINS_OFFICE|MAP_SSANNE_2F_CORRIDOR|ssanne-(?:captains-office|2f-corridor)/iu);
        if (forwardShipProgress) return forwardShipProgress;
        const east = enabledOptionMatching(enabled, /move:east|walk east|\beast\b/iu);
        if (east) return east;
      }
      if (/MAP_SSANNE_2F_CORRIDOR\b/iu.test(mapId)) {
        const target = actualCutHm
          ? shipOptionMatching(/MAP_SSANNE_1F_CORRIDOR|ssanne-1f-corridor/iu)
          : shipOptionMatching(/MAP_SSANNE_CAPTAINS_OFFICE|ssanne-captains-office/iu);
        if (target) return target;
      }
      if (/MAP_SSANNE_1F_CORRIDOR\b/iu.test(mapId)) {
        const target = actualCutHm
          ? shipOptionMatching(/MAP_SSANNE_EXTERIOR|ssanne-exterior/iu)
          : shipOptionMatching(/MAP_SSANNE_2F_CORRIDOR|ssanne-2f-corridor/iu);
        if (target) return target;
      }
      if (/MAP_SSANNE_EXTERIOR\b/iu.test(mapId)) {
        const target = actualCutHm
          ? shipOptionMatching(/MAP_VERMILION_CITY\b|vermilion-city/iu)
          : shipOptionMatching(/MAP_SSANNE_1F_CORRIDOR|ssanne[-_\s]*1f[-_\s]*corridor/iu);
        if (target) return target;
      }
      const shipExitProgress = shipNavigationOption(enabled, actualCutHm
        ? [
          /MAP_SSANNE_EXTERIOR|map-ssanne-exterior|Ssanne Exterior/iu,
          /MAP_VERMILION_CITY\b|map-vermilion-city|vermilion-city/iu,
          /MAP_SSANNE_1F_CORRIDOR|map-ssanne-1f-corridor|ssanne[-_\s]*1f[-_\s]*corridor/iu,
          /MAP_SSANNE_2F_CORRIDOR|map-ssanne-2f-corridor|ssanne[-_\s]*2f[-_\s]*corridor/iu
        ]
        : [
          /MAP_SSANNE_1F_CORRIDOR|map-ssanne-1f-corridor|ssanne[-_\s]*1f[-_\s]*corridor/iu,
          /MAP_SSANNE_2F_CORRIDOR|map-ssanne-2f-corridor|ssanne[-_\s]*2f[-_\s]*corridor/iu,
          /MAP_SSANNE_CAPTAINS_OFFICE|map-ssanne-captains-office|captain/iu,
          /MAP_SSANNE_EXTERIOR|map-ssanne-exterior|Ssanne Exterior/iu
        ]);
      if (shipExitProgress) return shipExitProgress;
      const shipProgress = enabledOptionMatching(enabled, /captain|MAP_SSANNE_CAPTAINS_OFFICE|MAP_SSANNE_2F_CORRIDOR|MAP_SSANNE_1F_CORRIDOR/iu);
      if (shipProgress) return shipProgress;
    }
    if (/MAP_VERMILION_CITY|VERMILION CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      if (!actualCutHm && /^MAP_VERMILION_CITY_POKEMON_CENTER_1F$/iu.test(mapId)) {
        if (snapshotPartyNeedsHealing(snapshot, 0.95)) {
          const nurse = enabledOptionMatching(enabled, /nurse|LOCALID[_\s-]*VERMILION[_\s-]*NURSE/iu);
          if (nurse) return nurse;
          const interact = enabled.find((option) => option.label === 'Interact with what is ahead');
          if (interact) return interact;
        }
        const exitCenter = enabledOptionMatching(enabled, /exit to vermilion city|MAP_VERMILION_CITY\b/iu);
        if (exitCenter) return exitCenter;
      }
      if (hasSsTicket && !actualCutHm && /^MAP_VERMILION_CITY$/iu.test(mapId) && snapshotPartyNeedsHealing(snapshot, 0.9)) {
        const center = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /pokemon center|pok[eé]mon center|MAP_VERMILION_CITY_POKEMON_CENTER_1F/iu.test(text)
            && !/fan club|mart|gym|route|s\.s\.?\s*anne|ssanne|no reachable|cannot/iu.test(text);
        });
        if (center) return center;
      }
      if (hasSsTicket && !actualCutHm && !/MAP_VERMILION_CITY_(?!GYM\b)/iu.test(mapId)) {
        const ssAnne = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /s\.s\.?\s*anne|ssanne|MAP_SSANNE/iu.test(text)
            && !/fan club|pokemon center|pok[eé]mon center|mart|gym|trash|cut tree|ObjectEvent_7|no reachable|cannot/iu.test(text);
        });
        if (ssAnne) return ssAnne;
      }
      const gymTrainer = enabled.find((option) => {
        const target = String(option.action?.target ?? '');
        const match = /VermilionCity_Gym_ObjectEvent_(Baily|Dwayne|Tucker|Surge)/iu.exec(target);
        return match !== null && !context.vermilionGymDefeatedTrainers.has(match[1].toLowerCase());
      });
      if (gymTrainer) return gymTrainer;
      if (/MAP_VERMILION_CITY_GYM\b/iu.test(mapId)) {
        const surge = enabledOptionMatching(enabled, /lt\.?\s*surge|VermilionCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*LtSurge/iu);
        if (surge) return surge;
        const trashCan3 = enabledOptionMatching(enabled, /TrashCan3|trash can3|trash can 3/iu);
        if (!context.vermilionTrashFirstLockFound && trashCan3) return trashCan3;
        const trashCan4 = enabledOptionMatching(enabled, /TrashCan4|trash can4|trash can 4/iu);
        if (context.vermilionTrashFirstLockFound && !context.vermilionTrashSecondLockFound && trashCan4) return trashCan4;
        const inspectTrash = enabled.find((option) => /inspect object|interact with what is ahead/iu.test(option.label));
        if (inspectTrash && (context.vermilionTrashFirstLockFound || /TrashCan[34]|trash can [34]/iu.test(snapshot.summary))) return inspectTrash;
      }
      if (/MAP_VERMILION_CITY_(?!GYM\b)/iu.test(mapId)) {
        const exitInterior = enabledOptionMatching(enabled, /exit to vermilion city|MAP_VERMILION_CITY\b/iu);
        if (exitInterior) return exitInterior;
      }
      const surgeProgress = enabledOptionMatching(enabled, /vermilion (?:city )?gym|lt\.?\s*surge|surge|MAP_VERMILION_CITY_GYM|map-vermilion-city-gym|vermilioncity[-_]gym[-_]objectevent[-_](?:baily|dwayne|tucker|surge)|trash|switch/iu);
      if (surgeProgress) return surgeProgress;
      const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(`${option.id}\n${option.label}\n${option.description}`));
      if (useCut) return useCut;
      const cutTree = enabledOptionMatching(enabled, /CUT_TREE|cut tree|EventScript_CutTree|ObjectEvent_7/iu);
      if (cutTree) return cutTree;
      const player = snapshot.debug?.player ?? {};
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const rawTile = player.tile ?? player;
      const tile = {
        x: Number.isFinite(rawTile.x) ? rawTile.x : parsed.x,
        y: Number.isFinite(rawTile.y) ? rawTile.y : parsed.y
      };
      if (Number.isFinite(tile.y) && tile.y > 24) {
        const north = enabled.find((option) => option.label === 'Walk north');
        if (north) return north;
      }
      if (Number.isFinite(tile.y) && tile.y < 24 && tile.x <= 14) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      if (Number.isFinite(tile.x) && tile.x < 19) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (Number.isFinite(tile.x) && tile.x > 19) {
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
      }
      if (Number.isFinite(tile.y) && tile.y < 24) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
    }
  }
  const postRainbowCeladonReturnText = `${mapIdFromSnapshot(snapshot)}\n${snapshot.summary}`;
  const shouldReturnToCeladonAfterRainbow = hasRainbowBadge && !hasSoulBadge && !hasSilphScope
    && /MAP_CERULEAN_CITY|CERULEAN CITY|MAP_ROUTE9|ROUTE\s*9|MAP_ROUTE10|ROUTE\s*10|MAP_ROCK_TUNNEL|ROCK TUNNEL|MAP_LAVENDER_TOWN|LAVENDER TOWN|MAP_ROUTE8|ROUTE\s*8|MAP_UNDERGROUND_PATH|MAP_ROUTE7|ROUTE\s*7/iu.test(postRainbowCeladonReturnText);
  if (hasThunderBadge && /MAP_VERMILION_CITY_GYM\b/iu.test(mapIdFromSnapshot(snapshot))) {
    const exitGym = enabledOptionMatching(enabled, /exit to vermilion city|MAP_VERMILION_CITY\b/iu);
    if (exitGym) return exitGym;
  }
  if (hasThunderBadge && (!hasRainbowBadge || shouldReturnToCeladonAfterRainbow)) {
    const mapId = mapIdFromSnapshot(snapshot);
    if (/MAP_CELADON_CITY_GYM/iu.test(mapId)) {
      const erika = enabledOptionMatching(enabled, /erika|CeladonCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Erika/iu);
      if (erika) return erika;
    }
    if (/MAP_CERULEAN_CITY_HOUSE2\b/iu.test(mapId)) {
      const rearExit = enabled.find((option) => /:4:1\b/iu.test(option.id) || /"x":4,"y":1/iu.test(JSON.stringify(option.action?.value ?? '')));
      if (rearExit) return rearExit;
    }
    if (/MAP_VERMILION_CITY_(?!GYM\b)|MAP_CERULEAN_CITY_(?!GYM\b)|MAP_CELADON_CITY_(?!GYM\b)|MAP_LAVENDER_TOWN_/iu.test(mapId)) {
      const exitInterior = enabledOptionMatching(enabled, /exit to (?:vermilion city|cerulean city|celadon city|lavender town)|MAP_(?:VERMILION_CITY|CERULEAN_CITY|CELADON_CITY|LAVENDER_TOWN)\b/iu);
      if (exitInterior) return exitInterior;
    }
    if (/MAP_VERMILION_CITY\b|VERMILION CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const northRoute = enabledOptionMatching(enabled, /route\s*6|route\s*5|cerulean|MAP_ROUTE6|MAP_ROUTE5|MAP_CERULEAN_CITY/iu);
      if (northRoute) return northRoute;
    }
    if (/MAP_ROUTE6\b|ROUTE\s*6/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const northProgress = enabledOptionMatching(enabled, /underground|route\s*5|cerulean|MAP_UNDERGROUND_PATH|MAP_ROUTE5|MAP_CERULEAN_CITY/iu);
      if (northProgress) return northProgress;
    }
    if (/MAP_UNDERGROUND_PATH_SOUTH_ENTRANCE\b/iu.test(mapId)) {
      const tunnel = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_NORTH_SOUTH_TUNNEL/iu);
      if (tunnel) return tunnel;
    }
    if (/MAP_UNDERGROUND_PATH_NORTH_SOUTH_TUNNEL\b/iu.test(mapId)) {
      const northEntrance = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_NORTH_ENTRANCE/iu);
      if (northEntrance) return northEntrance;
    }
    if (/MAP_UNDERGROUND_PATH_NORTH_ENTRANCE\b/iu.test(mapId)) {
      const route5Exit = enabledOptionMatching(enabled, /MAP_ROUTE5\b|route\s*5/iu);
      if (route5Exit) return route5Exit;
    }
    if (/MAP_ROUTE5\b|ROUTE\s*5|MAP_UNDERGROUND_PATH_(?:SOUTH_ENTRANCE|NORTH_SOUTH_TUNNEL|NORTH_ENTRANCE)/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const northProgress = enabledOptionMatching(enabled, /route\s*5|cerulean|underground|MAP_ROUTE5|MAP_CERULEAN_CITY|MAP_UNDERGROUND_PATH/iu);
      if (northProgress) return northProgress;
    }
    if (/MAP_CERULEAN_CITY\b|CERULEAN CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const eastProgress = enabledOptionMatching(enabled, /route\s*9|route\s*10|rock tunnel|lavender|MAP_ROUTE9|MAP_ROUTE10|MAP_ROCK_TUNNEL|MAP_LAVENDER_TOWN/iu);
      if (eastProgress) return eastProgress;
      const burgledHouse = enabled.find((option) => /MAP_CERULEAN_CITY_HOUSE2\b|burgled|robbed|house2/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
      if (burgledHouse) return burgledHouse;
    }
    if (/MAP_ROUTE9\b|ROUTE\s*9/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const route10Progress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*10|rock tunnel|MAP_ROUTE10|MAP_ROCK_TUNNEL|trainer/iu.test(text)
          && !/cerulean|MAP_CERULEAN_CITY/iu.test(text);
      });
      if (route10Progress) return route10Progress;
    }
    if (/MAP_ROUTE10\b|ROUTE\s*10/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const player = snapshot.debug?.player ?? parsed;
      const route10Y = Number.isFinite(player?.y) ? player.y : parsed.y;
      if (route10Y !== null && route10Y >= 19) {
        const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(`${option.id}\n${option.label}\n${option.description}`));
        if (useCut) return useCut;
        const cutTree = enabled.find((option) => /Route10[_\s-]*ObjectEvent[_\s-]*(?:8|9|10)|CUT_TREE|cut tree|EventScript_CutTree/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
        if (cutTree) return cutTree;
        const lavenderProgress = enabledOptionMatching(enabled, /lavender|MAP_LAVENDER_TOWN|route\s*8|MAP_ROUTE8/iu);
        if (lavenderProgress) return lavenderProgress;
        const southRouteProgress = route10Y < 28
          ? enabled.find((option) => /Route10[_\s-]*ObjectEvent[_\s-]*(?:Heidi|Carol|Clark|Herman|Trent|Mark)|route10-objectevent-(?:heidi|carol|clark|herman|trent|mark)/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`))
          : null;
        if (southRouteProgress) return southRouteProgress;
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
        const route10X = Number.isFinite(player?.x) ? player.x : parsed.x;
        if (route10X !== null && route10X < 10) {
          const east = enabled.find((option) => option.label === 'Walk east');
          if (east) return east;
        }
        if (route10X !== null && route10X > 10) {
          const west = enabled.find((option) => option.label === 'Walk west');
          if (west) return west;
        }
      }
      const rockTunnelProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /rock tunnel|lavender|MAP_ROCK_TUNNEL|MAP_LAVENDER_TOWN|trainer/iu.test(text)
          && !/route\s*9|cerulean|MAP_ROUTE9|MAP_CERULEAN_CITY/iu.test(text);
      });
      if (rockTunnelProgress) return rockTunnelProgress;
    }
    if (/MAP_ROCK_TUNNEL_1F\b/iu.test(mapId)) {
      const caveExit = enabled.find((option) => /MAP_ROUTE10|route\s*10|lavender/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`)
        && !/:17:2\b|map-route10:17:2/iu.test(option.id));
      if (caveExit) return caveExit;
      const deeperTunnel = enabled.find((option) => /MAP_ROCK_TUNNEL_B1F|rock tunnel b1f/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`) && /:20:13\b/iu.test(option.id))
        ?? enabled.find((option) => /MAP_ROCK_TUNNEL_B1F|rock tunnel b1f/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`) && !/:4:2\b/iu.test(option.id))
        ?? enabled.find((option) => /MAP_ROCK_TUNNEL_B1F|rock tunnel b1f/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
      if (deeperTunnel) return deeperTunnel;
    }
    if (/MAP_ROCK_TUNNEL_B1F\b/iu.test(mapId)) {
      const forwardTunnel = enabled.find((option) => /MAP_ROCK_TUNNEL_1F|rock tunnel 1f/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`) && /:2:3\b/iu.test(option.id))
        ?? enabled.find((option) => /MAP_ROCK_TUNNEL_1F|rock tunnel 1f/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`) && /:33:3\b/iu.test(option.id))
        ?? enabled.find((option) => /MAP_ROCK_TUNNEL_1F|rock tunnel 1f/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`) && /:38:28\b/iu.test(option.id))
        ?? enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /MAP_ROCK_TUNNEL_1F|rock tunnel 1f|route\s*10|lavender/iu.test(text)
            && !/:38:28\b|:45:2\b|:17:2\b/iu.test(text);
        });
      if (forwardTunnel) return forwardTunnel;
    }
    if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const westProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /route\s*8|celadon|MAP_ROUTE8|MAP_CELADON_CITY|underground|MAP_UNDERGROUND_PATH/iu.test(text)
          && !/route\s*10|MAP_ROUTE10/iu.test(text);
      });
      if (westProgress) return westProgress;
    }
    if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const westProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /underground|celadon|MAP_UNDERGROUND_PATH|MAP_ROUTE8_WEST_ENTRANCE|MAP_CELADON_CITY/iu.test(text)
          && !/lavender|MAP_LAVENDER_TOWN/iu.test(text);
      });
      if (westProgress) return westProgress;
    }
    if (/MAP_UNDERGROUND_PATH_EAST_ENTRANCE\b/iu.test(mapId)) {
      const tunnel = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL|east[-_\s]*west tunnel|underground path tunnel/iu);
      if (tunnel) return tunnel;
    }
    if (/MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL\b/iu.test(mapId)) {
      const westEntrance = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /MAP_UNDERGROUND_PATH_WEST_ENTRANCE|west entrance/iu.test(text)
          && !/MAP_UNDERGROUND_PATH_EAST_ENTRANCE|east entrance/iu.test(text);
      });
      if (westEntrance) return westEntrance;
    }
    if (/MAP_UNDERGROUND_PATH_WEST_ENTRANCE\b/iu.test(mapId)) {
      const route7Exit = enabledOptionMatching(enabled, /MAP_ROUTE7\b|route\s*7/iu);
      if (route7Exit) return route7Exit;
    }
    if (/MAP_ROUTE7\b|ROUTE\s*7/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const celadonProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /celadon|MAP_CELADON_CITY/iu.test(text)
          && !/saffron|MAP_SAFFRON_CITY|underground|MAP_UNDERGROUND_PATH/iu.test(text);
      });
      if (celadonProgress) return celadonProgress;
    }
    if (/MAP_ROUTE16_NORTH_ENTRANCE_1F\b/iu.test(mapId)) {
      const eastExit = enabled.find((option) => /:11:3\b/iu.test(option.id) && /MAP_ROUTE16\b|route\s*16/iu.test(`${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
      if (eastExit) return eastExit;
    }
    if (/MAP_ROUTE16\b|ROUTE\s*16/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const celadonProgress = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        return /celadon|MAP_CELADON_CITY/iu.test(text)
          && !/route\s*17|MAP_ROUTE17|north entrance|MAP_ROUTE16_NORTH_ENTRANCE/iu.test(text);
      });
      if (celadonProgress) return celadonProgress;
    }
    if (/MAP_ROCK_TUNNEL|ROCK TUNNEL|MAP_LAVENDER_TOWN|LAVENDER TOWN|MAP_ROUTE8|ROUTE\s*8|MAP_UNDERGROUND_PATH_EAST_WEST/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const celadonProgress = enabledOptionMatching(enabled, /rock tunnel|lavender|route\s*8|underground|celadon|MAP_ROCK_TUNNEL|MAP_LAVENDER_TOWN|MAP_ROUTE8|MAP_CELADON_CITY|MAP_UNDERGROUND_PATH/iu);
      if (celadonProgress) return celadonProgress;
    }
    if (/MAP_CELADON_CITY\b|CELADON CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const player = snapshot.debug?.player ?? parsed;
      const celadonX = Number.isFinite(player?.x) ? player.x : parsed.x;
      const celadonY = Number.isFinite(player?.y) ? player.y : parsed.y;
      const facing = String(player?.facing ?? parsed.facing ?? '').toLowerCase();
      const erika = enabledOptionMatching(enabled, /celadon (?:city )?gym|erika|CeladonCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Erika|MAP_CELADON_CITY_GYM/iu);
      if (erika) return erika;
      const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(`${option.id}\n${option.label}\n${option.description}`));
      if (
        useCut
        && celadonX !== null
        && celadonY !== null
        && celadonX >= 39
        && celadonX <= 41
        && celadonY >= 33
        && celadonY <= 35
        && facing === 'down'
      ) {
        return useCut;
      }
      const cutTree = enabled.find((option) => /CeladonCity[_\s-]*ObjectEvent[_\s-]*11|CUT_TREE|cut tree|EventScript_CutTree/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`)
        && !/^v\d+:overworld:talk-to:/iu.test(option.id)
        && !/LOCALID[_\s-]*CELADON[_\s-]*BORDER[_\s-]*TREE|border tree/iu.test(`${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
      if (cutTree) return cutTree;
      if (celadonX !== null && celadonY !== null && celadonY <= 24 && celadonX < 29) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (celadonX !== null && celadonY !== null && celadonX >= 29 && celadonX < 31 && celadonY < 25) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      if (celadonX !== null && celadonY !== null && celadonY >= 25 && celadonY < 30 && celadonX < 31) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (celadonX !== null && celadonY !== null && celadonX >= 31 && celadonX < 40 && celadonY <= 30) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (celadonX !== null && celadonY !== null && celadonX >= 40 && celadonY < 34) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      if (celadonX !== null && celadonY !== null && celadonX > 40 && celadonY >= 34) {
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
      }
      if (celadonX !== null && celadonY !== null && celadonX < 40 && celadonY >= 34) {
        const east = enabled.find((option) => option.label === 'Walk east');
        if (east) return east;
      }
      if (celadonX !== null && celadonY !== null && celadonX >= 39 && celadonX <= 41 && celadonY >= 34) {
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
    }
    if (/MAP_CELADON_CITY_GYM/iu.test(mapId)) {
      const erika = enabledOptionMatching(enabled, /erika|CeladonCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Erika/iu);
      if (erika) return erika;
    }
  }
  if (hasRainbowBadge && !hasSoulBadge) {
    const mapId = mapIdFromSnapshot(snapshot);
    if (/POKEMON_CENTER_1F\b/iu.test(mapId)
      && (context.lavenderPokemonCenterHealed || !/MAP_LAVENDER_TOWN_POKEMON_CENTER_1F\b/iu.test(mapId))
      && (context.fuchsiaPokemonCenterHealed || !/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(`${mapId}\n${snapshot.details ?? ''}`))) {
      const exitCenter = enabledOptionMatching(enabled, /exit to .+|MAP_(?:CERULEAN_CITY|CELADON_CITY|VERMILION_CITY|FUCHSIA_CITY|SAFFRON_CITY|LAVENDER_TOWN)\b/iu);
      if (exitCenter) return exitCenter;
    }
      if (/MAP_ROCKET_HIDEOUT_ELEVATOR\b/iu.test(mapId)) {
        const elevatorExit = enabledOptionMatching(enabled, /navigate:warp:map-dynamic|Exit to Dynamic/iu);
        if (elevatorExit) return elevatorExit;
        if (hasSilphScope && /Which floor do you want\?/iu.test(snapshot.summary)) {
          const b1f = enabledOptionMatching(enabled, /B1F|basement 1|1F|first/iu);
          if (b1f) return b1f;
        }
    }
    const fuchsiaMapText = `${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
    if (/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(fuchsiaMapText)) {
      if (!context.fuchsiaPokemonCenterHealed) {
        const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*FUCHSIA[_\s-]*NURSE/iu);
        if (nurse) return nurse;
      }
      const exitCenter = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
      if (exitCenter) return exitCenter;
    }
    if (/MAP_FUCHSIA_CITY_GYM\b/iu.test(fuchsiaMapText)) {
      const koga = enabledOptionMatching(enabled, /koga|FuchsiaCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Koga/iu);
      if (koga) return koga;
      const trainer = enabledOptionMatching(enabled, /FuchsiaCity[_\s-]*Gym[_\s-]*ObjectEvent|gym trainer|juggler|tamer/iu);
      if (trainer) return trainer;
    }
    if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapId}\n${snapshot.summary}`)
      && !/MAP_FUCHSIA_CITY_(?:POKEMON_CENTER_1F|GYM)\b/iu.test(fuchsiaMapText)) {
      if (!context.fuchsiaPokemonCenterHealed) {
        const center = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY_POKEMON_CENTER_1F|pokemon center|pok[eé]mon center/iu);
        if (center) return center;
      }
      const gym = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY_GYM\b|fuchsia city gym|koga/iu);
      if (gym) return gym;
    }
    if (hasSilphScope) {
      if (!hasPokeFlute && /MAP_CERULEAN_CITY_HOUSE2\b/iu.test(mapId)) {
        const rearExit = enabled.find((option) => /:4:1\b/iu.test(option.id) || /"x":4,"y":1/iu.test(JSON.stringify(option.action?.value ?? '')));
        if (rearExit) return rearExit;
      }
      if (!hasPokeFlute && /^MAP_CERULEAN_CITY$/iu.test(mapId)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const eastProgress = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /route\s*9|route\s*10|rock tunnel|lavender|MAP_ROUTE9|MAP_ROUTE10|MAP_ROCK_TUNNEL|MAP_LAVENDER_TOWN/iu.test(text)
            && !/mart|pokemon center|bike shop|house|gym|route\s*24|MAP_ROUTE24|no reachable|cannot/iu.test(text);
        });
        if (eastProgress) return eastProgress;
        const burgledHouse = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_CERULEAN_CITY_HOUSE2\b|burgled|robbed|house2/iu.test(text)
            && !/mart|pokemon center|bike shop|gym|route\s*24|MAP_ROUTE24|no reachable|cannot/iu.test(text);
        });
        if (burgledHouse) return burgledHouse;
        if (parsed.y !== null && parsed.y > 12) {
          const north = movementOptionByLabel(enabled, 'Walk north');
          if (north) return north;
        }
        if (parsed.x !== null && parsed.x < 30) {
          const east = movementOptionByLabel(enabled, 'Walk east');
          if (east) return east;
        }
      }
      if (!hasPokeFlute && /MAP_ROUTE9\b|ROUTE\s*9/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(semanticOptionText(option)));
        if (useCut) return useCut;
        const cutTree = enabled.find((option) => /route9[-_\s]*cut[-_\s]*tree|LOCALID[_\s-]*ROUTE9[_\s-]*CUT[_\s-]*TREE|CUT_TREE/iu.test(semanticOptionText(option))
          && !/cerulean|MAP_CERULEAN_CITY|no reachable|cannot/iu.test(semanticOptionText(option)));
        if (cutTree) return cutTree;
        const route10Progress = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /route\s*10|rock tunnel|MAP_ROUTE10|MAP_ROCK_TUNNEL|trainer|walk east|move:east/iu.test(text)
            && !/cerulean|MAP_CERULEAN_CITY|no reachable|cannot/iu.test(text);
        });
        if (route10Progress) return route10Progress;
      }
      if (!hasPokeFlute && /MAP_ROUTE10\b|ROUTE\s*10/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const rockTunnelProgress = enabled.find((option) => {
          const text = semanticOptionText(option);
          return /rock tunnel|lavender|MAP_ROCK_TUNNEL|MAP_LAVENDER_TOWN|trainer|walk south|move:south/iu.test(text)
            && !/route\s*9|cerulean|MAP_ROUTE9|MAP_CERULEAN_CITY|no reachable|cannot/iu.test(text);
        });
        if (rockTunnelProgress) return rockTunnelProgress;
      }
      if (!hasPokeFlute && /MAP_ROCK_TUNNEL_B1F\b/iu.test(mapId)) {
        const forwardTunnel = enabled.find((option) => /MAP_ROCK_TUNNEL_1F|rock tunnel 1f/iu.test(semanticOptionText(option)) && /:2:3\b/iu.test(semanticOptionText(option)))
          ?? enabled.find((option) => /MAP_ROCK_TUNNEL_1F|rock tunnel 1f/iu.test(semanticOptionText(option)) && /:33:3\b/iu.test(semanticOptionText(option)))
          ?? enabled.find((option) => /MAP_ROCK_TUNNEL_1F|rock tunnel 1f/iu.test(semanticOptionText(option)) && !/:27:12\b|:38:28\b|:45:2\b|no reachable|cannot/iu.test(semanticOptionText(option)));
        if (forwardTunnel) return forwardTunnel;
      }
      if (!hasPokeFlute && /MAP_ROCK_TUNNEL_1F\b/iu.test(mapId)) {
        const lavenderExit = enabled.find((option) => /route\s*10|lavender|MAP_ROUTE10|MAP_LAVENDER_TOWN/iu.test(semanticOptionText(option))
          && !/:17:2\b|map-route10:17:2|MAP_ROUTE9|route\s*9|cerulean|no reachable|cannot/iu.test(semanticOptionText(option)));
        if (lavenderExit) return lavenderExit;
        const deeperTunnel = enabled.find((option) => /MAP_ROCK_TUNNEL_B1F|rock tunnel b1f/iu.test(semanticOptionText(option)) && /:20:13\b/iu.test(semanticOptionText(option)))
          ?? enabled.find((option) => /MAP_ROCK_TUNNEL_B1F|rock tunnel b1f/iu.test(semanticOptionText(option))
            && !/:4:2\b|:45:2\b|:38:28\b|no reachable|cannot/iu.test(semanticOptionText(option)));
        if (deeperTunnel) return deeperTunnel;
      }
      if (!hasPokeFlute && /MAP_POKEMON_TOWER_6F\b/iu.test(mapId)) {
        const seventhFloor = enabled.find((option) => /MAP_POKEMON_TOWER_7F|Pokemon Tower 7f/iu.test(semanticOptionText(option))
          && !/MAP_POKEMON_TOWER_5F|Pokemon Tower 5f|no reachable|cannot/iu.test(semanticOptionText(option)));
        if (seventhFloor) return seventhFloor;
      }
      if (hasPokeFlute && /MAP_LAVENDER_TOWN_VOLUNTEER_POKEMON_HOUSE\b/iu.test(mapId)) {
        const exitHouse = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN\b|exit to lavender/iu);
        if (exitHouse) return exitHouse;
      }
      if (hasPokeFlute && /MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route12 = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /route\s*12|MAP_ROUTE12|silence bridge|fuchsia/iu.test(text)
            && !/pokemon tower|MAP_POKEMON_TOWER|volunteer|pokemon house/iu.test(text);
        });
        if (route12) return route12;
      }
      if (hasPokeFlute && (/MAP_ROUTE12_NORTH_ENTRANCE_1F\b/iu.test(mapId) || /ROUTE\s*12,\s*facing\s+\w+\s+at\s+5,\s*1\./iu.test(snapshot.summary))) {
        const southExit = enabled.find((option) =>
          /MAP_ROUTE12\b|route\s*12/iu.test(`${option.label}\n${option.description}\n${option.action?.target ?? ''}`)
          && /:5:11(?:\b|$)|:6:11(?:\b|$)/iu.test(`${option.id}\n${JSON.stringify(option.action?.value ?? '')}`)
        );
        if (southExit) return southExit;
        const south = enabled.find((option) => option.label === 'Walk south');
        if (south) return south;
      }
      if (hasPokeFlute && /MAP_ROUTE12\b|ROUTE\s*12/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const route12X = parsed.x;
        const route12Y = parsed.y;
        if (/MAP_ROUTE12\b/iu.test(mapId) && route12Y !== null && route12Y < 119) {
          if (route12X !== null && route12X < 13) {
            const east = enabled.find((option) => option.label === 'Walk east');
            if (east) return east;
          }
          if (route12X !== null && route12X > 14) {
            const west = enabled.find((option) => option.label === 'Walk west');
            if (west) return west;
          }
          const south = enabled.find((option) => option.label === 'Walk south');
          if (south) return south;
        }
        const snorlaxOrSouth = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /snorlax|pok[eé]? flute|use .*flute|wake|route\s*13|MAP_ROUTE13|fuchsia|silence bridge/iu.test(text)
            && !/lavender|MAP_LAVENDER_TOWN/iu.test(text);
        });
        if (snorlaxOrSouth) return snorlaxOrSouth;
      }
      if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const parsed = parsedPositionFromSummary(snapshot.summary);
        if (parsed.x !== null && parsed.x >= 60 && parsed.y !== null && parsed.y < 11) {
          const south = enabled.find((option) => option.label === 'Walk south');
          if (south) return south;
        }
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
        const route14 = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /route\s*14|MAP_ROUTE14|fuchsia/iu.test(text)
            && !/route\s*12|MAP_ROUTE12|north|no reachable|cannot/iu.test(text);
        });
        if (route14) return route14;
      }
      if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route15 = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /route\s*15|MAP_ROUTE15|fuchsia/iu.test(text)
            && !/route\s*13|MAP_ROUTE13|north|no reachable|cannot/iu.test(text);
        });
        if (route15) return route15;
      }
      if (/MAP_ROUTE15_WEST_ENTRANCE_2F\b/iu.test(mapId)) {
        const lowerFloor = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance 1f/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (lowerFloor) return lowerFloor;
      }
      if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(mapId)) {
        const westRoute15Exit = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}\n${JSON.stringify(option.action?.value ?? '')}`;
          return /MAP_ROUTE15\b|route\s*15/iu.test(text)
            && /:1:6\b|:1:7\b|"x":1/iu.test(text)
            && !/MAP_ROUTE15_WEST_ENTRANCE_2F|2f|no reachable|cannot/iu.test(text);
        });
        if (westRoute15Exit) return westRoute15Exit;
      }
      if (mapId === 'MAP_ROUTE15' || (!/MAP_ROUTE15_WEST_ENTRANCE_/iu.test(mapId) && /ROUTE\s*15/iu.test(snapshot.summary))) {
        const fuchsiaProgress = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /fuchsia|MAP_FUCHSIA_CITY/iu.test(text)
            && !/route\s*14|MAP_ROUTE14|east connection|no reachable|cannot/iu.test(text);
        });
        if (fuchsiaProgress) return fuchsiaProgress;
        const westEntrance = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /MAP_ROUTE15_WEST_ENTRANCE_1F|route15 west entrance|west entrance/iu.test(text)
            && !/route\s*14|MAP_ROUTE14|east connection|no reachable|cannot/iu.test(text);
        });
        if (westEntrance) return westEntrance;
        const west = enabled.find((option) => option.label === 'Walk west');
        if (west) return west;
      }
      const fuchsiaMapText = `${mapId}\n${snapshot.details ?? ''}\n${snapshot.summary}`;
      if (/MAP_FUCHSIA_CITY_POKEMON_CENTER_1F\b/iu.test(fuchsiaMapText)) {
        if (!context.fuchsiaPokemonCenterHealed) {
          const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*FUCHSIA[_\s-]*NURSE/iu);
          if (nurse) return nurse;
        }
        const exitCenter = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY\b|exit to fuchsia|fuchsia city/iu);
        if (exitCenter) return exitCenter;
      }
      if (/MAP_FUCHSIA_CITY_GYM\b/iu.test(fuchsiaMapText)) {
        const koga = enabledOptionMatching(enabled, /koga|FuchsiaCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*Koga/iu);
        if (koga) return koga;
        const trainer = enabledOptionMatching(enabled, /FuchsiaCity[_\s-]*Gym[_\s-]*ObjectEvent|gym trainer|juggler|tamer/iu);
        if (trainer) return trainer;
      }
      if (/MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapId}\n${snapshot.summary}`)
        && !/MAP_FUCHSIA_CITY_(?:POKEMON_CENTER_1F|GYM)\b/iu.test(fuchsiaMapText)) {
        if (!context.fuchsiaPokemonCenterHealed) {
          const center = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY_POKEMON_CENTER_1F|pokemon center|pok[eé]mon center/iu);
          if (center) return center;
        }
        const gym = enabledOptionMatching(enabled, /MAP_FUCHSIA_CITY_GYM\b|fuchsia city gym|koga/iu);
        if (gym) return gym;
      }
      if (/MAP_ROUTE16_NORTH_ENTRANCE_1F\b/iu.test(mapId)) {
        const eastExit = enabled.find((option) => /:11:3\b/iu.test(option.id) && /MAP_ROUTE16\b|route\s*16/iu.test(`${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
        if (eastExit) return eastExit;
      }
      if (/MAP_ROUTE16\b|ROUTE\s*16/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const celadonProgress = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /celadon|MAP_CELADON_CITY/iu.test(text)
            && !/route\s*17|MAP_ROUTE17|north entrance|MAP_ROUTE16_NORTH_ENTRANCE/iu.test(text);
        });
        if (celadonProgress) return celadonProgress;
        const gate = enabledOptionMatching(enabled, /MAP_ROUTE16_NORTH_ENTRANCE_1F|north entrance/iu);
        if (gate) return gate;
      }
      if (/MAP_CELADON_CITY\b|CELADON CITY/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const route7 = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /route\s*7|MAP_ROUTE7|underground|MAP_UNDERGROUND_PATH/iu.test(text)
            && !/game corner|rocket hideout|route\s*16|MAP_ROUTE16|gym|MAP_CELADON_CITY_GYM/iu.test(text);
        });
        if (route7) return route7;
      }
      if (/MAP_ROUTE7\b|ROUTE\s*7/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const underground = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_WEST_ENTRANCE|underground|route\s*8|lavender/iu);
        if (underground) return underground;
      }
      if (/MAP_UNDERGROUND_PATH_WEST_ENTRANCE\b/iu.test(mapId)) {
        const tunnel = enabledOptionMatching(enabled, /MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL|east[-_\s]*west tunnel|underground path tunnel/iu);
        if (tunnel) return tunnel;
      }
      if (/MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL\b/iu.test(mapId)) {
        const eastEntrance = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /MAP_UNDERGROUND_PATH_EAST_ENTRANCE|east entrance/iu.test(text)
            && !/MAP_UNDERGROUND_PATH_WEST_ENTRANCE|west entrance/iu.test(text);
        });
        if (eastEntrance) return eastEntrance;
      }
      if (/MAP_UNDERGROUND_PATH_EAST_ENTRANCE\b/iu.test(mapId)) {
        const route8 = enabledOptionMatching(enabled, /MAP_ROUTE8\b|route\s*8/iu);
        if (route8) return route8;
      }
      if (/MAP_ROUTE8\b|ROUTE\s*8/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const lavender = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /lavender|pokemon tower|MAP_LAVENDER_TOWN|MAP_POKEMON_TOWER/iu.test(text)
            && !/celadon|MAP_CELADON_CITY|underground|MAP_UNDERGROUND_PATH/iu.test(text);
        });
        if (lavender) return lavender;
      }
      if (!context.lavenderPokemonCenterHealed && /MAP_LAVENDER_TOWN_POKEMON_CENTER_1F\b/iu.test(mapId)) {
        const nurse = enabledOptionMatching(enabled, /nurse|heal|restore|LOCALID[_\s-]*LAVENDER[_\s-]*NURSE/iu);
        if (nurse) return nurse;
        const exitCenter = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN\b|exit to lavender|lavender town/iu);
        if (exitCenter) return exitCenter;
      }
      if (context.lavenderPokemonCenterHealed && /MAP_LAVENDER_TOWN_POKEMON_CENTER_1F\b/iu.test(mapId)) {
        const exitCenter = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN\b|exit to lavender|lavender town/iu);
        if (exitCenter) return exitCenter;
      }
      if (/MAP_LAVENDER_TOWN\b|LAVENDER TOWN/iu.test(`${mapId}\n${snapshot.summary}`)) {
        if (!context.lavenderPokemonCenterHealed) {
          const center = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN_POKEMON_CENTER_1F|pokemon center|pok[eé]mon center/iu);
          if (center) return center;
        }
        const tower = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_1F|pokemon tower/iu);
        if (tower) return tower;
      }
      if (/MAP_POKEMON_TOWER_1F\b/iu.test(mapId)) {
        if (!context.lavenderPokemonCenterHealed) {
          const lavender = enabledOptionMatching(enabled, /MAP_LAVENDER_TOWN\b|lavender town/iu);
          if (lavender) return lavender;
        }
        const nextFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_2F|Pokemon Tower 2f/iu);
        if (nextFloor) return nextFloor;
      }
      if (/MAP_POKEMON_TOWER_2F\b/iu.test(mapId)) {
        if (!context.lavenderPokemonCenterHealed) {
          const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_1F|Pokemon Tower 1f/iu);
          if (lowerFloor) return lowerFloor;
        }
        const rival = enabledOptionMatching(enabled, /rival|PokemonTower[_\s-]*2F[_\s-]*ObjectEvent[_\s-]*Rival/iu);
        if (rival) return rival;
        const nextFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_3F|Pokemon Tower 3f/iu);
        if (nextFloor) return nextFloor;
      }
      if (/MAP_POKEMON_TOWER_3F\b/iu.test(mapId)) {
        if (!context.lavenderPokemonCenterHealed) {
          const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_2F|Pokemon Tower 2f/iu);
          if (lowerFloor) return lowerFloor;
        }
        const nextFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_4F|Pokemon Tower 4f/iu);
        if (nextFloor) return nextFloor;
      }
      if (/MAP_POKEMON_TOWER_4F\b/iu.test(mapId)) {
        if (!context.lavenderPokemonCenterHealed) {
          const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_3F|Pokemon Tower 3f/iu);
          if (lowerFloor) return lowerFloor;
        }
        const nextFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_5F|Pokemon Tower 5f/iu);
        if (nextFloor) return nextFloor;
      }
      if (/MAP_POKEMON_TOWER_5F\b/iu.test(mapId)) {
        if (!context.lavenderPokemonCenterHealed) {
          const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_4F|Pokemon Tower 4f/iu);
          if (lowerFloor) return lowerFloor;
        }
        const nextFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_6F|Pokemon Tower 6f/iu);
        if (nextFloor) return nextFloor;
      }
      if (/MAP_POKEMON_TOWER_6F\b/iu.test(mapId)) {
        if (!context.lavenderPokemonCenterHealed) {
          const lowerFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_5F|Pokemon Tower 5f/iu);
          if (lowerFloor) return lowerFloor;
        }
        const nextFloor = enabledOptionMatching(enabled, /MAP_POKEMON_TOWER_7F|Pokemon Tower 7f/iu);
        if (nextFloor) return nextFloor;
      }
      if (/MAP_POKEMON_TOWER_7F\b/iu.test(mapId)) {
        const fuji = enabledOptionMatching(enabled, /fuji|PokemonTower[_\s-]*7F|team rocket|rocket/iu);
        if (fuji) return fuji;
      }
    }
    if (!hasSilphScope) {
      if (/MAP_ROUTE16_NORTH_ENTRANCE_1F\b/iu.test(mapId)) {
        const eastExit = enabled.find((option) => /:11:3\b/iu.test(option.id) && /MAP_ROUTE16\b|route\s*16/iu.test(`${option.label}\n${option.description}\n${option.action?.target ?? ''}`));
        if (eastExit) return eastExit;
      }
      if (/MAP_ROUTE16\b|ROUTE\s*16/iu.test(`${mapId}\n${snapshot.summary}`)) {
        const celadonProgress = enabled.find((option) => {
          const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
          return /celadon|MAP_CELADON_CITY/iu.test(text)
            && !/route\s*17|MAP_ROUTE17|north entrance|MAP_ROUTE16_NORTH_ENTRANCE/iu.test(text);
        });
        if (celadonProgress) return celadonProgress;
      }
      if (/MAP_CELADON_CITY_GAME_CORNER\b/iu.test(mapId)) {
        const rocketGrunt = enabledOptionMatching(enabled, /LOCALID[_\s-]*GAME[_\s-]*CORNER[_\s-]*GRUNT|game corner grunt|rocket grunt/iu);
        if (rocketGrunt) return rocketGrunt;
        const hideout = enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_B1F|rocket hideout/iu);
        if (hideout) return hideout;
        const poster = enabledOptionMatching(enabled, /poster|switch|secret|stairs|hideout/iu);
        if (poster) return poster;
      }
      if (mapId === 'MAP_CELADON_CITY' || (!mapId && /CELADON CITY/iu.test(snapshot.summary))) {
        const useCut = enabled.find((option) => /use-cut|Use Cut/iu.test(semanticOptionText(option)));
        if (useCut) return useCut;
        const gymGardenTree = enabled.find((option) => /CeladonCity[_\s-]*ObjectEvent[_\s-]*11|CUT_TREE|cut tree|EventScript_CutTree/iu.test(semanticOptionText(option))
          && !/LOCALID[_\s-]*CELADON[_\s-]*BORDER[_\s-]*TREE|border tree/iu.test(semanticOptionText(option)));
        if (gymGardenTree) return gymGardenTree;
        const gameCorner = enabledOptionMatching(enabled, /MAP_CELADON_CITY_GAME_CORNER\b|game corner(?! prize)/iu);
        if (gameCorner) return gameCorner;
        const parsed = parsedPositionFromSummary(snapshot.summary);
        const gameCornerApproach = movementOptionToward(enabled, parsed, [
          { x: 34, y: 30 },
          { x: 34, y: 21 }
        ]);
        if (gameCornerApproach) return gameCornerApproach;
      }
      if (/MAP_ROCKET_HIDEOUT_B1F\b/iu.test(mapId)) {
        const elevator = hasLiftKey ? enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_ELEVATOR|elevator/iu) : null;
        if (elevator) return elevator;
        const lowerFloor = enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_B2F|Rocket Hideout B2f/iu);
        if (lowerFloor) return lowerFloor;
        const trainer = enabledOptionMatching(enabled, /RocketHideout[_\s-]*B1F[_\s-]*ObjectEvent[_\s-]*Grunt|rocket hideout b1f objectevent grunt/iu);
        if (trainer) return trainer;
      }
      if (/MAP_ROCKET_HIDEOUT_B2F\b/iu.test(mapId)) {
        const elevator = hasLiftKey ? enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_ELEVATOR|elevator/iu) : null;
        if (elevator) return elevator;
        const lowerFloor = enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_B3F|Rocket Hideout B3f/iu);
        if (lowerFloor) return lowerFloor;
        const trainer = enabledOptionMatching(enabled, /RocketHideout[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Grunt|rocket hideout b2f objectevent grunt/iu);
        if (trainer) return trainer;
      }
      if (/MAP_ROCKET_HIDEOUT_B3F\b/iu.test(mapId)) {
        if (hasLiftKey) {
          const upperFloor = enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_B2F|Rocket Hideout B2f/iu);
          if (upperFloor) return upperFloor;
        }
        const lowerFloor = enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_B4F|Rocket Hideout B4f/iu);
        if (lowerFloor) return lowerFloor;
        const trainer = enabledOptionMatching(enabled, /RocketHideout[_\s-]*B3F[_\s-]*ObjectEvent[_\s-]*Grunt|rocket hideout b3f objectevent grunt/iu);
        if (trainer) return trainer;
      }
      if (/MAP_ROCKET_HIDEOUT_B4F\b/iu.test(mapId)) {
        if (!hasLiftKey) {
          const liftKey = enabledOptionMatching(enabled, /LOCALID[_\s-]*LIFT[_\s-]*KEY|lift key/iu);
          if (liftKey) return liftKey;
        }
        const giovanni = enabledOptionMatching(enabled, /LOCALID[_\s-]*HIDEOUT[_\s-]*GIOVANNI|hideout giovanni|giovanni/iu);
        if (giovanni) return giovanni;
        const silphScope = enabledOptionMatching(enabled, /LOCALID[_\s-]*SILPH[_\s-]*SCOPE|silph scope/iu);
        if (silphScope) return silphScope;
        const upperFloor = hasLiftKey ? enabledOptionMatching(enabled, /MAP_ROCKET_HIDEOUT_B3F|Rocket Hideout B3f/iu) : null;
        if (upperFloor) return upperFloor;
        const trainer = !hasLiftKey ? enabledOptionMatching(enabled, /RocketHideout[_\s-]*B4F[_\s-]*ObjectEvent[_\s-]*Grunt|rocket hideout b4f objectevent grunt/iu) : null;
        if (trainer) return trainer;
      }
      if (/MAP_ROCKET_HIDEOUT_ELEVATOR\b/iu.test(mapId)) {
        const elevatorExit = enabledOptionMatching(enabled, /navigate:warp:map-dynamic|Exit to Dynamic/iu);
        if (elevatorExit) return elevatorExit;
        const b4f = enabledOptionMatching(enabled, /B4F|basement 4|MAP_ROCKET_HIDEOUT_B4F/iu);
        if (b4f) return b4f;
        const floorSelect = enabledOptionMatching(enabled, /FloorSelect|floor select|which floor/iu);
        if (floorSelect) return floorSelect;
      }
      if (/Which floor do you want\?/iu.test(snapshot.summary)) {
        const b4f = enabledOptionMatching(enabled, /B4F|basement 4|4F|fourth/iu);
        if (b4f) return b4f;
      }
    }
  }
  if (context.boulderBadgeEarned && /ROUTE\s*3/iu.test(snapshot.summary)) {
    // Prefer semantic navigation to Route 4 / Mt. Moon over cardinal "Walk east"
    // to avoid getting stuck at the Route 3 east edge (tiles 44-45, 9)
    const semanticRoute4 = enabledOptionMatching(enabled, /route\s*4|MAP_ROUTE4|mt\.?\s*moon|cerulean/iu);
    if (semanticRoute4) return semanticRoute4;
    // Fallback: cardinal east movement if no semantic Route 4/Mt. Moon option available
    const forward = enabled.find((option) => {
      const text = `${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
      return /walk east|exit east|go east/iu.test(text)
        && !/go west|exit west|pewter/iu.test(text);
    });
    if (forward) return forward;
  }
  if (!hasCascadeBadge && /^MAP_CERULEAN_CITY$/iu.test(mapIdFromSnapshot(snapshot))) {
    const route24 = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_ROUTE24\b|route\s*24|nugget|rival/iu.test(text)
        && !/mart|pokemon center|bike shop|house|MAP_CERULEAN_CITY_MART|route\s*4|MAP_ROUTE4|no reachable|cannot/iu.test(text);
    });
    if (route24 && !context.billPcDone && !snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')) return route24;
    const gym = enabled.find((option) => {
      const text = semanticOptionText(option);
      return /MAP_CERULEAN_CITY_GYM\b|cerulean (?:city )?gym/iu.test(text)
        && !/mart|pokemon center|bike shop|house|route\s*(?:4|24)|MAP_ROUTE(?:4|24)|no reachable|cannot/iu.test(text);
    });
    if (gym) return gym;
  }
  {
    const mapId = mapIdFromSnapshot(snapshot);
    const route4Text = `${snapshot.summary}\n${snapshot.details ?? ''}\n${mapId}`;
    if ((context.boulderBadgeEarned || /ROUTE\s*4|ROUTE4|MAP_ROUTE4/iu.test(route4Text)) && (/ROUTE\s*4|ROUTE4|MAP_ROUTE4/iu.test(route4Text))) {
    if (context.earthBadgeEarned || snapshotHasBadge(snapshot, 8)) {
      const parsed = parsedPositionFromSummary(snapshot.summary);
      const route3 = enabled.find((option) => {
        const text = semanticOptionText(option);
        return /MAP_ROUTE3\b|route\s*3/iu.test(text)
          && !/MAP_CERULEAN_CITY|cerulean|MAP_MT_MOON|mt\.?\s*moon|pokemon center|no reachable|cannot/iu.test(text);
      });
      if (route3) return route3;
      if (parsed.x === 86 && parsed.y === 18) {
        const north = movementOptionByLabel(enabled, 'Walk north');
        if (north) return north;
      }
      const west = movementOptionByLabel(enabled, 'Walk west');
      if (west) return west;
    }
    if (/MAP_ROUTE4_POKEMON_CENTER_1F|Route4_PokemonCenter_1F/iu.test(route4Text)) {
      const nurse = enabledOptionMatching(enabled, /nurse|LOCALID[_\s-]*ROUTE4[_\s-]*NURSE/iu);
      if (context.postRoute3HealNeeded && nurse) return nurse;
      const exitCenter = enabledOptionMatching(enabled, /exit to route4|MAP_ROUTE4/iu);
      if (exitCenter) return exitCenter;
    }
    if (context.postRoute3HealNeeded && !context.route4CenterVisited) {
      const center = enabledOptionMatching(enabled, /pokemon center|pok[eé]mon center|MAP_ROUTE4_POKEMON_CENTER_1F/iu);
      if (center) {
        context.route4CenterVisited = true;
        return center;
      }
    }
    // Prioritize Cerulean City progression once on Route 4
    // Only consider Mt. Moon if we haven't been there yet (no exit flag)
    const cerulean = enabledOptionMatching(enabled, /cerulean|MAP_CERULEAN_CITY/iu);
    if (cerulean) {
      // Mark that we're progressing to Cerulean, not going back to Mt. Moon
      context.route4ToCerulean = true;
      return cerulean;
    }
    // If Cerulean is not reachable from this Route 4 side, continue through
    // Mt. Moon instead of oscillating with the Route 3 south connection.
    const mtMoon = enabled.find((option) => /MAP_MT_MOON_1F|MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '')
      || /(?:^|\n)(?:Exit to |Enter )?Mt\.?\s*Moon/iu.test(`${option.label}\n${option.description}`));
    if (context.mtMoonFossilTaken && mtMoon) return mtMoon;
    if (context.mtMoonFossilTaken) {
      const east = enabled.find((option) => option.label === 'Walk east');
      if (east) return east;
      const center = enabledOptionMatching(enabled, /pokemon center|pok[eé]mon center|MAP_ROUTE4_POKEMON_CENTER_1F/iu);
      if (center) return center;
    }
    if (mtMoon && !context.route4ToCerulean && !context.mtMoonFossilTaken) return mtMoon;
    }
  }
  if (/MT\.?\s*MOON/iu.test(snapshot.summary) || /MAP_MT_MOON/iu.test(mapIdFromSnapshot(snapshot))) {
    const tile = /at\s+(\d+),\s*(\d+)\./iu.exec(snapshot.summary);
    const route4Exit = enabled.find((option) => /MAP_ROUTE4/iu.test(option.action?.target ?? '') && /exit|route4/iu.test(`${option.label}\n${option.description}`));
    const finalRoute4Exit = route4Exit && !/:18:37$/iu.test(route4Exit.id) ? route4Exit : null;
    const currentTileWarp = tile
      ? enabled.find((option) => new RegExp(`:${tile[1]}:${tile[2]}$`, 'iu').test(option.id)
        && /MAP_MT_MOON|MAP_ROUTE4/iu.test(option.action?.target ?? ''))
      : null;
    const b2fWarps = enabled.filter((option) => /MAP_MT_MOON_B2F/iu.test(option.action?.target ?? ''));
    const deeper = b2fWarps.find((option) => /:39:4$/iu.test(option.id))
      ?? b2fWarps.find((option) => /:26:36$/iu.test(option.id))
      ?? b2fWarps.find((option) => !/:17:5$/iu.test(option.id))
      ?? b2fWarps[0];
    const oneF = enabled.find((option) => /MAP_MT_MOON_1F/iu.test(option.action?.target ?? ''));
    if (finalRoute4Exit) {
      context.mtMoonExitedToRoute4 = true;
      return finalRoute4Exit;
    }
    const mtMoonMapId = mapIdFromSnapshot(snapshot);
    if (/MAP_MT_MOON_1F/iu.test(mtMoonMapId) || /MT\.?\s*MOON/iu.test(snapshot.summary) && enabled.some((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && /:5:6$/iu.test(option.id))) {
      const eastExitPath = enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && /:5:6$/iu.test(option.id));
      if (eastExitPath) return eastExitPath;
    }
    if (/MAP_MT_MOON_B1F/iu.test(mtMoonMapId)) {
      const eastExitPath = enabled.find((option) => /MAP_MT_MOON_B2F/iu.test(option.action?.target ?? '') && /:22:18$/iu.test(option.id));
      if (eastExitPath) return eastExitPath;
      const returnToOneF = enabled.find((option) => /MAP_MT_MOON_1F/iu.test(option.action?.target ?? '') && /:43:21$/iu.test(option.id));
      if (returnToOneF) return returnToOneF;
    }
    if (/MAP_MT_MOON_B2F/iu.test(mtMoonMapId)) {
      const b2fFossil = enabledOptionMatching(enabled, /LOCALID[_\s-]*(?:DOME[_\s-]*FOSSIL|HELIX[_\s-]*FOSSIL)|fossil/iu);
      if (b2fFossil) return b2fFossil;
      const b2fMiguel = context.mtMoonFossilChoiceReady
        ? null
        : enabledOptionMatching(enabled, /LOCALID[_\s-]*MIGUEL|MtMoon[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Miguel/iu);
      if (b2fMiguel) return b2fMiguel;
      const b2fTrainer = enabled.find((option) => {
        const text = `${option.id}\n${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
        if (context.mtMoonB2fGrunt2Done && /MtMoon[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Grunt2/iu.test(text)) return false;
        if (context.mtMoonB2fGrunt3Done && /MtMoon[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Grunt3/iu.test(text)) return false;
        if (context.mtMoonB2fGrunt4Done && /MtMoon[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Grunt4/iu.test(text)) return false;
        const defeatedGrunt = /MtMoon[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Grunt(\d+)/iu.exec(text);
        if (defeatedGrunt && context.mtMoonB2fDefeatedGrunts.has(defeatedGrunt[1])) return false;
        return /MtMoon[_\s-]*B2F[_\s-]*ObjectEvent[_\s-]*Grunt/iu.test(text);
      });
      if (b2fTrainer) return b2fTrainer;
      const eastExitPath = context.mtMoonFossilTaken
        ? enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && /:5:10$/iu.test(option.id))
          ?? enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && /:25:21$/iu.test(option.id))
        : null;
      if (eastExitPath) return eastExitPath;
    }
    if (oneF && deeper && tile && new RegExp(`:${tile[1]}:${tile[2]}$`, 'iu').test(deeper.id)) return oneF;
    if (deeper) return deeper;
    const oneFForwardLadder = enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && /:31:16$/iu.test(option.id))
      ?? enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && /:5:6$/iu.test(option.id))
      ?? enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && !/:19:14$/iu.test(option.id));
    if (oneFForwardLadder) return oneFForwardLadder;
    if (currentTileWarp && !/MAP_ROUTE4/iu.test(currentTileWarp.action?.target ?? '')) return currentTileWarp;
    const caveWarp = enabled.find((option) => /MAP_MT_MOON_B1F/iu.test(option.action?.target ?? '') && !/MAP_MT_MOON_1F/iu.test(option.action?.target ?? ''));
    if (caveWarp) return caveWarp;
    if (route4Exit) return route4Exit;
  }
  const route2Position = /ROUTE\s*2, facing \w+ at \d+, (\d+)\./iu.exec(snapshot.summary);
  if (route2Position && Number.parseInt(route2Position[1], 10) >= 50) {
    const forestEntrance = enabledOptionMatching(enabled, /viridian forest south entrance|MAP_ROUTE2_VIRIDIAN_FOREST_SOUTH_ENTRANCE/iu);
    if (forestEntrance) return forestEntrance;
  }
  if (/ROUTE\s*2/iu.test(snapshot.summary)) {
    const southGatehouseBacktrack = enabledOptionMatching(enabled, /map-route2:6:10/iu);
    const forestWarp = enabledOptionMatching(enabled, /viridian forest|MAP_VIRIDIAN_FOREST/iu);
    if (southGatehouseBacktrack && forestWarp) return forestWarp;
  }
  if (/VIRIDIAN FOREST/iu.test(snapshot.summary)) {
    const northEntrance = enabledOptionMatching(enabled, /viridian forest north entrance|MAP_ROUTE2_VIRIDIAN_FOREST_NORTH_ENTRANCE/iu);
    if (northEntrance) {
      context.forestNorthReached = true;
      return northEntrance;
    }
  }
  if (context.forestNorthReached && /ROUTE\s*2/iu.test(snapshot.summary)) {
    const pewterConnection = enabledOptionMatching(enabled, /pewter city|MAP_PEWTER_CITY/iu);
    if (pewterConnection) return pewterConnection;
    const route2Exit = enabledOptionMatching(enabled, /(?:^|\n)Exit to Route2\b|(?:^|\n)MAP_ROUTE2(?:\n|$)/iu);
    if (route2Exit) return route2Exit;
  }
  if (/ROUTE\s*2/iu.test(snapshot.summary)) {
    const forestWarp = enabledOptionMatching(enabled, /viridian forest|MAP_VIRIDIAN_FOREST/iu);
    if (forestWarp) return forestWarp;
  }
  if (/MAP_CINNABAR_ISLAND_MART\b/iu.test(mapIdFromSnapshot(snapshot))) {
    if (!snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
      const buy = enabled.find((option) => /^BUY items|buy items/iu.test(semanticOptionText(option)));
      if (buy) return buy;
      const escapeRope = enabled.find((option) => /Buy ESCAPE ROPE|ITEM_ESCAPE_ROPE|escape rope/iu.test(semanticOptionText(option)));
      if (escapeRope) return escapeRope;
      const confirmBuy = enabled.find((option) => /^Buy \d+ ESCAPE ROPE\b|Yes, confirm transaction/iu.test(semanticOptionText(option)));
      if (confirmBuy) return confirmBuy;
      const continueShop = enabled.find((option) => /Continue shop message|thank you|here you are/iu.test(semanticOptionText(option)));
      if (continueShop) return continueShop;
      const clerk = enabled.find((option) => /clerk/iu.test(semanticOptionText(option)) && !/Exit to Cinnabar Island|map-cinnabar-island:3:7|map-cinnabar-island:4:7|map-cinnabar-island:5:7/iu.test(semanticOptionText(option)));
      if (clerk) return clerk;
    }
    const exitMart = enabled.find((option) => /Leave shop|Stop buying|Exit to Cinnabar Island|MAP_CINNABAR_ISLAND\b/iu.test(semanticOptionText(option)));
    if (exitMart) return exitMart;
  }
  if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(`${mapIdFromSnapshot(snapshot)}\n${snapshot.summary}`)
    && !snapshotHasSecretKey(snapshot)
    && !snapshotHasInventoryItem(snapshot, 'ITEM_ESCAPE_ROPE')) {
    const mart = enabled.find((option) => /MAP_CINNABAR_ISLAND_MART\b|cinnabar island mart|mart/iu.test(semanticOptionText(option))
      && !/gym|lab|mansion|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (mart) return mart;
  }
  if (/MAP_CINNABAR_ISLAND\b|CINNABAR ISLAND/iu.test(`${mapIdFromSnapshot(snapshot)}\n${snapshot.summary}`)
    && snapshotHasSecretKey(snapshot)
    && !snapshotHasBadge(snapshot, 7)) {
    const gym = enabled.find((option) => /MAP_CINNABAR_ISLAND_GYM\b|cinnabar island gym|cinnabar gym|map-cinnabar-island-gym:20:4/iu.test(semanticOptionText(option))
      && !/pokemon mansion|MAP_POKEMON_MANSION|lab|mart|route\s*(?:20|21)|MAP_ROUTE(?:20|21)|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (gym) return gym;
  }
  if (/MAP_POKEMON_MANSION_1F\b/iu.test(mapIdFromSnapshot(snapshot)) && !snapshotHasSecretKey(snapshot)) {
    const secondFloor = enabled.find((option) => /MAP_POKEMON_MANSION_2F\b|Pokemon Mansion 2f|map-pokemon-mansion-2f:10:13/iu.test(semanticOptionText(option))
      && !/MAP_CINNABAR_ISLAND\b|cinnabar|no reachable|cannot/iu.test(semanticOptionText(option)));
    if (secondFloor) return secondFloor;
    const statue = enabled.find((option) => /PokemonMansion[_\s-]*1F[_\s-]*EventScript[_\s-]*Statue|mansion-1f-eventscript-statue|statue/iu.test(semanticOptionText(option)));
    if (statue) return statue;
  }
  const fallbackEnabled = enabled.filter((option) => !isStaleSilphElevatorDynamicExit(snapshot, option));
  const action = ROUTE_LABEL_PRIORITY
    .map((pattern) => fallbackEnabled.find((option) => {
      if (/^Enter .*(Pokemon Center|House)/iu.test(option.label)) return false;
      const text = `${option.label}\n${option.description}\n${option.action?.target ?? ''}`;
      if (hasCascadeBadge && /cerulean (?:city )?gym|MAP_CERULEAN_CITY_GYM/iu.test(text)) return false;
      if (hasCascadeBadge && !hasThunderBadge && /cerulean city (?:bike shop|house)|MAP_CERULEAN_CITY_(?!GYM\b)/iu.test(text)) return false;
      if (!hasCascadeBadge
        && /^MAP_CERULEAN_CITY$/iu.test(currentMapId)
        && !context.billPcDone
        && !snapshotHasInventoryItem(snapshot, 'ITEM_SS_TICKET')
        && /route\s*4|MAP_ROUTE4|mt\.?\s*moon|MAP_MT_MOON|mart|pokemon center|bike shop|house|MAP_CERULEAN_CITY_(?:MART|POKEMON_CENTER_1F|BIKE_SHOP|HOUSE)/iu.test(text)) {
        return false;
      }
      if (!context.parcelPickupNeeded && MART_PRIORITY_PATTERN.test(text)) return false;
      return pattern.test(text);
    }))
    .find(Boolean)
    ?? fallbackEnabled.find((option) => /^Exit to /iu.test(option.label))
    ?? fallbackEnabled.find((option) => option.category === 'interaction' && option.label !== 'Interact with what is ahead')
    ?? fallbackEnabled.find((option) => option.category === 'navigation' && !/sign|^Enter .*(Pokemon Center|House)/iu.test(option.label))
    ?? fallbackEnabled.find((option) => option.category === 'navigation' && !/sign/iu.test(option.label))
    ?? (snapshot.mode === 'overworld' ? fallbackEnabled.find((option) => option.category === 'navigation') : null)
    ?? (snapshot.mode === 'overworld' ? fallbackEnabled.find((option) => option.category !== 'menu' && option.label !== 'Interact with what is ahead') : null)
    ?? fallbackEnabled[0]
    ?? enabled[0];
  if (!action) {
    throw new HarnessError('No enabled semantic action is available.', {
      mode: snapshot.mode,
      version: snapshot.version,
      summary: snapshot.summary
    });
  }
  return action;
};

const writeCheckpoint = async (checkpointDir, sessionId, step, saveBlob, label = `step-${step}`) => {
  const safeLabel = label.replace(/[^a-z0-9._-]+/giu, '-').replace(/^-|-$/gu, '');
  const fileName = `checkpoint-${String(step).padStart(4, '0')}-${safeLabel}.json`;
  const filePath = join(checkpointDir, fileName);
  await writeJsonFile(filePath, { sessionId, step, label, save: saveBlob });
  return filePath;
};

const findLatestLegalCheckpoint = async (checkpointDir) => {
  let entries;
  try {
    entries = await readdir(resolveFromCwd(checkpointDir));
  } catch {
    return null;
  }
  const checkpoints = [];
  for (const entry of entries) {
    if (!/^checkpoint-.*\.json$/iu.test(entry)) continue;
    const path = join(checkpointDir, entry);
    try {
      const checkpoint = await readJsonFile(path);
      if (!checkpoint?.save || !Number.isInteger(checkpoint.step) || checkpoint.step < 0) continue;
      checkpoints.push({ path, checkpoint });
    } catch {
      // Ignore partial/corrupt checkpoint files; continuous mode only resumes legal saves.
    }
  }
  checkpoints.sort((left, right) => right.checkpoint.step - left.checkpoint.step || right.path.localeCompare(left.path));
  return checkpoints[0] ?? null;
};

const runSemanticGuard = async (options) => {
  validateSemanticOptions(TEXT_API_CONTRACT_OPTION_EXAMPLES, 'TEXT_API_CONTRACT_OPTION_EXAMPLES');
  validateSemanticOptions([
    {
      id: 'fish-without-rod',
      label: 'Use a fishing rod on the water ahead.',
      description: 'No fishing rod is available.',
      category: 'inspection',
      enabled: false,
      disabledReason: 'No fishing rod is available.',
      action: { type: 'inspect', target: 'water' }
    }
  ], 'semantic-item-language-examples');
  const evidence = [
    'Semantic guard: PASS',
    `Corpus: TEXT_API_CONTRACT_OPTION_EXAMPLES (${TEXT_API_CONTRACT_OPTION_EXAMPLES.length} options)`,
    `Raw-control pattern: ${RAW_CONTROL_PATTERN}`,
    'Validated fields: id, label, description, category, disabledReason, action strings',
    ''
  ].join('\n');
  if (options.evidence) await writeTextFile(options.evidence, evidence);
  console.log(evidence.trim());
};

const routePolicyEvidence = (policy, policyPath) => [
  'API Elite Four route policy: PASS',
  `Policy: ${policyPath}`,
  `Milestones: ${policy.milestones.length}`,
  `Detector signature: ${policy.detectorFunctionSignature}`,
  `Starter policy: ${policy.starterTeamPolicy.starterChoice}`,
  `Stuck thresholds: identical=${policy.stuckDetection.identicalSnapshotSummaryOptionsLimit}, noMilestone=${policy.stuckDetection.actionsWithoutMilestoneLimit}, failedActions=${policy.stuckDetection.repeatedFailedActionsLimit}`,
  'Required milestones:',
  ...REQUIRED_MILESTONE_IDS.map((id) => {
    const milestone = policy.milestones.find((entry) => entry.id === id);
    return `- ${id}: checkpoint=${milestone.checkpointLabel}; next=${milestone.nextGoalPolicy}`;
  }),
  'Allowed strategies:',
  ...policy.allowedStrategies.map((strategy) => `- ${strategy}`),
  'Forbidden strategies:',
  ...policy.forbiddenStrategies.map((strategy) => `- ${strategy}`),
  ''
].join('\n');

const runRouteValidation = async (options) => {
  const policy = await loadRoutePolicy(options.routePolicy);
  const evidence = routePolicyEvidence(policy, options.routePolicy);
  if (options.evidence) await writeTextFile(options.evidence, evidence);
  console.log(evidence.trim());
};

const runStuckDetectionTest = async (options) => {
  const policy = await loadRoutePolicy(options.routePolicy);
  const tracker = new StuckRecoveryTracker({ ...options, stuckRepeatLimit: 3, actionsWithoutMilestoneLimit: 5 }, policy);
  tracker.rememberCheckpoint({ path: '../.sisyphus/evidence/api-elite-four-checkpoints/checkpoint-0000-test.json', label: 'test-checkpoint', save: { schemaVersion: 1 } });
  const snapshot = {
    mode: 'overworld',
    version: 1,
    summary: 'Repeated deterministic test snapshot.',
    debug: { mapId: 'MAP_TEST', player: { x: 4, y: 7, facing: 'down' }, progression: { flags: [], gameStats: {} } },
    options: [
      { id: 'wait-semantically', label: 'Wait here', description: 'Remain in place.', enabled: true, action: { type: 'wait' } }
    ]
  };

  const results = [];
  try {
    for (let step = 1; step <= 4; step += 1) tracker.observeSnapshot(snapshot, step, 0);
  } catch (error) {
    results.push({ detector: 'unchanged-movement-signature', message: error.message, details: error.details });
  }

  const progressTracker = new StuckRecoveryTracker({ ...options, stuckRepeatLimit: 50, actionsWithoutMilestoneLimit: 2 }, policy);
  progressTracker.rememberCheckpoint(tracker.latestCheckpoint);
  try {
    progressTracker.observeSnapshot({ ...snapshot, version: 2, summary: 'No milestone progress test.' }, 2, 2);
  } catch (error) {
    results.push({ detector: 'actions-without-milestone-progress', message: error.message, details: error.details });
  }

  const routeProgress = new RouteProgressTracker(policy);
  routeProgress.recordAction();
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, summary: "system: PLAYER received OAK'S PARCEL from the POKéMON MART clerk." });
  if (routeProgress.actionsSinceMilestone !== 0) {
    throw new HarnessError('Route progress text did not reset the no-milestone counter.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, summary: "system: PLAYER received OAK'S PARCEL from the POKéMON MART clerk." });
  if (routeProgress.actionsSinceMilestone !== 1) {
    throw new HarnessError('Repeated route progress text reset the no-milestone counter more than once.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, summary: "LOCALID_OAKS_LAB_PROF_OAK: This is a great undertaking in POKéMON history!" });
  if (routeProgress.actionsSinceMilestone !== 0) {
    throw new HarnessError('Late Pokédex mission progress did not reset the no-milestone counter.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, mode: 'overworld', summary: 'VIRIDIAN FOREST, facing up at 39, 43.' });
  if (routeProgress.actionsSinceMilestone !== 0) {
    throw new HarnessError('Unique route movement progress did not reset the no-milestone counter.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, mode: 'overworld', summary: 'VIRIDIAN FOREST, facing up at 39, 43.' });
  if (routeProgress.actionsSinceMilestone !== 1) {
    throw new HarnessError('Repeated route movement progress reset the no-milestone counter more than once.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, mode: 'dialogue', summary: 'LOCALID_LANCE: There is one more TRAINER to face! His name is….' });
  if (routeProgress.actionsSinceMilestone !== 0) {
    throw new HarnessError('Unique Pokémon League dialogue progress did not reset the no-milestone counter.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, mode: 'dialogue', summary: 'LOCALID_LANCE: There is one more TRAINER to face! His name is….' });
  if (routeProgress.actionsSinceMilestone !== 1) {
    throw new HarnessError('Repeated Pokémon League dialogue progress reset the no-milestone counter more than once.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, mode: 'battle', summary: 'trainer battle: BULBASAUR faces WEEDLE.' });
  if (routeProgress.actionsSinceMilestone !== 0) {
    throw new HarnessError('Battle progress did not reset the no-milestone counter.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }
  routeProgress.recordAction();
  routeProgress.observe({ ...snapshot, mode: 'battle', summary: 'trainer battle: BULBASAUR faces WEEDLE.' });
  if (routeProgress.actionsSinceMilestone !== 0) {
    throw new HarnessError('Ongoing battle progress did not reset the no-milestone counter.', { actionsSinceMilestone: routeProgress.actionsSinceMilestone });
  }

  const failedActionTracker = new StuckRecoveryTracker({ ...options, repeatedFailedActionLimit: 2 }, policy);
  failedActionTracker.rememberCheckpoint(tracker.latestCheckpoint);
  try {
    failedActionTracker.recordActionFailure('retry-same-action', 409, { success: false }, 1);
    failedActionTracker.recordActionFailure('retry-same-action', 409, { success: false }, 2);
  } catch (error) {
    results.push({ detector: 'repeated-failed-action', message: error.message, details: error.details });
  }

  const actionSelection = createActionSelectionContext();
  observeActionSelectionSnapshot(actionSelection, {
    ...snapshot,
    summary: "system: PLAYER received OAK'S PARCEL from the POKéMON MART clerk.",
    debug: { inventory: { keyItems: ['ITEM_OAKS_PARCEL'] } },
    options: []
  });
  const parcelDeliveryCases = [
    {
      summary: 'VIRIDIAN CITY, facing up at 4, 4.',
      expectedId: 'go-route1',
      options: [
        { id: 'go-clerk', label: 'Go to LOCALID VIRIDIAN MART CLERK', description: 'Approach the PokéMart clerk.', enabled: true, action: { type: 'navigate', target: 'LOCALID_VIRIDIAN_MART_CLERK' } },
        { id: 'enter-gym', label: 'Enter Viridian City Gym', description: 'Try the currently closed gym.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY_GYM' } },
        { id: 'exit-mart', label: 'Exit to Viridian City', description: 'Leave the PokéMart.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } },
        { id: 'go-route1', label: 'Exit south to Route1', description: 'Return toward Pallet Town.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE1' } }
      ]
    },
    {
      summary: 'ROUTE 1, facing down at 10, 0.',
      expectedId: 'go-pallet',
      options: [
        { id: 'go-viridian', label: 'Go north to Viridian City', description: 'Return to Viridian City.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } },
        { id: 'go-pallet', label: 'Go south to Pallet Town', description: 'Return to Pallet Town.', enabled: true, action: { type: 'navigate', target: 'MAP_PALLET_TOWN' } }
      ]
    },
    {
      summary: 'PALLET TOWN, facing down at 6, 1.',
      expectedId: 'enter-oak-lab',
      options: [
        { id: 'go-route1', label: 'Exit north to Route1', description: 'Head back toward Viridian City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE1' } },
        { id: 'enter-oak-lab', label: 'Enter Pallet Town Professor Oaks Lab', description: 'Deliver Oak’s Parcel to Professor Oak.', enabled: true, action: { type: 'navigate', target: 'MAP_PALLET_TOWN_PROFESSOR_OAKS_LAB' } }
      ]
    }
  ];
  for (const parcelCase of parcelDeliveryCases) {
    const action = chooseFirstEnabledSemanticAction({ ...snapshot, summary: parcelCase.summary, options: parcelCase.options }, actionSelection);
    if (action.id !== parcelCase.expectedId) {
      throw new HarnessError('Post-parcel selector chose the wrong delivery route.', { summary: parcelCase.summary, selected: action });
    }
  }
  const postStarterPalletAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PALLET TOWN, facing down at 15, 14.',
    options: [
      { id: 'enter-oak-lab', label: 'Enter Pallet Town Professor Oaks Lab', description: 'Backtrack into Oak’s Lab.', enabled: true, action: { type: 'navigate', target: 'MAP_PALLET_TOWN_PROFESSOR_OAKS_LAB' } },
      { id: 'go-route1', label: 'Exit north to Route1', description: 'Leave Pallet Town for Route 1.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE1' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true });
  if (postStarterPalletAction.id !== 'go-route1') {
    throw new HarnessError('Post-starter Pallet selector re-entered Oak’s Lab instead of leaving to Route 1.', { selected: postStarterPalletAction });
  }
  const preParcelViridianAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing up at 25, 39.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY' },
    options: [
      { id: 'enter-center', label: 'Enter Viridian City Pokemon Center 1f', description: 'Heal at the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY_POKEMON_CENTER_1F' } },
      { id: 'enter-mart', label: 'Enter Viridian City Mart', description: 'Visit the PokéMart.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY_MART' } },
      { id: 'go-route1', label: 'Exit south to Route1', description: 'Return toward Pallet Town.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE1' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, parcelPickupNeeded: true });
  if (preParcelViridianAction.id !== 'enter-mart') {
    throw new HarnessError('Pre-parcel Viridian selector entered a non-progress location instead of the Mart.', { selected: preParcelViridianAction });
  }
  const postMarshViridianAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing down at 22, 35.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY', progression: { flags: ['FLAG_BADGE05_GET', 'FLAG_BADGE06_GET'] }, party: [{ species: 'CHARIZARD', moves: ['FLAMETHROWER'] }, { species: 'LAPRAS', moves: ['SURF'] }] },
    options: [
      { id: 'enter-mart', label: 'Enter Viridian City Mart', description: 'Visit the PokéMart.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY_MART' } },
      { id: 'walk-south', label: 'Walk south', description: 'Walk one tile south.', enabled: true, action: { type: 'move', direction: 'south' } }
    ]
  }, { ...createActionSelectionContext(), parcelPickupNeeded: false, pokedexReceived: true, soulBadgeEarned: true });
  if (postMarshViridianAction.id !== 'walk-south') {
    throw new HarnessError('Post-Marsh Viridian selector entered the Mart instead of walking toward Route 1.', { selected: postMarshViridianAction });
  }
  const postMarshRoute1Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 1, facing down at 13, 0.',
    debug: { mapId: 'MAP_ROUTE1', progression: { flags: ['FLAG_BADGE05_GET', 'FLAG_BADGE06_GET'] }, party: [{ species: 'LAPRAS', moves: ['SURF'] }] },
    options: [
      { id: 'go-viridian', label: 'Go north to Viridian City', description: 'Use the north Route 1 connection.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } },
      { id: 'go-pallet', label: 'Go south to Pallet Town', description: 'Use the south Route 1 connection.', enabled: true, action: { type: 'navigate', target: 'MAP_PALLET_TOWN' } }
    ]
  }, { ...createActionSelectionContext(), parcelPickupNeeded: false, pokedexReceived: true, soulBadgeEarned: true });
  if (postMarshRoute1Action.id !== 'go-pallet') {
    throw new HarnessError('Post-Marsh Route 1 selector returned north to Viridian instead of heading to Pallet.', { selected: postMarshRoute1Action });
  }
  const postMarshPalletAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PALLET TOWN, facing down at 12, 1.',
    debug: { mapId: 'MAP_PALLET_TOWN', progression: { flags: ['FLAG_BADGE05_GET', 'FLAG_BADGE06_GET'] }, party: [{ species: 'LAPRAS', moves: ['SURF'] }] },
    options: [
      { id: 'go-route1', label: 'Exit north to Route1', description: 'Use the north Pallet Town connection.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE1' } },
      { id: 'walk-south', label: 'Walk south', description: 'Walk one tile south.', enabled: true, action: { type: 'move', direction: 'south' } }
    ]
  }, { ...createActionSelectionContext(), parcelPickupNeeded: false, pokedexReceived: true, soulBadgeEarned: true });
  if (postMarshPalletAction.id !== 'walk-south') {
    throw new HarnessError('Post-Marsh Pallet selector returned to Route 1 instead of walking toward Surf.', { selected: postMarshPalletAction });
  }
  const postVolcanoRoute21Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 21, facing up at 13, 49.',
    debug: { mapId: 'MAP_ROUTE21_SOUTH', progression: { flags: ['FLAG_BADGE07_GET'] }, party: [{ species: 'LAPRAS', moves: ['SURF'] }] },
    options: [
      { id: 'go-cinnabar', label: 'Go south to Cinnabar Island', description: 'Return to Cinnabar Island.', enabled: true, action: { type: 'navigate', target: 'MAP_CINNABAR_ISLAND' } },
      { id: 'walk-north', label: 'Walk north', description: 'Walk one tile north.', enabled: true, action: { type: 'move', direction: 'north' } },
      { id: 'walk-south', label: 'Walk south', description: 'Walk one tile south.', enabled: true, action: { type: 'move', direction: 'south' } }
    ]
  }, { ...createActionSelectionContext(), parcelPickupNeeded: false, pokedexReceived: true });
  if (postVolcanoRoute21Action.id !== 'walk-north') {
    throw new HarnessError('Post-Volcano Route 21 selector returned to Cinnabar instead of heading north.', { selected: postVolcanoRoute21Action });
  }
  const postVolcanoRoute21BendAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 21, facing up at 13, 1.',
    debug: { mapId: 'MAP_ROUTE21_NORTH', progression: { flags: ['FLAG_BADGE07_GET'] }, party: [{ species: 'LAPRAS', moves: ['SURF'] }] },
    options: [
      { id: 'walk-north', label: 'Walk north', description: 'Walk one tile north.', enabled: true, action: { type: 'move', direction: 'north' } },
      { id: 'walk-south', label: 'Walk south', description: 'Walk one tile south.', enabled: true, action: { type: 'move', direction: 'south' } },
      { id: 'walk-west', label: 'Walk west', description: 'Walk one tile west.', enabled: true, action: { type: 'move', direction: 'west' } }
    ]
  }, { ...createActionSelectionContext(), parcelPickupNeeded: false, pokedexReceived: true });
  if (postVolcanoRoute21BendAction.id !== 'walk-west') {
    throw new HarnessError('Post-Volcano Route 21 north bend selector did not move west toward Pallet.', { selected: postVolcanoRoute21BendAction });
  }
  const postEarthCinnabarCenterAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CINNABAR ISLAND, facing up at 1, 5.',
    debug: { mapId: 'MAP_CINNABAR_ISLAND_POKEMON_CENTER_1F', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'talk-cooltrainer', label: 'Talk to CinnabarIsland PokemonCenter 1F ObjectEvent CooltrainerF', description: 'Talk to the Cooltrainer.', enabled: true, action: { type: 'talk', target: 'CinnabarIsland_PokemonCenter_1F_ObjectEvent_CooltrainerF' } },
      { id: 'exit-center', label: 'Exit to Cinnabar Island', description: 'Leave the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_CINNABAR_ISLAND' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthCinnabarCenterAction.id !== 'exit-center') {
    throw new HarnessError('Post-Earth Cinnabar Center selector talked to an NPC instead of leaving for Victory Road.', { selected: postEarthCinnabarCenterAction });
  }
  const preParcelViridianCenterAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing down at 12, 4.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY_POKEMON_CENTER_1F' },
    options: [
      { id: 'talk-gentleman', label: 'Talk to ViridianCity PokemonCenter 1F ObjectEvent Gentleman', description: 'Talk to the gentleman.', enabled: true, action: { type: 'talk', target: 'ViridianCity_PokemonCenter_1F_ObjectEvent_Gentleman' } },
      { id: 'exit-center', label: 'Exit to Viridian City', description: 'Leave the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, parcelPickupNeeded: true });
  if (preParcelViridianCenterAction.id !== 'exit-center') {
    throw new HarnessError('Pre-parcel Viridian Center selector talked to an NPC instead of leaving for the Mart route.', { selected: preParcelViridianCenterAction });
  }
  const battleShiftAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARMELEON faces HORSEA.',
    options: [
      { id: 'shift-yes', label: 'Switch Pokémon before opponent sends out', description: 'Choose yes and switch party members.', enabled: true, action: { type: 'battle', target: 'shift-yes' } },
      { id: 'shift-no', label: 'Keep battling', description: 'Choose no and keep the current Pokémon active.', enabled: true, action: { type: 'battle', target: 'shift-no' } }
    ]
  }, actionSelection);
  if (battleShiftAction.id !== 'shift-no') {
    throw new HarnessError('Battle selector accepted an optional switch prompt instead of keeping the active Pokémon.', { selected: battleShiftAction });
  }
  const waterMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARMELEON faces SHELLDER.',
    options: [
      { id: 'metal-claw', label: 'Use METAL CLAW', description: 'Attack with METAL CLAW.', enabled: true, action: { type: 'battle', target: 'metal-claw' } },
      { id: 'scratch', label: 'Use SCRATCH', description: 'Attack with SCRATCH.', enabled: true, action: { type: 'battle', target: 'scratch' } }
    ]
  }, actionSelection);
  if (waterMoveAction.id !== 'scratch') {
    throw new HarnessError('Battle selector chose resisted Metal Claw over a neutral move into Water opponents.', { selected: waterMoveAction });
  }
  const loreleiRestoreContext = createActionSelectionContext();
  const loreleiSlowbroFirstCommandAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces SLOWBRO.',
    options: [
      { id: 'battle:1:fight', label: 'Fight', description: 'Open move choices.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'battle:1:bag', label: 'Bag', description: 'Open Bag.', enabled: true, action: { type: 'battle', target: 'bag' } }
    ]
  }, loreleiRestoreContext);
  if (loreleiSlowbroFirstCommandAction.id !== 'battle:1:bag') {
    throw new HarnessError('Lorelei battle selector did not open the Bag before Charizard took Slowbro damage.', { selected: loreleiSlowbroFirstCommandAction });
  }
  const loreleiSlowbroFullRestoreAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces SLOWBRO.',
    options: [
      { id: 'battle:bag:item-full-restore', label: 'Use FULL RESTORE', description: 'Use ITEM_FULL_RESTORE.', enabled: true, action: { type: 'battle', target: 'ITEM_FULL_RESTORE' } },
      { id: 'battle:bag:cancel', label: 'Cancel', description: 'Return to battle commands.', enabled: true, action: { type: 'battle', target: 'cancel' } }
    ]
  }, loreleiRestoreContext);
  if (loreleiSlowbroFullRestoreAction.id !== 'battle:bag:item-full-restore') {
    throw new HarnessError('Lorelei battle selector opened the Bag but did not use Full Restore.', { selected: loreleiSlowbroFullRestoreAction });
  }
  const loreleiSlowbroSecondCommandAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces SLOWBRO.',
    options: [
      { id: 'battle:1:fight', label: 'Fight', description: 'Open move choices.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'battle:2:pokemon', label: 'Pokémon', description: 'Open Pokémon party.', enabled: true, action: { type: 'battle', target: 'pokemon' } },
      { id: 'battle:1:bag', label: 'Bag', description: 'Open Bag.', enabled: true, action: { type: 'battle', target: 'bag' } }
    ]
  }, loreleiRestoreContext);
  if (loreleiSlowbroSecondCommandAction.id !== 'battle:2:pokemon') {
    throw new HarnessError('Lorelei battle selector did not preserve Charizard by opening the party after the planned Full Restore.', { selected: loreleiSlowbroSecondCommandAction });
  }
  const loreleiSlowbroLaprasSwitchAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces SLOWBRO.',
    options: [
      { id: 'battle:party:0:charizard', label: 'Review active CHARIZARD', description: 'CHARIZARD is already active.', enabled: true, action: { type: 'battle', target: 'party', value: 0 } },
      { id: 'battle:party:3:lapras', label: 'Switch to LAPRAS', description: 'Send LAPRAS into battle.', enabled: true, action: { type: 'battle', target: 'party', value: 3 } }
    ]
  }, loreleiRestoreContext);
  if (loreleiSlowbroLaprasSwitchAction.id !== 'battle:party:3:lapras') {
    throw new HarnessError('Lorelei battle selector did not switch to Lapras after preserving Charizard.', { selected: loreleiSlowbroLaprasSwitchAction });
  }
  const laprasSlowbroMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces SLOWBRO.',
    options: [
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } },
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } }
    ]
  }, createActionSelectionContext());
  if (laprasSlowbroMoveAction.id !== 'surf') {
    throw new HarnessError('Lorelei battle selector spent Body Slam PP on Slowbro instead of saving it for Lapras.', { selected: laprasSlowbroMoveAction });
  }
  const laprasSlowbroConfuseContext = createActionSelectionContext();
  const laprasSlowbroFirstMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces SLOWBRO.',
    options: [
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } },
      { id: 'perish-song', label: 'Use PERISH SONG', description: 'Attack with PERISH SONG.', enabled: true, action: { type: 'battle', target: 'perish-song' } },
      { id: 'confuse-ray', label: 'Use CONFUSE RAY', description: 'Attack with CONFUSE RAY.', enabled: true, action: { type: 'battle', target: 'confuse-ray' } },
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } }
    ]
  }, laprasSlowbroConfuseContext);
  if (laprasSlowbroFirstMoveAction.id !== 'confuse-ray') {
    throw new HarnessError('Lorelei battle selector did not open Lapras vs Slowbro with Confuse Ray.', { selected: laprasSlowbroFirstMoveAction });
  }
  const laprasSlowbroSecondMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces SLOWBRO.',
    options: [
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } },
      { id: 'perish-song', label: 'Use PERISH SONG', description: 'Attack with PERISH SONG.', enabled: true, action: { type: 'battle', target: 'perish-song' } },
      { id: 'confuse-ray', label: 'Use CONFUSE RAY', description: 'Attack with CONFUSE RAY.', enabled: true, action: { type: 'battle', target: 'confuse-ray' } },
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } }
    ]
  }, laprasSlowbroConfuseContext);
  if (laprasSlowbroSecondMoveAction.id !== 'surf') {
    throw new HarnessError('Lorelei battle selector did not switch to Surf after one Confuse Ray on Slowbro.', { selected: laprasSlowbroSecondMoveAction });
  }
  const laprasMirrorMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces LAPRAS.',
    options: [
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } },
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } }
    ]
  }, createActionSelectionContext());
  if (laprasMirrorMoveAction.id !== 'body-slam') {
    throw new HarnessError('Lorelei battle selector did not save Body Slam for the Lapras mirror.', { selected: laprasMirrorMoveAction });
  }
  const laprasMirrorConfuseContext = createActionSelectionContext();
  const laprasMirrorFirstMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces LAPRAS.',
    options: [
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } },
      { id: 'perish-song', label: 'Use PERISH SONG', description: 'Attack with PERISH SONG.', enabled: true, action: { type: 'battle', target: 'perish-song' } },
      { id: 'confuse-ray', label: 'Use CONFUSE RAY', description: 'Attack with CONFUSE RAY.', enabled: true, action: { type: 'battle', target: 'confuse-ray' } },
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } }
    ]
  }, laprasMirrorConfuseContext);
  if (laprasMirrorFirstMoveAction.id !== 'perish-song') {
    throw new HarnessError('Lorelei battle selector did not open the Lapras mirror with Perish Song.', { selected: laprasMirrorFirstMoveAction });
  }
  const laprasMirrorSecondMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces LAPRAS.',
    options: [
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } },
      { id: 'perish-song', label: 'Use PERISH SONG', description: 'Attack with PERISH SONG.', enabled: true, action: { type: 'battle', target: 'perish-song' } },
      { id: 'confuse-ray', label: 'Use CONFUSE RAY', description: 'Attack with CONFUSE RAY.', enabled: true, action: { type: 'battle', target: 'confuse-ray' } },
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } }
    ]
  }, laprasMirrorConfuseContext);
  if (laprasMirrorSecondMoveAction.id !== 'body-slam') {
    throw new HarnessError('Lorelei battle selector did not switch to Body Slam after one Perish Song in the Lapras mirror.', { selected: laprasMirrorSecondMoveAction });
  }
  const laprasMirrorRestoreContext = createActionSelectionContext();
  const laprasMirrorRestoreAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces LAPRAS.',
    options: [
      { id: 'battle:1:fight', label: 'Fight', description: 'Open move choices.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'battle:1:bag', label: 'Bag', description: 'Open Bag.', enabled: true, action: { type: 'battle', target: 'bag' } }
    ]
  }, laprasMirrorRestoreContext);
  if (laprasMirrorRestoreAction.id !== 'battle:1:bag') {
    throw new HarnessError('Lorelei battle selector did not reserve Full Restore use for the Lapras mirror.', { selected: laprasMirrorRestoreAction });
  }
  const lanceReviveContext = createActionSelectionContext();
  const lanceReviveOpenBagAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: BULBASAUR faces AERODACTYL.',
    debug: {
      inventory: { items: ['ITEM_REVIVE'] },
      progression: { flags: ['FLAG_DEFEATED_LORELEI', 'FLAG_DEFEATED_BRUNO', 'FLAG_DEFEATED_AGATHA'] },
      party: [{ species: 'CHARIZARD', hp: 0 }, { species: 'LAPRAS', hp: 110 }, { species: 'BULBASAUR', hp: 16 }]
    },
    options: [
      { id: 'battle:1:fight', label: 'Fight', description: 'Open move choices.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'battle:1:bag', label: 'Bag', description: 'Open Bag.', enabled: true, action: { type: 'battle', target: 'bag' } }
    ]
  }, lanceReviveContext);
  if (lanceReviveOpenBagAction.id !== 'battle:1:bag') {
    throw new HarnessError('Lance battle selector did not open the Bag to use a remaining Revive.', { selected: lanceReviveOpenBagAction });
  }
  const lanceUseReviveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: BULBASAUR faces AERODACTYL.',
    debug: {
      inventory: { items: ['ITEM_REVIVE'] },
      progression: { flags: ['FLAG_DEFEATED_LORELEI', 'FLAG_DEFEATED_BRUNO', 'FLAG_DEFEATED_AGATHA'] },
      party: [{ species: 'CHARIZARD', hp: 0 }, { species: 'LAPRAS', hp: 110 }, { species: 'BULBASAUR', hp: 16 }]
    },
    options: [
      { id: 'battle:bag:item-revive', label: 'Use REVIVE', description: 'Use ITEM_REVIVE.', enabled: true, action: { type: 'battle', target: 'ITEM_REVIVE' } },
      { id: 'battle:bag:cancel', label: 'Cancel', description: 'Return to battle commands.', enabled: true, action: { type: 'battle', target: 'cancel' } }
    ]
  }, lanceReviveContext);
  if (lanceUseReviveAction.id !== 'battle:bag:item-revive') {
    throw new HarnessError('Lance battle selector opened the Bag but did not use Revive.', { selected: lanceUseReviveAction });
  }
  const ghostMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces GASTLY.',
    options: [
      { id: 'slash', label: 'Use SLASH', description: 'Attack with SLASH.', enabled: true, action: { type: 'battle', target: 'slash' } },
      { id: 'flamethrower', label: 'Use FLAMETHROWER', description: 'Attack with FLAMETHROWER.', enabled: true, action: { type: 'battle', target: 'flamethrower' } },
      { id: 'wing-attack', label: 'Use WING ATTACK', description: 'Attack with WING ATTACK.', enabled: true, action: { type: 'battle', target: 'wing-attack' } }
    ]
  }, actionSelection);
  if (ghostMoveAction.id !== 'flamethrower') {
    throw new HarnessError('Battle selector chose a Normal move over fire damage into Ghost opponents.', { selected: ghostMoveAction });
  }
  const ghostPartyAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces GASTLY.',
    options: [
      { id: 'fight', label: 'Fight', description: 'Open move choices.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'party', label: 'Open Pokémon party', description: 'Open Pokémon party.', enabled: true, action: { type: 'battle', target: 'pokemon' } }
    ]
  }, actionSelection);
  if (ghostPartyAction.id !== 'party') {
    throw new HarnessError('Battle selector kept Charizard in against a Ghost when no effective move was available.', { selected: ghostPartyAction });
  }
  const ghostPartySwitchAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces GASTLY.',
    options: [
      { id: 'switch-bulbasaur', label: 'Switch to BULBASAUR', description: 'Switch to BULBASAUR.', enabled: true, action: { type: 'battle', target: 'party', value: 2 } },
      { id: 'switch-pidgey', label: 'Switch to PIDGEY', description: 'Switch to PIDGEY.', enabled: true, action: { type: 'battle', target: 'party', value: 1 } }
    ]
  }, actionSelection);
  if (ghostPartySwitchAction.id !== 'switch-pidgey') {
    throw new HarnessError('Battle selector did not prefer Pidgey for Ghost trainer fights.', { selected: ghostPartySwitchAction });
  }
  const oakLabDeliveryAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PALLET TOWN, facing up at 6, 9.',
    options: [
      { id: 'exit-lab', label: 'Exit to Pallet Town', description: 'Leave Oak’s Lab.', enabled: true, action: { type: 'navigate', target: 'MAP_PALLET_TOWN' } },
      { id: 'go-oak', label: 'Go to LOCALID OAKS LAB PROF OAK', description: 'Deliver Oak’s Parcel to Professor Oak.', enabled: true, action: { type: 'navigate', target: 'LOCALID_OAKS_LAB_PROF_OAK' } }
    ]
  }, actionSelection);
  if (oakLabDeliveryAction.id !== 'go-oak') {
    throw new HarnessError('Oak parcel selector exited Oak’s Lab instead of going to Professor Oak.', { selected: oakLabDeliveryAction });
  }
  observeActionSelectionSnapshot(actionSelection, { ...snapshot, summary: 'LOCALID_OAKS_LAB_PROF_OAK: On the desk there is my invention, the POKéDEX!', options: [] });
  const postPokedexMartAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing up at 4, 4.',
    options: [
      { id: 'exit-mart', label: 'Exit to Viridian City', description: 'Leave the PokéMart.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } },
      { id: 'go-clerk', label: 'Go to LOCALID VIRIDIAN MART CLERK', description: 'Approach the PokéMart clerk.', enabled: true, action: { type: 'navigate', target: 'LOCALID_VIRIDIAN_MART_CLERK' } }
    ]
  }, actionSelection);
  if (postPokedexMartAction.id !== 'exit-mart') {
    throw new HarnessError('Post-Pokédex selector still prioritized Viridian Mart clerk.', { selected: postPokedexMartAction });
  }
  const postPokedexViridianAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing up at 25, 39.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY' },
    options: [
      { id: 'enter-center', label: 'Enter Viridian City Pokemon Center 1f', description: 'Heal at the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY_POKEMON_CENTER_1F' } },
      { id: 'go-route2', label: 'Exit north to Route2', description: 'Continue toward Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2' } },
      { id: 'go-route1', label: 'Exit south to Route1', description: 'Backtrack toward Pallet Town.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE1' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, parcelPickupNeeded: false });
  if (postPokedexViridianAction.id !== 'go-route2') {
    throw new HarnessError('Post-Pokédex Viridian selector entered the Center instead of continuing to Route 2.', { selected: postPokedexViridianAction });
  }
  const postPokedexViridianWalkAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing left at 22, 8.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY' },
    options: [
      { id: 'enter-mart', label: 'Enter Viridian City Mart', description: 'Visit the PokéMart.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY_MART' } },
      { id: 'walk-north', label: 'Walk north', description: 'Move one tile north.', enabled: true, action: { type: 'walk', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, parcelPickupNeeded: false });
  if (postPokedexViridianWalkAction.id !== 'walk-north') {
    throw new HarnessError('Post-catch-tutorial Viridian selector entered the Mart instead of walking north.', { selected: postPokedexViridianWalkAction });
  }
  const postPokedexViridianCenterAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing down at 12, 4.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY_POKEMON_CENTER_1F' },
    options: [
      { id: 'talk-gentleman', label: 'Talk to ViridianCity PokemonCenter 1F ObjectEvent Gentleman', description: 'Talk to the gentleman.', enabled: true, action: { type: 'talk', target: 'ViridianCity_PokemonCenter_1F_ObjectEvent_Gentleman' } },
      { id: 'exit-center', label: 'Exit to Viridian City', description: 'Leave the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, parcelPickupNeeded: false });
  if (postPokedexViridianCenterAction.id !== 'exit-center') {
    throw new HarnessError('Post-Pokédex Viridian Center selector talked to an NPC instead of leaving.', { selected: postPokedexViridianCenterAction });
  }
  const postPokedexViridianMartShopAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'dialogue',
    summary: 'LOCALID_VIRIDIAN_MART_CLERK:.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY_MART' },
    options: [
      { id: 'buy', label: 'BUY items', description: 'Open the buy menu.', enabled: true, action: { type: 'shop', target: 'buy' } },
      { id: 'sell', label: 'SELL items', description: 'Open the sell menu.', enabled: true, action: { type: 'shop', target: 'sell' } },
      { id: 'see-ya', label: 'SEE YA!', description: 'Leave the shop menu.', enabled: true, action: { type: 'shop', target: 'cancel' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false });
  if (postPokedexViridianMartShopAction.id !== 'see-ya') {
    throw new HarnessError('Post-Pokédex Viridian Mart selector stayed in the shop instead of leaving.', { selected: postPokedexViridianMartShopAction });
  }
  const ceruleanMartShopAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'dialogue',
    summary: 'CeruleanCity_Mart_ObjectEvent_Clerk:.',
    debug: { mapId: 'MAP_CERULEAN_CITY_MART' },
    options: [
      { id: 'buy', label: 'BUY items', description: 'Open the buy menu.', enabled: true, action: { type: 'shop', target: 'buy' } },
      { id: 'see-ya', label: 'SEE YA!', description: 'Leave the shop menu.', enabled: true, action: { type: 'shop', target: 'cancel' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false });
  if (ceruleanMartShopAction.id !== 'see-ya') {
    throw new HarnessError('Cerulean Mart selector stayed in an optional shop instead of leaving.', { selected: ceruleanMartShopAction });
  }
  const ceruleanMartExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing up at 2, 5.',
    debug: { mapId: 'MAP_CERULEAN_CITY_MART' },
    options: [
      { id: 'talk-clerk', label: 'Talk to CeruleanCity Mart ObjectEvent Clerk', description: 'Talk to the shop clerk.', enabled: true, action: { type: 'interact', target: 'CeruleanCity_Mart_ObjectEvent_Clerk' } },
      { id: 'exit-mart', label: 'Exit to Cerulean City', description: 'Leave the Mart.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false });
  if (ceruleanMartExitAction.id !== 'exit-mart') {
    throw new HarnessError('Cerulean Mart selector talked to the clerk again instead of exiting.', { selected: ceruleanMartExitAction });
  }
  const preCascadeCeruleanCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing left at 29, 28.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE01_GET'] } },
    options: [
      { id: 'enter-mart', label: 'Enter Cerulean City Mart', description: 'Re-enter the optional Mart.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_MART' } },
      { id: 'enter-gym', label: 'Enter Cerulean City Gym', description: 'Challenge Misty.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_GYM' } },
      { id: 'go-route24', label: 'Exit north to Route24', description: 'Head toward Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE24' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false, boulderBadgeEarned: true });
  if (preCascadeCeruleanCityAction.id !== 'go-route24') {
    throw new HarnessError('Pre-Cascade Cerulean selector skipped Nugget Bridge/Bill preparation.', { selected: preCascadeCeruleanCityAction });
  }
  const preCascadeDamagedCeruleanAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing left at 29, 28.',
    debug: {
      mapId: 'MAP_CERULEAN_CITY',
      progression: { flags: ['FLAG_BADGE01_GET'] },
      party: [{ species: 'CHARMELEON', level: 18, hp: 7, maxHp: 49 }]
    },
    options: [
      { id: 'enter-center', label: 'Enter Cerulean City Pokemon Center 1f', description: 'Heal before Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_POKEMON_CENTER_1F' } },
      { id: 'go-route24', label: 'Exit north to Route24', description: 'Head toward Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE24' } },
      { id: 'enter-mart', label: 'Enter Cerulean City Mart', description: 'Re-enter the optional Mart.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_MART' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false, boulderBadgeEarned: true });
  if (preCascadeDamagedCeruleanAction.id !== 'enter-center') {
    throw new HarnessError('Pre-Cascade Cerulean selector skipped healing before the Nugget Bridge rival.', { selected: preCascadeDamagedCeruleanAction });
  }
  const preCascadeRivalTriggerStepOffAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing up at 22, 6.',
    debug: {
      mapId: 'MAP_CERULEAN_CITY',
      player: { x: 22, y: 6, facing: 'up' },
      progression: { flags: ['FLAG_BADGE01_GET'] },
      party: [{ species: 'CHARMELEON', level: 19, hp: 51, maxHp: 51 }]
    },
    options: [
      { id: 'walk-south', label: 'Walk south', description: 'Step back from the Nugget Bridge trigger.', enabled: true, action: { type: 'move', target: 'south' } },
      { id: 'go-route24', label: 'Exit north to Route24', description: 'Head toward Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE24' } },
      { id: 'go-rival', label: 'Go to LOCALID CERULEAN RIVAL', description: 'Navigate to the visible rival.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CERULEAN_RIVAL' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false, boulderBadgeEarned: true });
  if (preCascadeRivalTriggerStepOffAction.id !== 'walk-south') {
    throw new HarnessError('Pre-Cascade Cerulean selector skipped re-arming the rival trigger tile.', { selected: preCascadeRivalTriggerStepOffAction });
  }
  const preCascadeRivalTriggerStepOnAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing down at 22, 7.',
    debug: {
      mapId: 'MAP_CERULEAN_CITY',
      player: { x: 22, y: 7, facing: 'down' },
      progression: { flags: ['FLAG_BADGE01_GET'] },
      party: [{ species: 'CHARMELEON', level: 19, hp: 51, maxHp: 51 }]
    },
    options: [
      { id: 'walk-north', label: 'Walk north', description: 'Step onto the Nugget Bridge rival trigger.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'go-route24', label: 'Exit north to Route24', description: 'Head toward Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE24' } },
      { id: 'go-rival', label: 'Go to LOCALID CERULEAN RIVAL', description: 'Navigate to the visible rival.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CERULEAN_RIVAL' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false, boulderBadgeEarned: true });
  if (preCascadeRivalTriggerStepOnAction.id !== 'walk-north') {
    throw new HarnessError('Pre-Cascade Cerulean selector skipped stepping onto the rival trigger tile.', { selected: preCascadeRivalTriggerStepOnAction });
  }
  const preCascadeCeruleanCenterAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing up at 7, 4.',
    debug: {
      mapId: 'MAP_CERULEAN_CITY_POKEMON_CENTER_1F',
      progression: { flags: ['FLAG_BADGE01_GET'] },
      party: [{ species: 'CHARMELEON', level: 18, hp: 7, maxHp: 49 }]
    },
    options: [
      { id: 'go-nurse', label: 'Go to LOCALID CERULEAN NURSE', description: 'Heal the party.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CERULEAN_NURSE' } },
      { id: 'exit-center', label: 'Exit to Cerulean City', description: 'Leave the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false, boulderBadgeEarned: true });
  if (preCascadeCeruleanCenterAction.id !== 'go-nurse') {
    throw new HarnessError('Pre-Cascade Cerulean Center selector exited before healing.', { selected: preCascadeCeruleanCenterAction });
  }
  const preCascadeHealedCeruleanCenterAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'CERULEAN CITY, facing up at 7, 4.',
    debug: {
      mapId: 'MAP_CERULEAN_CITY_POKEMON_CENTER_1F',
      progression: { flags: ['FLAG_BADGE01_GET'] },
      party: [{ species: 'CHARMELEON', level: 18, hp: 49, maxHp: 49 }]
    },
    options: [
      { id: 'go-nurse', label: 'Go to LOCALID CERULEAN NURSE', description: 'Heal the party again.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CERULEAN_NURSE' } },
      { id: 'exit-center', label: 'Exit to Cerulean City', description: 'Leave the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false, boulderBadgeEarned: true });
  if (preCascadeHealedCeruleanCenterAction.id !== 'exit-center') {
    throw new HarnessError('Pre-Cascade Cerulean Center selector rehealed instead of exiting.', { selected: preCascadeHealedCeruleanCenterAction });
  }
  const teachyTvAfterPokedexContext = { ...createActionSelectionContext(), starterChosen: true, pokedexReceived: true, parcelPickupNeeded: false };
  observeActionSelectionSnapshot(teachyTvAfterPokedexContext, {
    ...snapshot,
    summary: 'system: It will teach you about the basics of being a POKéMON TRAINER.',
    debug: { inventory: { keyItems: ['ITEM_TEACHY_TV'] } },
    options: []
  });
  if (teachyTvAfterPokedexContext.parcelPickupNeeded) {
    throw new HarnessError('Teachy TV observation after Pokédex incorrectly re-enabled Oak parcel pickup.');
  }
  if (teachyTvAfterPokedexContext.teaAcquired) {
    throw new HarnessError('Teachy TV observation incorrectly counted as Tea acquisition.');
  }
  observeActionSelectionSnapshot(actionSelection, { ...snapshot, summary: "LOCALID_MIGUEL: We'll each take a fossil! No being greedy!", options: [] });
  const mtMoonFossilAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'MT. MOON, facing up at 13, 12.',
    debug: { mapId: 'MAP_MT_MOON_B2F' },
    options: [
      { id: 'talk-miguel', label: 'Talk to LOCALID MIGUEL', description: 'Talk to the Super Nerd again.', enabled: true, action: { type: 'interact', target: 'LOCALID_MIGUEL' } },
      { id: 'take-dome-fossil', label: 'Inspect LOCALID DOME FOSSIL', description: 'Choose this fossil.', enabled: true, action: { type: 'interact', target: 'LOCALID_DOME_FOSSIL' } }
    ]
  }, actionSelection);
  if (mtMoonFossilAction.id !== 'take-dome-fossil') {
    throw new HarnessError('Mt. Moon selector re-talked to Miguel instead of choosing a fossil.', { selected: mtMoonFossilAction });
  }
  const mtMoonB2fObjectiveSelection = createActionSelectionContext();
  const mtMoonB2fObjectiveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'MT. MOON, facing right at 22, 18.',
    debug: { mapId: 'MAP_MT_MOON_B2F' },
    options: [
      { id: 'return-b1f', label: 'Exit to Mt Moon B1f', description: 'Backtrack to the ladder.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_B1F' } },
      { id: 'go-grunt1', label: 'Go to MtMoon B2F ObjectEvent Grunt1', description: 'Navigate to the Rocket blocking progress.', enabled: true, action: { type: 'navigate', target: 'MtMoon_B2F_ObjectEvent_Grunt1' } },
      { id: 'go-miguel', label: 'Go to LOCALID MIGUEL', description: 'Navigate toward the fossil event.', enabled: true, action: { type: 'navigate', target: 'LOCALID_MIGUEL' } }
    ]
  }, mtMoonB2fObjectiveSelection);
  if (mtMoonB2fObjectiveAction.id !== 'go-miguel' && mtMoonB2fObjectiveAction.id !== 'go-grunt1') {
    throw new HarnessError('Mt. Moon selector preferred the B2F return warp over available objectives.', { selected: mtMoonB2fObjectiveAction });
  }
  const postFossilMiguelSelection = createActionSelectionContext();
  observeActionSelectionSnapshot(postFossilMiguelSelection, { ...snapshot, summary: "LOCALID_MIGUEL: Far away, on CINNABAR ISLAND, there's a POKéMON LAB.", options: [] });
  const mtMoonPostFossilAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'MT. MOON, facing up at 13, 12.',
    debug: { mapId: 'MAP_MT_MOON_B2F' },
    options: [
      { id: 'talk-miguel', label: 'Talk to LOCALID MIGUEL', description: 'Talk to the Super Nerd again.', enabled: true, action: { type: 'interact', target: 'LOCALID_MIGUEL' } },
      { id: 'go-b1f-east', label: 'Go to Mt. Moon B1F ladder', description: 'Continue toward the east exit.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_B1F' } }
    ]
  }, postFossilMiguelSelection);
  if (mtMoonPostFossilAction.id !== 'go-b1f-east') {
    throw new HarnessError('Mt. Moon selector re-talked to post-fossil Miguel instead of continuing.', { selected: mtMoonPostFossilAction });
  }
  observeActionSelectionSnapshot(actionSelection, { ...snapshot, summary: 'MtMoon_B2F_ObjectEvent_Grunt4: POKéMON lived here long before people came.', options: [] });
  const mtMoonPostGruntAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'MT. MOON, facing up at 37, 22.',
    debug: { mapId: 'MAP_MT_MOON_B2F' },
    options: [
      { id: 'talk-grunt4', label: 'Talk to MtMoon B2F ObjectEvent Grunt4', description: 'Talk to the defeated Rocket.', enabled: true, action: { type: 'interact', target: 'MtMoon_B2F_ObjectEvent_Grunt4' } },
      { id: 'go-b1f-east', label: 'Go to Mt. Moon B1F ladder', description: 'Continue toward the east exit.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_B1F' } }
    ]
  }, actionSelection);
  if (mtMoonPostGruntAction.id !== 'go-b1f-east') {
    throw new HarnessError('Mt. Moon selector re-talked to defeated Grunt4 instead of continuing.', { selected: mtMoonPostGruntAction });
  }
  const mtMoonGenericDefeatedGruntSelection = createActionSelectionContext();
  observeActionSelectionSnapshot(mtMoonGenericDefeatedGruntSelection, { ...snapshot, summary: 'MtMoon_B2F_ObjectEvent_Grunt1: You made me mad! TEAM ROCKET will blacklist you!', options: [] });
  const mtMoonGenericDefeatedGruntAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'MT. MOON, facing up at 20, 18.',
    debug: { mapId: 'MAP_MT_MOON_B2F' },
    options: [
      { id: 'talk-grunt1', label: 'Talk to MtMoon B2F ObjectEvent Grunt1', description: 'Talk to the defeated Rocket.', enabled: true, action: { type: 'interact', target: 'MtMoon_B2F_ObjectEvent_Grunt1' } },
      { id: 'go-b1f-east', label: 'Go to Mt. Moon B1F ladder', description: 'Continue toward the east exit.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_B1F' } }
    ]
  }, mtMoonGenericDefeatedGruntSelection);
  if (mtMoonGenericDefeatedGruntAction.id !== 'go-b1f-east') {
    throw new HarnessError('Mt. Moon selector re-talked to a defeated Rocket instead of continuing.', { selected: mtMoonGenericDefeatedGruntAction });
  }
  const mtMoonAfterFossilResumeSelection = createActionSelectionContext();
  observeActionSelectionSnapshot(mtMoonAfterFossilResumeSelection, {
    ...snapshot,
    summary: 'MT. MOON, facing left at 5, 6.',
    debug: { inventory: { keyItems: ['ITEM_DOME_FOSSIL'] } },
    options: []
  });
  const mtMoonRoute4ExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'MT. MOON, facing left at 5, 6.',
    options: [
      { id: 'go-b1f-west', label: 'Exit to Mt Moon B1f', description: 'Backtrack into the cave.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_B1F' } },
      { id: 'go-route4', label: 'Exit to Route4', description: 'Navigate to the warp point for Route4.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4' } }
    ]
  }, mtMoonAfterFossilResumeSelection);
  if (mtMoonRoute4ExitAction.id !== 'go-route4') {
    throw new HarnessError('Mt. Moon selector did not prefer Route 4 after fossil proof.', { selected: mtMoonRoute4ExitAction });
  }
  const route4PostFossilSelection = createActionSelectionContext();
  observeActionSelectionSnapshot(route4PostFossilSelection, {
    ...snapshot,
    summary: 'ROUTE 4, facing left at 19, 5.',
    debug: { inventory: { keyItems: ['ITEM_DOME_FOSSIL'] } },
    options: []
  });
  const route4PostFossilAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing left at 19, 5.',
    options: [
      { id: 'enter-mt-moon', label: 'Exit to Mt Moon 1f', description: 'Re-enter Mt. Moon.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_1F' } },
      { id: 'walk-east', label: 'Walk east', description: 'Continue east across Route 4.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, route4PostFossilSelection);
  if (route4PostFossilAction.id !== 'enter-mt-moon') {
    throw new HarnessError('Route 4 selector did not re-enter Mt. Moon when Cerulean was unreachable after fossil proof.', { selected: route4PostFossilAction });
  }
  const route4PostFossilWestSideAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing right at 12, 19.',
    options: [
      { id: 'go-route3', label: 'Go south to Route3', description: 'Backtrack to Route 3.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE3' } },
      { id: 'enter-center', label: 'Enter Route4 Pokemon Center 1f', description: 'Move toward the Route 4 Pokémon Center door area.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4_POKEMON_CENTER_1F' } },
      { id: 'enter-mt-moon-west', label: 'Enter Mt. Moon', description: 'Return through Mt. Moon toward the east exit.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_1F' } },
      { id: 'walk-east', label: 'Walk east', description: 'Try walking east along the ledge.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, route4PostFossilSelection);
  if (route4PostFossilWestSideAction.id !== 'enter-mt-moon-west') {
    throw new HarnessError('Route 4 selector looped locally instead of re-entering Mt. Moon from the west side after fossil proof.', { selected: route4PostFossilWestSideAction });
  }
  const route4BoundarySelection = createActionSelectionContext();
  observeActionSelectionSnapshot(route4BoundarySelection, {
    ...snapshot,
    summary: 'ROUTE 4, facing up at 15, 19.',
    debug: { inventory: { keyItems: ['ITEM_DOME_FOSSIL'] } },
    options: []
  });
  const route4BoundaryAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing up at 15, 19.',
    options: [
      { id: 'go-route3', label: 'Go south to Route3', description: 'Backtrack to Route 3.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE3' } },
      { id: 'enter-center', label: 'Enter Route4 Pokemon Center 1f', description: 'Move toward the Route 4 Pokémon Center door area.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4_POKEMON_CENTER_1F' } }
    ]
  }, route4BoundarySelection);
  if (route4BoundaryAction.id !== 'enter-center') {
    throw new HarnessError('Route 4 selector backtracked to Route 3 instead of moving toward the center/east path.', { selected: route4BoundaryAction });
  }
  const ceruleanGymAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing up at 8, 16.',
    details: 'You are in CERULEAN CITY on map MAP_CERULEAN_CITY_GYM at tile 8,16, facing up.',
    options: [
      { id: 'exit-gym', label: 'Exit to Cerulean City', description: 'Leave the Gym.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } },
      { id: 'go-misty', label: 'Go to CeruleanCity Gym ObjectEvent Misty', description: 'Challenge Misty.', enabled: true, action: { type: 'navigate', target: 'CeruleanCity_Gym_ObjectEvent_Misty' } }
    ]
  }, createActionSelectionContext());
  if (ceruleanGymAction.id !== 'go-misty') {
    throw new HarnessError('Cerulean Gym selector exited instead of challenging Misty.', { selected: ceruleanGymAction });
  }
  const postCascadeGymAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing up at 8, 16.',
    details: 'You are in CERULEAN CITY on map MAP_CERULEAN_CITY_GYM at tile 8,16, facing up.',
    debug: { progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'exit-gym', label: 'Exit to Cerulean City', description: 'Leave the Gym.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } },
      { id: 'go-misty', label: 'Go to CeruleanCity Gym ObjectEvent Misty', description: 'Challenge Misty again.', enabled: true, action: { type: 'navigate', target: 'CeruleanCity_Gym_ObjectEvent_Misty' } }
    ]
  }, createActionSelectionContext());
  if (postCascadeGymAction.id !== 'exit-gym') {
    throw new HarnessError('Post-Cascade selector stayed in Cerulean Gym instead of exiting toward Vermilion.', { selected: postCascadeGymAction });
  }
  const postCascadeCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 30, 22.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'enter-center', label: 'Enter Cerulean City Pokemon Center 1f', description: 'Heal before Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_POKEMON_CENTER_1F' } },
      { id: 'enter-gym', label: 'Enter Cerulean City Gym', description: 'Return to Misty’s Gym.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_GYM' } },
      { id: 'go-route5', label: 'Exit south to Route 5', description: 'Head toward Route 6 and Vermilion City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE5' } }
    ]
  }, createActionSelectionContext());
  if (postCascadeCityAction.id !== 'enter-center') {
    throw new HarnessError('Post-Cascade selector skipped the Cerulean heal before routing onward.', { selected: postCascadeCityAction });
  }
  const postCascadeHealedContext = { ...createActionSelectionContext(), postCascadeCeruleanHealNeeded: false };
      const postCascadeHealedCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 30, 22.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'enter-gym', label: 'Enter Cerulean City Gym', description: 'Return to Misty’s Gym.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_GYM' } },
      { id: 'go-route5', label: 'Exit south to Route 5', description: 'Head toward Route 6 and Vermilion City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE5' } }
    ]
  }, postCascadeHealedContext);
  if (postCascadeHealedCityAction.id !== 'go-route5') {
    throw new HarnessError('Post-Cascade healed selector re-entered Cerulean Gym instead of routing south.', { selected: postCascadeHealedCityAction });
  }
  const postThunderCeruleanCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 30, 22.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-gym', label: 'Enter Cerulean City Gym', description: 'Return to Misty’s Gym.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_GYM' } },
      { id: 'walk-east', label: 'Walk east', description: 'Move toward Route 9.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, postCascadeHealedContext);
  if (postThunderCeruleanCityAction.id !== 'walk-east') {
    throw new HarnessError('Post-Thunder selector re-entered Cerulean Gym instead of continuing toward Route 9.', { selected: postThunderCeruleanCityAction });
  }
  const postEarthCeruleanCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 26, 31.',
    details: 'You are in CERULEAN CITY on map MAP_CERULEAN_CITY at tile 26,31, facing down.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'go-little-boy', label: 'Go to CeruleanCity ObjectEvent 9', description: 'Talk to a local NPC.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CERULEAN_LITTLE_BOY' } },
      { id: 'go-route4', label: 'Exit west to Route4', description: 'Use the left Cerulean City connection from data/maps/CeruleanCity/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4' } },
      { id: 'walk-west', label: 'Walk west', description: 'Move toward the Route 4 connection.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthCeruleanCityAction.id !== 'go-route4') {
    throw new HarnessError('Post-Earth selector chose a Cerulean NPC instead of the Route 4 map connection.', { selected: postEarthCeruleanCityAction });
  }
  const postEarthCeruleanDebugFlagAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 26, 31.',
    details: 'You are in CERULEAN CITY on map MAP_CERULEAN_CITY at tile 26,31, facing down.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'go-little-boy', label: 'Go to CeruleanCity ObjectEvent 9', description: 'Talk to a local NPC.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CERULEAN_LITTLE_BOY' } },
      { id: 'go-route4', label: 'Exit west to Route4', description: 'Use the left Cerulean City connection from data/maps/CeruleanCity/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4' } }
    ]
  }, createActionSelectionContext());
  if (postEarthCeruleanDebugFlagAction.id !== 'go-route4') {
    throw new HarnessError('Post-Earth selector ignored FLAG_BADGE08_GET in debug progression.', { selected: postEarthCeruleanDebugFlagAction });
  }
  const postEarthRoute4Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing left at 107, 12.',
    details: 'You are on ROUTE 4 on map MAP_ROUTE4 at tile 107,12, facing left.',
    debug: { mapId: 'MAP_ROUTE4', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'go-cerulean', label: 'Go east to Cerulean City', description: 'Use the right Route 4 connection from data/maps/Route4/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } },
      { id: 'go-route3', label: 'Go south to Route3', description: 'Use the down Route 4 connection from data/maps/Route4/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE3' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute4Action.id !== 'go-route3') {
    throw new HarnessError('Post-Earth Route 4 selector bounced back to Cerulean instead of following the Route 3 connection.', { selected: postEarthRoute4Action });
  }
  const postEarthRoute4CornerAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing left at 86, 18.',
    details: 'You are on ROUTE 4 on map MAP_ROUTE4 at tile 86,18, facing left.',
    debug: { mapId: 'MAP_ROUTE4', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'walk-north', label: 'Walk north', description: 'Move through the Route 4 bend.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'go-cerulean', label: 'Go east to Cerulean City', description: 'Use the right Route 4 connection from data/maps/Route4/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute4CornerAction.id !== 'walk-north') {
    throw new HarnessError('Post-Earth Route 4 corner selector bounced back to Cerulean instead of following the westbound path.', { selected: postEarthRoute4CornerAction });
  }
  const postEarthRoute4AfterCornerAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing up at 86, 17.',
    details: 'You are on ROUTE 4 on map MAP_ROUTE4 at tile 86,17, facing up.',
    debug: { mapId: 'MAP_ROUTE4', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'walk-south', label: 'Walk south', description: 'Backtrack through the Route 4 bend.', enabled: true, action: { type: 'move', target: 'south' } },
      { id: 'walk-west', label: 'Walk west', description: 'Continue west across Route 4.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'go-cerulean', label: 'Go east to Cerulean City', description: 'Use the right Route 4 connection from data/maps/Route4/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute4AfterCornerAction.id !== 'walk-west') {
    throw new HarnessError('Post-Earth Route 4 after-corner selector did not continue west.', { selected: postEarthRoute4AfterCornerAction });
  }
  const postEarthRoute4WestBendAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing left at 75, 17.',
    details: 'You are on ROUTE 4 on map MAP_ROUTE4 at tile 75,17, facing left.',
    debug: { mapId: 'MAP_ROUTE4', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'walk-north', label: 'Walk north', description: 'Move through the Route 4 bend.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'go-cerulean', label: 'Go east to Cerulean City', description: 'Use the right Route 4 connection from data/maps/Route4/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute4WestBendAction.id !== 'walk-north') {
    throw new HarnessError('Post-Earth Route 4 west-bend selector bounced back to Cerulean.', { selected: postEarthRoute4WestBendAction });
  }
  const postEarthViridianRoute22Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN CITY, facing left at 19, 5.',
    details: 'You are in VIRIDIAN CITY on map MAP_VIRIDIAN_CITY at tile 19,5, facing left.',
    debug: { mapId: 'MAP_VIRIDIAN_CITY', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'go-border-tree', label: 'Go to LOCALID VIRIDIAN BORDER TREE', description: 'Navigate to the Route 2 cut tree object.', enabled: true, action: { type: 'navigate', target: 'LOCALID_VIRIDIAN_BORDER_TREE' } },
      { id: 'v1:overworld:navigate:connection:west:map-route22', label: 'Exit west to Route22', description: 'Use the left Viridian City connection from data/maps/ViridianCity/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE22' } },
      { id: 'walk-west', label: 'Walk west', description: 'Move toward Route 22.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthViridianRoute22Action.id !== 'v1:overworld:navigate:connection:west:map-route22') {
    throw new HarnessError('Post-Earth Viridian selector chose a cut-tree NPC instead of the Route 22 map connection.', { selected: postEarthViridianRoute22Action });
  }
  const postEarthRoute22NorthEntranceAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 22, facing left at 47, 7.',
    details: 'You are on ROUTE 22 on map MAP_ROUTE22 at tile 47,7, facing left.',
    debug: { mapId: 'MAP_ROUTE22', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:connection:east:map-viridian-city', label: 'Go east to Viridian City', description: 'Use the east Route 22 connection.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_CITY' } },
      { id: 'v1:overworld:navigate:door:map-route22-north-entrance:8:5', label: 'Enter Route22 North Entrance', description: 'Use the warp at 8,5 from data/maps/Route22/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE22_NORTH_ENTRANCE' } },
      { id: 'go-rival', label: 'Go to LOCALID ROUTE22 RIVAL', description: 'Navigate to the Route 22 rival object.', enabled: true, action: { type: 'navigate', target: 'LOCALID_ROUTE22_RIVAL' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute22NorthEntranceAction.id !== 'v1:overworld:navigate:door:map-route22-north-entrance:8:5') {
    throw new HarnessError('Post-Earth Route 22 selector bounced back to Viridian instead of entering the north entrance.', { selected: postEarthRoute22NorthEntranceAction });
  }
  const postEarthRoute22GatehouseRoute23Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 22 NORTH ENTRANCE, facing up at 7, 10.',
    details: 'You are in ROUTE 22 NORTH ENTRANCE on map MAP_ROUTE22_NORTH_ENTRANCE at tile 7,10, facing up.',
    debug: { mapId: 'MAP_ROUTE22_NORTH_ENTRANCE', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-route22:6:10', label: 'Exit to Route22', description: 'Use the south exit back to Route 22.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE22' } },
      { id: 'v1:overworld:navigate:warp:map-route23:7:1', label: 'Exit to Route23', description: 'Use the north warp at 7,1 from data/maps/Route22_NorthEntrance/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE23' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute22GatehouseRoute23Action.id !== 'v1:overworld:navigate:warp:map-route23:7:1') {
    throw new HarnessError('Post-Earth Route 22 north entrance selector exited back to Route 22 instead of Route 23.', { selected: postEarthRoute22GatehouseRoute23Action });
  }
  const postEarthRoute23NorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 8, 152.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 8,152, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Move back toward the Route22_NorthEntrance warp at 8,153.', enabled: true, action: { type: 'move', target: 'south' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Continue north through the Route 23 badge gate corridor.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute23NorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-Earth Route 23 selector walked back toward Route 22 instead of north.', { selected: postEarthRoute23NorthAction });
  }
  const postEarthRoute23CascadeGuardAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 10, 149.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,149, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 1 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move away from the badge gate.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move toward the badge gate.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:navigate:npc:localid-cascade-badge-guard', label: 'Go to LOCALID CASCADE BADGE GUARD', description: 'Use Route23_EventScript_CascadeBadgeGuard from data/maps/Route23/scripts.inc.', enabled: true, action: { type: 'navigate', target: 'LOCALID_CASCADE_BADGE_GUARD' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postEarthRoute23CascadeGuardAction.id !== 'v1:overworld:navigate:npc:localid-cascade-badge-guard') {
    throw new HarnessError('Post-Earth Route 23 selector moved laterally instead of checking the Cascade badge guard.', { selected: postEarthRoute23CascadeGuardAction });
  }
  const postEarthRoute23ThunderGuardAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 15, 150.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 15,150, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:talk-to:localid-cascade-badge-guard', label: 'Talk to LOCALID CASCADE BADGE GUARD', description: 'Repeat the already recognized Cascade badge guard.', enabled: true, action: { type: 'interact', target: 'LOCALID_CASCADE_BADGE_GUARD' } },
      { id: 'v1:overworld:navigate:npc:localid-thunder-badge-guard', label: 'Go to LOCALID THUNDER BADGE GUARD', description: 'Use Route23_EventScript_ThunderBadgeGuard from data/maps/Route23/scripts.inc.', enabled: true, action: { type: 'navigate', target: 'LOCALID_THUNDER_BADGE_GUARD' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 2 });
  if (postEarthRoute23ThunderGuardAction.id !== 'v1:overworld:navigate:npc:localid-thunder-badge-guard') {
    throw new HarnessError('Post-Earth Route 23 selector repeated the Cascade guard instead of advancing to Thunder.', { selected: postEarthRoute23ThunderGuardAction });
  }
  const postEarthRoute23MarshGuardAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 12, 94.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 12,94, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move laterally around the guard.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:navigate:npc:localid-marsh-badge-guard', label: 'Go to LOCALID MARSH BADGE GUARD', description: 'Navigate to reachable ground beside the Marsh badge guard.', enabled: true, action: { type: 'navigate', target: 'LOCALID_MARSH_BADGE_GUARD' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postEarthRoute23MarshGuardAction.id !== 'v1:overworld:navigate:npc:localid-marsh-badge-guard') {
    throw new HarnessError('Post-Earth Route 23 selector moved laterally instead of checking the Marsh badge guard.', { selected: postEarthRoute23MarshGuardAction });
  }
  const postEarthRoute23MarshTalkAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 11, 94.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,94, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:navigate:npc:localid-marsh-badge-guard', label: 'Go to LOCALID MARSH BADGE GUARD', description: 'Already at the Marsh badge guard route target.', enabled: true, action: { type: 'navigate', target: 'LOCALID_MARSH_BADGE_GUARD' } },
      { id: 'v1:overworld:use-surf', label: 'Use Surf', description: 'Surf across the Route 23 checkpoint water.', enabled: true, action: { type: 'fieldMove', target: 'SURF' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Move around the Marsh guard after badge approval.', enabled: true, action: { type: 'move', target: 'south' } },
      { id: 'v1:overworld:talk-to:localid-marsh-badge-guard', label: 'Talk to LOCALID MARSH BADGE GUARD', description: 'Check the Marsh badge guard.', enabled: true, action: { type: 'interact', target: 'LOCALID_MARSH_BADGE_GUARD' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postEarthRoute23MarshTalkAction.id !== 'v1:overworld:use-surf') {
    throw new HarnessError('Post-Earth Route 23 selector did not surf through the Marsh checkpoint water after badge approval.', { selected: postEarthRoute23MarshTalkAction });
  }
  const postEarthRoute23RainbowTriggerAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 20, 123.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 20,123, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move toward the Route23_EventScript_RainbowBadgeGuardTrigger at 13,123.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move away from the Rainbow badge trigger.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 3 });
  if (postEarthRoute23RainbowTriggerAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-Earth Route 23 selector did not move toward the Rainbow badge trigger.', { selected: postEarthRoute23RainbowTriggerAction });
  }
  const postEarthRoute23SoulDetourAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 16, 123.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 16,123, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Bounce along the blocked Rainbow gate row.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Move below the Route23 Rainbow guard blockage toward the Soul trigger.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 4 });
  if (postEarthRoute23SoulDetourAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-Earth Route 23 scene 4 selector did not detour below the Rainbow guard blockage.', { selected: postEarthRoute23SoulDetourAction });
  }
  const postEarthRoute23SoulDetourContinueAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 15, 124.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 15,124, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Bounce back toward the blocked Rainbow guard row.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Continue below the Route23 Rainbow guard blockage toward the Soul trigger.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 4 });
  if (postEarthRoute23SoulDetourContinueAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-Earth Route 23 scene 4 selector bounced after starting the Soul detour.', { selected: postEarthRoute23SoulDetourContinueAction });
  }
  const postEarthRoute23SoulSurfAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 14, 118.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 14,118, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Bounce off the Route 23 water edge.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:use-surf', label: 'Use Surf', description: 'Ask a Pokémon to carry you over the water ahead.', enabled: true, action: { type: 'use-surf' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 4 });
  if (postEarthRoute23SoulSurfAction.id !== 'v1:overworld:use-surf') {
    throw new HarnessError('Post-Earth Route 23 scene 4 selector walked instead of using Surf at the water edge.', { selected: postEarthRoute23SoulSurfAction });
  }
  const postEarthRoute23SoulGuardBypassAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 16, 113.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 16,113, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 4 } } },
    options: [
      { id: 'v1:overworld:talk-to:localid-soul-badge-guard', label: 'Talk to LOCALID SOUL BADGE GUARD', description: 'Use Route23_EventScript_SoulBadgeGuard from data/maps/Route23/scripts.inc.', enabled: true, action: { type: 'interact', target: 'LOCALID_SOUL_BADGE_GUARD' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Step toward Route23_EventScript_SoulBadgeGuardTrigger at 15,112.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move away from the Soul badge trigger lane.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 4 });
  if (postEarthRoute23SoulGuardBypassAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-Earth Route 23 scene 4 selector repeated Soul guard interaction instead of stepping toward the trigger lane.', { selected: postEarthRoute23SoulGuardBypassAction });
  }
  const postEarthRoute23SoulTriggerStepAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 15, 113.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 15,113, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 4 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Step onto Route23_EventScript_SoulBadgeGuardTrigger at 15,112.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Continue past the Soul badge trigger lane.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 4 });
  if (postEarthRoute23SoulTriggerStepAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-Earth Route 23 scene 4 selector did not step onto the Soul badge trigger tile.', { selected: postEarthRoute23SoulTriggerStepAction });
  }
  const postEarthRoute23MarshGuardBypassAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 10, 95.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,95, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 5 } } },
    options: [
      { id: 'v1:overworld:talk-to:localid-marsh-badge-guard', label: 'Talk to LOCALID MARSH BADGE GUARD', description: 'Use Route23_EventScript_MarshBadgeGuard from data/maps/Route23/scripts.inc.', enabled: true, action: { type: 'interact', target: 'LOCALID_MARSH_BADGE_GUARD' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Step toward Route23_EventScript_MarshBadgeGuardTrigger at 9,94.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move away from the Marsh badge trigger lane.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 5 });
  if (postEarthRoute23MarshGuardBypassAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-Earth Route 23 scene 5 selector repeated Marsh guard interaction instead of stepping toward the trigger lane.', { selected: postEarthRoute23MarshGuardBypassAction });
  }
  const postEarthRoute23MarshTriggerStepAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 9, 95.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 9,95, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 5 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Step onto Route23_EventScript_MarshBadgeGuardTrigger at 9,94.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Continue past the Marsh badge trigger lane.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 5 });
  if (postEarthRoute23MarshTriggerStepAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-Earth Route 23 scene 5 selector did not step onto the Marsh badge trigger tile.', { selected: postEarthRoute23MarshTriggerStepAction });
  }
  const postEarthRoute23VictoryRoadGateAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 6, 36.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 6,36, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:talk-to:localid-earth-badge-guard', label: 'Talk to LOCALID EARTH BADGE GUARD', description: 'Repeat Route23_EventScript_EarthBadgeGuard from data/maps/Route23/scripts.inc.', enabled: true, action: { type: 'interact', target: 'LOCALID_EARTH_BADGE_GUARD' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move toward the Victory Road warp at 5,28.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-1f:5:28', label: 'Go to MAP_VICTORY_ROAD_1F', description: 'Use the Route 23 warp at 5,28.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_1F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postEarthRoute23VictoryRoadGateAction.id !== 'v1:overworld:navigate:warp:map-victory-road-1f:5:28'
    && postEarthRoute23VictoryRoadGateAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-Earth Route 23 scene 8 selector repeated Earth guard instead of routing to Victory Road.', { selected: postEarthRoute23VictoryRoadGateAction });
  }
  const postBlackoutRoute23BottomLaneAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 7, 149.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 7,149, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Bounce along the bottom guard lane.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Step out of the bottom Route23 guard lane before routing north.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23BottomLaneAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector bounced on the bottom lane instead of stepping south.', { selected: postBlackoutRoute23BottomLaneAction });
  }
  const postBlackoutRoute23BottomLaneEastAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing down at 7, 150.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 7,150, facing down.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Return to the bottom guard lane.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move toward the open Route23 column.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23BottomLaneEastAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not move east along the bottom lane.', { selected: postBlackoutRoute23BottomLaneEastAction });
  }
  const postBlackoutRoute23LowerRowEastAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 12, 150.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 12,150, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the lower Route23 row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Continue east along the lower Route23 row.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23LowerRowEastAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not continue east along the lower row.', { selected: postBlackoutRoute23LowerRowEastAction });
  }
  const postBlackoutRoute23LowerRowNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 13, 150.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 13,150, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the lower Route23 row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Turn north from the lower Route23 row.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23LowerRowNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not turn north from the lower row.', { selected: postBlackoutRoute23LowerRowNorthAction });
  }
  const postBlackoutRoute23ThunderLaneAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 5, 141.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,141, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Bounce along the Thunder trigger lane.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move toward the Thunder trigger row opening.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23ThunderLaneAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not move east on the Thunder lane.', { selected: postBlackoutRoute23ThunderLaneAction });
  }
  const postBlackoutRoute23ThunderLaneNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 6, 141.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 6,141, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the Thunder lane.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Step onto the cleared Thunder trigger row.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23ThunderLaneNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not turn north from the Thunder lane.', { selected: postBlackoutRoute23ThunderLaneNorthAction });
  }
  const postBlackoutRoute23OpenPocketDropAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 5, 131.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,131, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Bounce along the Route23 pocket.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop to the lower open row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketDropAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not drop from the open pocket.', { selected: postBlackoutRoute23OpenPocketDropAction });
  }
  const postBlackoutRoute23OpenPocketEastAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing down at 5, 132.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,132, facing down.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Backtrack into the Route23 pocket.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move east along the lower open row.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketEastAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not move east on the lower open row.', { selected: postBlackoutRoute23OpenPocketEastAction });
  }
  const postBlackoutRoute23OpenPocketDropAgainAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 8, 132.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 8,132, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the Route23 detour row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop to the next open row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketDropAgainAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not drop again when north was blocked.', { selected: postBlackoutRoute23OpenPocketDropAgainAction });
  }
  const postBlackoutRoute23OpenPocketContinueEastAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 10, 133.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,133, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Backtrack into the Route23 pocket.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Continue east along the lower Route23 row.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketContinueEastAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector climbed too early from the lower row.', { selected: postBlackoutRoute23OpenPocketContinueEastAction });
  }
  const postBlackoutRoute23OpenPocketDropThirdAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 11, 133.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,133, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the lower Route23 row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop to the next lower open row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketDropThirdAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not drop from the blocked lower row.', { selected: postBlackoutRoute23OpenPocketDropThirdAction });
  }
  const postBlackoutRoute23OpenPocketContinueFourthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 13, 134.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 13,134, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Backtrack into the upper pocket.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Continue east along the detour row.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketContinueFourthAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector climbed too early from the fourth detour row.', { selected: postBlackoutRoute23OpenPocketContinueFourthAction });
  }
  const postBlackoutRoute23OpenPocketTurnFourthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 14, 134.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 14,134, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the detour row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop below the pocket from the detour row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketTurnFourthAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not turn from the fourth detour row.', { selected: postBlackoutRoute23OpenPocketTurnFourthAction });
  }
  const postBlackoutRoute23OpenPocketContinueFifthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 16, 135.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 16,135, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Backtrack into the upper Route23 pocket.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Continue east through the open Route23 lane.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenPocketContinueFifthAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector climbed too early from the fifth detour row.', { selected: postBlackoutRoute23OpenPocketContinueFifthAction });
  }
  const postBlackoutRoute23OpenColumnNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 17, 135.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 17,135, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack toward the lower Route23 pocket.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Follow the open Route23 column past the cleared badge trigger rows.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenColumnNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not follow the open column north.', { selected: postBlackoutRoute23OpenColumnNorthAction });
  }
  const postBlackoutRoute23OpenColumnDropAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 14, 131.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 14,131, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the Route23 boundary row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Bounce along the Route23 boundary row.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop to the exposed row below the Route23 boundary.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenColumnDropAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not drop from the one-way boundary row.', { selected: postBlackoutRoute23OpenColumnDropAction });
  }
  const postBlackoutRoute23OpenColumnWestAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing down at 14, 132.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 14,132, facing down.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move back toward the blocked open column.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move toward the exposed northbound Route23 column.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenColumnWestAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not move west below the one-way boundary row.', { selected: postBlackoutRoute23OpenColumnWestAction });
  }
  const postBlackoutRoute23OpenColumnNorthboundAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 11, 132.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,132, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move away from the exposed Route23 column.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Follow the exposed Route23 column north.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenColumnNorthboundAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not follow the exposed northbound column.', { selected: postBlackoutRoute23OpenColumnNorthboundAction });
  }
  const postBlackoutRoute23OpenColumnContinueNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 11, 131.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,131, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Backtrack to the Route23 row below.', enabled: true, action: { type: 'move', target: 'south' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Continue north on the exposed Route23 column.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23OpenColumnContinueNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not continue north on the exposed column.', { selected: postBlackoutRoute23OpenColumnContinueNorthAction });
  }
  const postBlackoutRoute23RainbowBoundaryDropAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 5, 123.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,123, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Bounce along the Rainbow badge boundary row.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop below the Rainbow badge boundary row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23RainbowBoundaryDropAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not drop from the Rainbow boundary row.', { selected: postBlackoutRoute23RainbowBoundaryDropAction });
  }
  const postBlackoutRoute23RainbowBoundaryEastAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing down at 6, 124.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 6,124, facing down.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Backtrack to the Rainbow badge boundary row.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move toward the exposed Rainbow northbound column.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23RainbowBoundaryEastAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not move east below the Rainbow boundary row.', { selected: postBlackoutRoute23RainbowBoundaryEastAction });
  }
  const postBlackoutRoute23RainbowBoundaryNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 12, 124.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 12,124, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move past the exposed Rainbow northbound column.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Follow the exposed Rainbow northbound column.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23RainbowBoundaryNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not turn north on the exposed Rainbow column.', { selected: postBlackoutRoute23RainbowBoundaryNorthAction });
  }
  const postBlackoutRoute23SoulApproachNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 13, 118.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 13,118, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack beside the Soul badge approach.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Continue north toward the cleared Soul badge row.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23SoulApproachNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not continue north beside the Soul badge approach.', { selected: postBlackoutRoute23SoulApproachNorthAction });
  }
  const postBlackoutRoute23SoulApproachSurfAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 13, 118.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 13,118, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack beside the Soul badge approach.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:use-surf', label: 'Use Surf', description: 'Use Surf on the water ahead.', enabled: true, action: { type: 'fieldMove', target: 'SURF' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23SoulApproachSurfAction.id !== 'v1:overworld:use-surf') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not Surf from the Soul badge approach water edge.', { selected: postBlackoutRoute23SoulApproachSurfAction });
  }
  const postBlackoutRoute23SoulCrossingAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 5, 112.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,112, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack across the Route23 Soul badge row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Continue across the Route23 Soul badge row toward the exposed north lane.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop from the Route23 Soul badge row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23SoulCrossingAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector bounced west on the Soul badge crossing.', { selected: postBlackoutRoute23SoulCrossingAction });
  }
  const postBlackoutRoute23SoulCrossingMidAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 10, 112.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,112, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack across the Route23 Soul badge row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Continue across the Route23 Soul badge row toward the exposed north lane.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop from the Route23 Soul badge row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23SoulCrossingMidAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector bounced west in the middle of the Soul badge crossing.', { selected: postBlackoutRoute23SoulCrossingMidAction });
  }
  const postBlackoutRoute23SoulCrossingBlockedAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 11, 112.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,112, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack across the Route23 Soul badge row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop from the Route23 Soul badge row to the next open lane.', enabled: true, action: { type: 'move', target: 'south' } },
      { id: 'v1:overworld:read-sign', label: 'Read sign', description: 'Read the Victory Road gate sign.', enabled: true, action: { type: 'interact', target: 'SIGN' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23SoulCrossingBlockedAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector bounced west or read a sign at the blocked Soul crossing.', { selected: postBlackoutRoute23SoulCrossingBlockedAction });
  }
  const postBlackoutRoute23SoulCrossingSurfAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing down at 11, 112.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,112, facing down.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack across the Route23 Soul badge row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:use-surf', label: 'Use Surf', description: 'Use Surf on the water ahead below the Route23 Soul badge row.', enabled: true, action: { type: 'fieldMove', target: 'SURF' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23SoulCrossingSurfAction.id !== 'v1:overworld:use-surf') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not Surf from the blocked Soul crossing water edge.', { selected: postBlackoutRoute23SoulCrossingSurfAction });
  }
  const postBlackoutRoute23SoulMarshGuardTargetAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 5, 113.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,113, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Turn into the dead Soul badge trigger row.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Continue west across the Route23 Soul badge water row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:navigate:npc:localid-marsh-badge-guard', label: 'Go to LOCALID MARSH BADGE GUARD', description: 'Route to Route23_EventScript_MarshBadgeGuard at LOCALID_MARSH_BADGE_GUARD.', enabled: true, action: { type: 'navigate', target: 'LOCALID_MARSH_BADGE_GUARD' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23SoulMarshGuardTargetAction.id !== 'v1:overworld:navigate:npc:localid-marsh-badge-guard') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not use the C-backed Marsh guard target from the Soul water row.', { selected: postBlackoutRoute23SoulMarshGuardTargetAction });
  }
  const postBlackoutRoute23SoulWaterRowAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 5, 113.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 5,113, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Turn into the dead Soul badge trigger row.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Continue west across the Route23 Soul badge water row.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23SoulWaterRowAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector left the Soul badge water row too early.', { selected: postBlackoutRoute23SoulWaterRowAction });
  }
  const postBlackoutRoute23SoulLeftChannelAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing left at 2, 113.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 2,113, facing left.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Backtrack across the Route23 Soul badge water row.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Follow the left Route23 channel north toward the Marsh badge row.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23SoulLeftChannelAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not follow the left channel north after the Soul water row.', { selected: postBlackoutRoute23SoulLeftChannelAction });
  }
  const postBlackoutRoute23MarshApproachNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 13, 107.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 13,107, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move toward the Marsh badge dead pocket.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Continue north on the exposed Marsh approach lane.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23MarshApproachNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector turned west too early before the Marsh badge row.', { selected: postBlackoutRoute23MarshApproachNorthAction });
  }
  const postBlackoutRoute23MarshGuardReachedAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 10, 95.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,95, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:navigate:npc:localid-marsh-badge-guard', label: 'Go to LOCALID MARSH BADGE GUARD', description: 'Already at the Marsh badge guard route target.', enabled: true, action: { type: 'navigate', target: 'LOCALID_MARSH_BADGE_GUARD' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Step toward the Route23 Marsh badge trigger lane.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23MarshGuardReachedAction.id !== 'v1:overworld:move:west') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector retargeted the Marsh guard after already reaching it.', { selected: postBlackoutRoute23MarshGuardReachedAction });
  }
  const postBlackoutRoute23MarshApproachSurfAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 8, 99.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 8,99, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack beside the Marsh badge approach.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:use-surf', label: 'Use Surf', description: 'Use Surf on the water ahead.', enabled: true, action: { type: 'fieldMove', target: 'SURF' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23MarshApproachSurfAction.id !== 'v1:overworld:use-surf') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not Surf from the Marsh badge approach water edge.', { selected: postBlackoutRoute23MarshApproachSurfAction });
  }
  const postBlackoutRoute23VictoryRoad2fGateAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 18, 28.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 18,28, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:navigate:connection:north:map-indigo-plateau-exterior', label: 'Go north to Indigo Plateau Exterior', description: 'Route 23 north connection.', enabled: true, action: { type: 'navigate', target: 'MAP_INDIGO_PLATEAU_EXTERIOR' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-2f:18:28', label: 'Exit to Victory Road 2f', description: 'Use the Route23 warp at 18,28 to MAP_VICTORY_ROAD_2F from data/maps/Route23/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_2F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute23VictoryRoad2fGateAction.id !== 'v1:overworld:navigate:warp:map-victory-road-2f:18:28') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector took the Indigo Plateau connection instead of the Victory Road 2F warp.', { selected: postBlackoutRoute23VictoryRoad2fGateAction });
  }
  const postVictoryRoadRoute23ExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 18, 28.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 18,28, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:navigate:connection:north:map-indigo-plateau-exterior', label: 'Go north to Indigo Plateau Exterior', description: 'Route 23 north connection from data/maps/Route23/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_INDIGO_PLATEAU_EXTERIOR' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-2f:18:28', label: 'Exit to Victory Road 2f', description: 'Use the Route23 warp at 18,28 to MAP_VICTORY_ROAD_2F from data/maps/Route23/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_2F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8, victoryRoadEntered: true });
  if (postVictoryRoadRoute23ExitAction.id !== 'v1:overworld:navigate:connection:north:map-indigo-plateau-exterior') {
    throw new HarnessError('Post-Victory Road Route 23 selector re-entered the cave instead of continuing north to Indigo Plateau.', { selected: postVictoryRoadRoute23ExitAction });
  }
  const postVictoryRoadRoute23TopRowAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing down at 12, 0.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 12,0, facing down.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:navigate:connection:north:map-indigo-plateau-exterior', label: 'Go north to Indigo Plateau Exterior', description: 'Route 23 north connection from data/maps/Route23/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_INDIGO_PLATEAU_EXTERIOR' } },
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Move west along the Route23 top row.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8, victoryRoadEntered: true });
  if (postVictoryRoadRoute23TopRowAction.id !== 'v1:overworld:navigate:connection:north:map-indigo-plateau-exterior') {
    throw new HarnessError('Post-Victory Road Route 23 top-row selector wandered instead of using the Indigo Plateau connection.', { selected: postVictoryRoadRoute23TopRowAction });
  }
  const indigoPlateauExteriorCenterAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'INDIGO PLATEAU, facing up at 12, 19.',
    details: 'You are on INDIGO PLATEAU on map MAP_INDIGO_PLATEAU_EXTERIOR at tile 12,19, facing up.',
    debug: { mapId: 'MAP_INDIGO_PLATEAU_EXTERIOR', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:connection:south:map-route23', label: 'Exit south to Route23', description: 'Use the IndigoPlateau_Exterior south connection to MAP_ROUTE23.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE23' } },
      { id: 'v1:overworld:navigate:warp:map-indigo-plateau-pokemon-center-1f:11:6', label: 'Enter Indigo Plateau Pokemon Center 1f', description: 'Use the IndigoPlateau_Exterior warp at 11,6 from data/maps/IndigoPlateau_Exterior/map.json.', enabled: true, action: { type: 'navigate', target: 'MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, victoryRoadEntered: true });
  if (indigoPlateauExteriorCenterAction.id !== 'v1:overworld:navigate:warp:map-indigo-plateau-pokemon-center-1f:11:6') {
    throw new HarnessError('Indigo Plateau exterior selector returned to Route 23 instead of entering the League building.', { selected: indigoPlateauExteriorCenterAction });
  }
  const postBlackoutRoute23BottomLaneNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 10, 150.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,150, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the bottom Route23 lane.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Turn north out of the bottom Route23 lane.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23BottomLaneNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not turn north from the bottom lane.', { selected: postBlackoutRoute23BottomLaneNorthAction });
  }
  const postBlackoutRoute23CascadeLaneEastAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing up at 10, 149.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 10,149, facing up.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack toward the bottom lane.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move around the Cascade badge trigger row.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23CascadeLaneEastAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not move east around the Cascade trigger row.', { selected: postBlackoutRoute23CascadeLaneEastAction });
  }
  const postBlackoutRoute23CascadeLaneNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 11, 149.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,149, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the Cascade trigger row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Step onto the cleared Cascade trigger row.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23CascadeLaneNorthAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not turn north when east was blocked on the Cascade lane.', { selected: postBlackoutRoute23CascadeLaneNorthAction });
  }
  const postBlackoutRoute23CascadeLaneDropAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 23, facing right at 11, 149.',
    details: 'You are on ROUTE 23 on map MAP_ROUTE23 at tile 11,149, facing right.',
    debug: { mapId: 'MAP_ROUTE23', progression: { flags: ['FLAG_BADGE08_GET'], vars: { VAR_MAP_SCENE_ROUTE23: 8 } } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Backtrack along the Cascade trigger row.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:south', label: 'Walk south', description: 'Drop to the open row below the Cascade trigger row.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, route23Scene: 8 });
  if (postBlackoutRoute23CascadeLaneDropAction.id !== 'v1:overworld:move:south') {
    throw new HarnessError('Post-blackout Route 23 scene 8 selector did not drop to the open lower row when blocked.', { selected: postBlackoutRoute23CascadeLaneDropAction });
  }
  const victoryRoad2FProgressWarpAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VICTORY ROAD, facing left at 1, 9.',
    details: 'You are on VICTORY ROAD on map MAP_VICTORY_ROAD_2F at tile 1,9, facing left.',
    debug: { mapId: 'MAP_VICTORY_ROAD_2F', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-victory-road-1f:1:9', label: 'Exit to Victory Road 1f', description: 'Use the return warp at VictoryRoad_2F 1,9.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_1F' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-3f:34:19', label: 'Exit to Victory Road 3f', description: 'Use the paired warp at VictoryRoad_2F 34,19.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_3F' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-3f:36:17', label: 'Exit to Victory Road 3f', description: 'Use the onward warp at VictoryRoad_2F 36,17.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_3F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (victoryRoad2FProgressWarpAction.id !== 'v1:overworld:navigate:warp:map-victory-road-3f:36:17') {
    throw new HarnessError('Victory Road 2F selector returned to 1F instead of taking an onward 3F warp.', { selected: victoryRoad2FProgressWarpAction });
  }
  const victoryRoad2FRoute23ExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VICTORY ROAD, facing right at 40, 12.',
    details: 'You are on VICTORY ROAD on map MAP_VICTORY_ROAD_2F at tile 40,12, facing right.',
    debug: { mapId: 'MAP_VICTORY_ROAD_2F', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-victory-road-3f:34:19', label: 'Exit to Victory Road 3f', description: 'Backtrack through the paired Victory Road 3F warp.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_3F' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-3f:36:17', label: 'Exit to Victory Road 3f', description: 'Use the onward warp at VictoryRoad_2F 36,17.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_3F' } },
      { id: 'v1:overworld:navigate:warp:map-route23:48:12', label: 'Exit to Route 23', description: 'Use the VictoryRoad_2F north exit to Route23.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE23' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (victoryRoad2FRoute23ExitAction.id !== 'v1:overworld:navigate:warp:map-route23:48:12') {
    throw new HarnessError('Victory Road 2F selector did not prefer the Route 23 cave exit when reachable.', { selected: victoryRoad2FRoute23ExitAction });
  }
  const victoryRoad2FCurrentRoute23ExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VICTORY ROAD, facing right at 48, 12.',
    details: 'You are on VICTORY ROAD on map MAP_VICTORY_ROAD_2F at tile 48,12, facing right.',
    debug: { mapId: 'MAP_VICTORY_ROAD_2F', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-route23:48:12', label: 'Exit to Route 23', description: 'Use the current VictoryRoad_2F exit tile back to Route23.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE23' } },
      { id: 'v1:overworld:navigate:warp:map-victory-road-3f:38:9', label: 'Exit to Victory Road 3f', description: 'Use the onward VictoryRoad_2F warp at 38,9.', enabled: true, action: { type: 'navigate', target: 'MAP_VICTORY_ROAD_3F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (victoryRoad2FCurrentRoute23ExitAction.id !== 'v1:overworld:navigate:warp:map-victory-road-3f:38:9') {
    throw new HarnessError('Victory Road 2F selector returned through the current Route 23 exit tile instead of taking an onward 3F warp.', { selected: victoryRoad2FCurrentRoute23ExitAction });
  }
  const postBlackoutFuchsiaCenterExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'FUCHSIA CITY, facing up at 14, 3.',
    details: 'You are in FUCHSIA CITY on map MAP_FUCHSIA_CITY_POKEMON_CENTER_1F at tile 14,3, facing up.',
    debug: { mapId: 'MAP_FUCHSIA_CITY_POKEMON_CENTER_1F', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:interact', label: 'Interact with what is ahead', description: 'Talk to LOCALID_FUCHSIA_NURSE.', enabled: true, action: { type: 'interact', target: 'LOCALID_FUCHSIA_NURSE' } },
      { id: 'v1:overworld:navigate:warp:map-fuchsia-city:7:8', label: 'Exit to Fuchsia City', description: 'Use the FuchsiaCity_PokemonCenter_1F exit warp to MAP_FUCHSIA_CITY.', enabled: true, action: { type: 'navigate', target: 'MAP_FUCHSIA_CITY' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true, recoveryNeeded: true });
  if (postBlackoutFuchsiaCenterExitAction.id !== 'v1:overworld:navigate:warp:map-fuchsia-city:7:8') {
    throw new HarnessError('Post-blackout Fuchsia Center selector talked to the nurse instead of exiting toward Route 15.', { selected: postBlackoutFuchsiaCenterExitAction });
  }
  const postBlackoutFuchsiaReturnAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'FUCHSIA CITY, facing up at 38, 17.',
    details: 'You are in FUCHSIA CITY on map MAP_FUCHSIA_CITY at tile 38,17, facing up.',
    debug: { mapId: 'MAP_FUCHSIA_CITY', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:sign:fuchsiacity-eventscript-slowpokesign:38:16', label: 'Go to sign', description: 'Read FuchsiaCity_EventScript_SlowpokeSign.', enabled: true, action: { type: 'navigate', target: 'SIGN' } },
      { id: 'v1:overworld:navigate:connection:east:map-route15', label: 'Exit east to Route15', description: 'Use Fuchsia City east connection to Route15.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE15' } },
      { id: 'v1:overworld:navigate:connection:south:map-route19', label: 'Exit south to Route19', description: 'Use Fuchsia City south connection to Route19.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE19' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutFuchsiaReturnAction.id !== 'v1:overworld:navigate:connection:east:map-route15') {
    throw new HarnessError('Post-blackout Fuchsia selector read a sign instead of returning toward Route 15.', { selected: postBlackoutFuchsiaReturnAction });
  }
  const postBlackoutRoute15ReturnAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 15, facing west at 72, 10.',
    details: 'You are on ROUTE 15 on map MAP_ROUTE15 at tile 72,10, facing west.',
    debug: { mapId: 'MAP_ROUTE15', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:connection:east:map-fuchsia-city', label: 'Exit east to Fuchsia City', description: 'Backtrack to Fuchsia City.', enabled: true, action: { type: 'navigate', target: 'MAP_FUCHSIA_CITY' } },
      { id: 'v1:overworld:navigate:connection:west:map-route14', label: 'Exit west to Route14', description: 'Use Route 15 west connection to Route14.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE14' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute15ReturnAction.id !== 'v1:overworld:navigate:connection:west:map-route14') {
    throw new HarnessError('Post-blackout Route 15 selector did not continue west toward Saffron.', { selected: postBlackoutRoute15ReturnAction });
  }
  const postBlackoutRoute15GateAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 15, facing left at 0, 11.',
    details: 'You are on ROUTE 15 on map MAP_ROUTE15 at tile 0,11, facing left.',
    debug: { mapId: 'MAP_ROUTE15', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:move:west', label: 'Walk west', description: 'Bounce on the Fuchsia City map edge.', enabled: true, action: { type: 'move', target: 'west' } },
      { id: 'v1:overworld:move:east', label: 'Walk east', description: 'Move toward the Route15 West Entrance gatehouse at 9,11.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'v1:overworld:navigate:warp:map-route15-west-entrance-1f:9:11', label: 'Enter Route15 West Entrance', description: 'Use the Route15 warp at 9,11 to MAP_ROUTE15_WEST_ENTRANCE_1F.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE15_WEST_ENTRANCE_1F' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute15GateAction.id !== 'v1:overworld:navigate:warp:map-route15-west-entrance-1f:9:11'
    && postBlackoutRoute15GateAction.id !== 'v1:overworld:move:east') {
    throw new HarnessError('Post-blackout Route 15 selector did not use the west gatehouse warp from the Fuchsia side.', { selected: postBlackoutRoute15GateAction });
  }
  const postBlackoutRoute15Route14Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 15, facing down at 16, 11.',
    details: 'You are on ROUTE 15 on map MAP_ROUTE15 at tile 16,11, facing down.',
    debug: { mapId: 'MAP_ROUTE15', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-route15-west-entrance-1f:16:11', label: 'Enter Route15 West Entrance', description: 'Use the Route15 warp at 16,11.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE15_WEST_ENTRANCE_1F' } },
      { id: 'v1:overworld:navigate:connection:east:map-route14', label: 'Exit east to Route14', description: 'Use Route15 connection to MAP_ROUTE14.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE14' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute15Route14Action.id !== 'v1:overworld:navigate:connection:east:map-route14') {
    throw new HarnessError('Post-blackout Route 15 selector did not prefer the Route 14 connection once reachable.', { selected: postBlackoutRoute15Route14Action });
  }
  const postBlackoutRoute12InteriorExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 12, facing up at 4, 5.',
    details: 'You are on ROUTE 12 on map MAP_ROUTE12_FISHING_HOUSE at tile 4,5, facing up.',
    debug: { mapId: 'MAP_ROUTE12_FISHING_HOUSE', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:talk-to:route12-fishinghouse-objectevent-fishinggurubrother', label: 'Talk to Fishing Guru Brother', description: 'Talk to the Fishing Guru brother.', enabled: true, action: { type: 'interact', target: 'FISHING_GURU' } },
      { id: 'v1:overworld:navigate:warp:map-route12:3:7', label: 'Exit to Route12', description: 'Use the Fishing House door back to MAP_ROUTE12.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute12InteriorExitAction.id !== 'v1:overworld:navigate:warp:map-route12:3:7') {
    throw new HarnessError('Post-blackout Route 12 interior selector did not leave the Fishing House.', { selected: postBlackoutRoute12InteriorExitAction });
  }
  const postBlackoutRoute12NorthEntranceAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 12, facing up at 12, 86.',
    details: 'You are on ROUTE 12 on map MAP_ROUTE12 at tile 12,86, facing up.',
    debug: { mapId: 'MAP_ROUTE12', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:door:map-route12-fishing-house:12:86', label: 'Enter Fishing House', description: 'Use the Route12 Fishing House door.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12_FISHING_HOUSE' } },
      { id: 'v1:overworld:navigate:warp:map-route12-north-entrance-1f:14:21', label: 'Enter Route12 North Entrance', description: 'Use the Route12 north gate warp at 14,21.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12_NORTH_ENTRANCE_1F' } },
      { id: 'v1:overworld:navigate:connection:south:map-route13', label: 'Exit south to Route13', description: 'Backtrack to Route13.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE13' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute12NorthEntranceAction.id !== 'v1:overworld:navigate:warp:map-route12-north-entrance-1f:14:21') {
    throw new HarnessError('Post-blackout Route 12 selector did not route to the north entrance.', { selected: postBlackoutRoute12NorthEntranceAction });
  }
  const postBlackoutRoute12GateNorthExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 12, facing up at 5, 1.',
    details: 'You are on ROUTE 12 on map MAP_ROUTE12_NORTH_ENTRANCE_1F at tile 5,1, facing up.',
    debug: { mapId: 'MAP_ROUTE12_NORTH_ENTRANCE_1F', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-route12-north-entrance-2f:8:10', label: 'Go upstairs', description: 'Use the gatehouse stairs.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12_NORTH_ENTRANCE_2F' } },
      { id: 'v1:overworld:navigate:warp:map-route12:5:1', label: 'Exit to Route12', description: 'Use the north-side Route12 exit at 5,1.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12', value: { x: 5, y: 1 } } },
      { id: 'v1:overworld:navigate:warp:map-route12:5:11', label: 'Exit to Route12', description: 'Use the south-side Route12 exit at 5,11.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12', value: { x: 5, y: 11 } } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute12GateNorthExitAction.id !== 'v1:overworld:navigate:warp:map-route12:5:1') {
    throw new HarnessError('Post-blackout Route 12 north gate selector did not use the north-side exit.', { selected: postBlackoutRoute12GateNorthExitAction });
  }
  const postBlackoutRoute12AboveGateAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 12, facing up at 14, 15.',
    details: 'You are on ROUTE 12 on map MAP_ROUTE12 at tile 14,15, facing up.',
    debug: { mapId: 'MAP_ROUTE12', progression: { flags: ['FLAG_BADGE08_GET'] } },
    options: [
      { id: 'v1:overworld:navigate:warp:map-route12-north-entrance-1f:14:15', label: 'Enter Route12 North Entrance', description: 'Re-enter the gatehouse from the north side.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE12_NORTH_ENTRANCE_1F' } },
      { id: 'v1:overworld:move:north', label: 'Walk north', description: 'Continue north toward Lavender Town.', enabled: true, action: { type: 'move', target: 'north' } }
    ]
  }, { ...createActionSelectionContext(), earthBadgeEarned: true });
  if (postBlackoutRoute12AboveGateAction.id !== 'v1:overworld:move:north') {
    throw new HarnessError('Post-blackout Route 12 selector re-entered the north gate from above instead of continuing north.', { selected: postBlackoutRoute12AboveGateAction });
  }
  const postThunderCeruleanHouseAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 30, 22.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-bike-shop', label: 'Exit to Cerulean City Bike Shop', description: 'Visit the Bike Shop.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_BIKE_SHOP' } },
      { id: 'enter-house2', label: 'Enter Cerulean City House2', description: 'Use the burgled house toward Route 9.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY_HOUSE2' } }
    ]
  }, postCascadeHealedContext);
  if (postThunderCeruleanHouseAction.id !== 'enter-house2') {
    throw new HarnessError('Post-Thunder selector chose a Cerulean interior other than the burgled house route.', { selected: postThunderCeruleanHouseAction });
  }
  const postThunderHouse2RearExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing up at 3, 6.',
    debug: { mapId: 'MAP_CERULEAN_CITY_HOUSE2', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'front-exit:3:7', label: 'Exit to Cerulean City', description: 'Return to the front door.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY', value: { x: 3, y: 7 } } },
      { id: 'rear-exit:4:1', label: 'Exit to Cerulean City', description: 'Leave through the rear wall hole.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY', value: { x: 4, y: 1 } } }
    ]
  }, postCascadeHealedContext);
  if (postThunderHouse2RearExitAction.id !== 'rear-exit:4:1') {
    throw new HarnessError('Post-Thunder selector did not take the burgled house rear exit.', { selected: postThunderHouse2RearExitAction });
  }
  const rockTunnelOneFForwardAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROCK TUNNEL, facing left at 4, 2.',
    debug: { mapId: 'MAP_ROCK_TUNNEL_1F', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'ladder-current:4:2', label: 'Exit to Rock Tunnel B1f', description: 'Return through the current ladder.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_B1F' } },
      { id: 'ladder-forward:20:13', label: 'Exit to Rock Tunnel B1f', description: 'Continue through the forward ladder.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_B1F' } }
    ]
  }, postCascadeHealedContext);
  if (rockTunnelOneFForwardAction.id !== 'ladder-forward:20:13') {
    throw new HarnessError('Rock Tunnel 1F selector returned through the current ladder instead of the forward ladder.', { selected: rockTunnelOneFForwardAction });
  }
  const rockTunnelB1fForwardAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROCK TUNNEL, facing left at 33, 3.',
    debug: { mapId: 'MAP_ROCK_TUNNEL_B1F', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'ladder-current:33:3', label: 'Exit to Rock Tunnel 1f', description: 'Return through the current ladder.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'ladder-forward:38:28', label: 'Exit to Rock Tunnel 1f', description: 'Continue through the forward ladder.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } }
    ]
  }, postCascadeHealedContext);
  if (rockTunnelB1fForwardAction.id !== 'ladder-current:33:3') {
    throw new HarnessError('Rock Tunnel B1F selector did not take the 33,3 ladder toward 1F 4,2.', { selected: rockTunnelB1fForwardAction });
  }
  const rockTunnelB1fNorthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROCK TUNNEL, facing right at 38, 28.',
    debug: { mapId: 'MAP_ROCK_TUNNEL_B1F', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'ladder-backtrack:38:28', label: 'Exit to Rock Tunnel 1f', description: 'Return to the north ladder.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'ladder-forward:33:3', label: 'Exit to Rock Tunnel 1f', description: 'Continue toward 1F 4,2.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } }
    ]
  }, postCascadeHealedContext);
  if (rockTunnelB1fNorthAction.id !== 'ladder-forward:33:3') {
    throw new HarnessError('Rock Tunnel B1F north selector returned through 38,28 instead of continuing to 33,3.', { selected: rockTunnelB1fNorthAction });
  }
  const rockTunnelB1fMiddleAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROCK TUNNEL, facing right at 27, 12.',
    debug: { mapId: 'MAP_ROCK_TUNNEL_B1F', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'ladder-backtrack:27:12', label: 'Exit to Rock Tunnel 1f', description: 'Return to 1F 20,13.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'ladder-forward:2:3', label: 'Exit to Rock Tunnel 1f', description: 'Continue toward the south exit.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } }
    ]
  }, postCascadeHealedContext);
  if (rockTunnelB1fMiddleAction.id !== 'ladder-forward:2:3') {
    throw new HarnessError('Rock Tunnel B1F middle selector returned through 27,12 instead of continuing to 2,3.', { selected: rockTunnelB1fMiddleAction });
  }
  const rockTunnelExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROCK TUNNEL, facing right at 45, 2.',
    debug: { mapId: 'MAP_ROCK_TUNNEL_1F', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'backtrack-ladder:45:2', label: 'Exit to Rock Tunnel B1f', description: 'Backtrack into B1F.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_B1F' } },
      { id: 'leave-cave:map-route10:17:2', label: 'Exit to Route10', description: 'Backtrack to the north Route 10 entrance.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE10' } }
    ]
  }, postCascadeHealedContext);
  if (rockTunnelExitAction.id !== 'backtrack-ladder:45:2') {
    throw new HarnessError('Rock Tunnel north-exit selector left through the north Route 10 entrance instead of continuing through B1F.', { selected: rockTunnelExitAction });
  }
  const route10SouthSideAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 10, facing up at 8, 19.',
    debug: { mapId: 'MAP_ROUTE10', player: { x: 8, y: 19, facing: 'up' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-cave', label: 'Exit to Rock Tunnel 1f', description: 'Backtrack into Rock Tunnel.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'walk-south', label: 'Walk south', description: 'Continue south toward Lavender Town.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, postCascadeHealedContext);
  if (route10SouthSideAction.id !== 'walk-south') {
    throw new HarnessError('Route 10 south-side selector re-entered Rock Tunnel instead of walking toward Lavender.', { selected: route10SouthSideAction });
  }
  const route10CutTreeAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 10, facing down at 8, 20.',
    debug: { mapId: 'MAP_ROUTE10', player: { x: 8, y: 20, facing: 'down' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-cave', label: 'Exit to Rock Tunnel 1f', description: 'Backtrack into Rock Tunnel.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'go-cut-tree', label: 'Go to Route10 ObjectEvent 8', description: 'Navigate beside the cut tree.', enabled: true, action: { type: 'navigate', target: 'Route10_ObjectEvent_8' } }
    ]
  }, postCascadeHealedContext);
  if (route10CutTreeAction.id !== 'go-cut-tree') {
    throw new HarnessError('Route 10 cut-tree selector did not move toward the blocking tree.', { selected: route10CutTreeAction });
  }
  const route10UseCutAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 10, facing down at 10, 21.',
    debug: { mapId: 'MAP_ROUTE10', player: { x: 10, y: 21, facing: 'down' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'talk-tree', label: 'Talk to Route10 ObjectEvent 8', description: 'Inspect the cut tree.', enabled: true, action: { type: 'interact', target: 'Route10_ObjectEvent_8' } },
      { id: 'use-cut', label: 'Use Cut', description: 'Cut down the tree in front of you.', enabled: true, action: { type: 'field-move', target: 'cut' } }
    ]
  }, postCascadeHealedContext);
  if (route10UseCutAction.id !== 'use-cut') {
    throw new HarnessError('Route 10 selector did not use Cut on the blocking tree.', { selected: route10UseCutAction });
  }
  const route10ClearedTreeAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 10, facing down at 8, 20.',
    debug: { mapId: 'MAP_ROUTE10', player: { x: 8, y: 20, facing: 'down' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-cave', label: 'Exit to Rock Tunnel 1f', description: 'Backtrack into Rock Tunnel.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'walk-east', label: 'Walk east', description: 'Move toward the cleared Route 10 path.', enabled: true, action: { type: 'move', target: 'east' } }
    ]
  }, postCascadeHealedContext);
  if (route10ClearedTreeAction.id !== 'walk-east') {
    throw new HarnessError('Route 10 cleared-tree selector backtracked instead of moving east toward the path.', { selected: route10ClearedTreeAction });
  }
  const route10HeidiPathAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 10, facing right at 9, 20.',
    debug: { mapId: 'MAP_ROUTE10', player: { x: 9, y: 20, facing: 'right' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-cave', label: 'Exit to Rock Tunnel 1f', description: 'Backtrack into Rock Tunnel.', enabled: true, action: { type: 'navigate', target: 'MAP_ROCK_TUNNEL_1F' } },
      { id: 'go-heidi', label: 'Go to Route10 ObjectEvent Heidi', description: 'Continue south along Route 10.', enabled: true, action: { type: 'navigate', target: 'Route10_ObjectEvent_Heidi' } }
    ]
  }, postCascadeHealedContext);
  if (route10HeidiPathAction.id !== 'go-heidi') {
    throw new HarnessError('Route 10 selector did not use the southward Heidi path option.', { selected: route10HeidiPathAction });
  }
  const route10AfterHeidiAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 10, facing up at 9, 28.',
    debug: { mapId: 'MAP_ROUTE10', player: { x: 9, y: 28, facing: 'up' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'talk-heidi', label: 'Talk to Route10 ObjectEvent Heidi', description: 'Repeat Heidi dialogue.', enabled: true, action: { type: 'interact', target: 'Route10_ObjectEvent_Heidi' } },
      { id: 'walk-south', label: 'Walk south', description: 'Continue south on Route 10.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, postCascadeHealedContext);
  if (route10AfterHeidiAction.id !== 'walk-south') {
    throw new HarnessError('Route 10 selector repeated Heidi instead of continuing south.', { selected: route10AfterHeidiAction });
  }
  const lavenderRoute8Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'LAVENDER TOWN, facing down at 11, 0.',
    debug: { mapId: 'MAP_LAVENDER_TOWN', player: { x: 11, y: 0, facing: 'down' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'go-route10', label: 'Exit north to Route10', description: 'Backtrack to Route 10.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE10' } },
      { id: 'go-route8', label: 'Exit west to Route8', description: 'Continue toward Celadon City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE8' } }
    ]
  }, postCascadeHealedContext);
  if (lavenderRoute8Action.id !== 'go-route8') {
    throw new HarnessError('Lavender selector backtracked to Route 10 instead of going west to Route 8.', { selected: lavenderRoute8Action });
  }
  const route8UndergroundAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 8, facing left at 71, 9.',
    debug: { mapId: 'MAP_ROUTE8', player: { x: 71, y: 9, facing: 'left' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'go-lavender', label: 'Go east to Lavender Town', description: 'Backtrack to Lavender.', enabled: true, action: { type: 'navigate', target: 'MAP_LAVENDER_TOWN' } },
      { id: 'enter-underground', label: 'Enter Underground Path East Entrance', description: 'Continue toward Celadon City.', enabled: true, action: { type: 'navigate', target: 'MAP_UNDERGROUND_PATH_EAST_ENTRANCE' } }
    ]
  }, postCascadeHealedContext);
  if (route8UndergroundAction.id !== 'enter-underground') {
    throw new HarnessError('Route 8 selector backtracked to Lavender instead of entering Underground Path.', { selected: route8UndergroundAction });
  }
  const undergroundEastEntranceAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'UNDERGROUND PATH, facing up at 6, 6.',
    debug: { mapId: 'MAP_UNDERGROUND_PATH_EAST_ENTRANCE', player: { x: 6, y: 6, facing: 'up' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'exit-route8', label: 'Exit to Route8', description: 'Backtrack to Route 8.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE8' } },
      { id: 'enter-tunnel', label: 'Enter Underground Path East West Tunnel', description: 'Continue toward Celadon City.', enabled: true, action: { type: 'navigate', target: 'MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL' } }
    ]
  }, postCascadeHealedContext);
  if (undergroundEastEntranceAction.id !== 'enter-tunnel') {
    throw new HarnessError('Underground Path east entrance selector exited back to Route 8 instead of entering the tunnel.', { selected: undergroundEastEntranceAction });
  }
  const undergroundTunnelAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'UNDERGROUND PATH, facing left at 76, 3.',
    debug: { mapId: 'MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL', player: { x: 76, y: 3, facing: 'left' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'go-east-entrance', label: 'Exit to Underground Path East Entrance', description: 'Backtrack to Route 8.', enabled: true, action: { type: 'navigate', target: 'MAP_UNDERGROUND_PATH_EAST_ENTRANCE' } },
      { id: 'go-west-entrance', label: 'Exit to Underground Path West Entrance', description: 'Continue toward Celadon City.', enabled: true, action: { type: 'navigate', target: 'MAP_UNDERGROUND_PATH_WEST_ENTRANCE' } }
    ]
  }, postCascadeHealedContext);
  if (undergroundTunnelAction.id !== 'go-west-entrance') {
    throw new HarnessError('Underground Path tunnel selector backtracked east instead of going to the west entrance.', { selected: undergroundTunnelAction });
  }
  const undergroundWestEntranceAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'UNDERGROUND PATH, facing up at 6, 6.',
    debug: { mapId: 'MAP_UNDERGROUND_PATH_WEST_ENTRANCE', player: { x: 6, y: 6, facing: 'up' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'return-tunnel', label: 'Enter Underground Path East West Tunnel', description: 'Backtrack toward Route 8.', enabled: true, action: { type: 'navigate', target: 'MAP_UNDERGROUND_PATH_EAST_WEST_TUNNEL' } },
      { id: 'exit-route7', label: 'Exit to Route7', description: 'Continue toward Celadon City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE7' } }
    ]
  }, postCascadeHealedContext);
  if (undergroundWestEntranceAction.id !== 'exit-route7') {
    throw new HarnessError('Underground Path west entrance selector re-entered the tunnel instead of exiting to Route 7.', { selected: undergroundWestEntranceAction });
  }
  const route7CeladonAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 7, facing left at 18, 9.',
    debug: { mapId: 'MAP_ROUTE7', player: { x: 18, y: 9, facing: 'left' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-underground', label: 'Enter Underground Path West Entrance', description: 'Backtrack toward Route 8.', enabled: true, action: { type: 'navigate', target: 'MAP_UNDERGROUND_PATH_WEST_ENTRANCE' } },
      { id: 'go-celadon', label: 'Exit west to Celadon City', description: 'Continue toward Rainbow Badge.', enabled: true, action: { type: 'navigate', target: 'MAP_CELADON_CITY' } }
    ]
  }, postCascadeHealedContext);
  if (route7CeladonAction.id !== 'go-celadon') {
    throw new HarnessError('Route 7 selector backtracked into Underground Path instead of continuing to Celadon.', { selected: route7CeladonAction });
  }
  const route16GateAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 16, facing left at 1, 3.',
    debug: { mapId: 'MAP_ROUTE16_NORTH_ENTRANCE_1F', player: { x: 1, y: 3, facing: 'left' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'exit-west-route16:1:3', label: 'Exit to Route16', description: 'Backtrack to the west side of Route 16.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE16' } },
      { id: 'exit-east-route16:11:3', label: 'Exit to Route16', description: 'Return to the Celadon side of Route 16.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE16' } }
    ]
  }, postCascadeHealedContext);
  if (route16GateAction.id !== 'exit-east-route16:11:3') {
    throw new HarnessError('Route 16 north gate selector used the west exit instead of returning toward Celadon.', { selected: route16GateAction });
  }
  const route16CeladonAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 16, facing right at 27, 6.',
    debug: { mapId: 'MAP_ROUTE16', player: { x: 27, y: 6, facing: 'right' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'enter-route16-gate', label: 'Exit to Route16 North Entrance 1f', description: 'Backtrack into the gate.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE16_NORTH_ENTRANCE_1F' } },
      { id: 'go-celadon', label: 'Go east to Celadon City', description: 'Return to Celadon for Rainbow Badge routing.', enabled: true, action: { type: 'navigate', target: 'MAP_CELADON_CITY' } }
    ]
  }, postCascadeHealedContext);
  if (route16CeladonAction.id !== 'go-celadon') {
    throw new HarnessError('Route 16 selector re-entered the gate instead of returning east to Celadon.', { selected: route16CeladonAction });
  }
  const celadonWestEdgeAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CELADON CITY, facing right at 0, 22.',
    debug: { mapId: 'MAP_CELADON_CITY', player: { x: 0, y: 22, facing: 'right' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'walk-east', label: 'Walk east', description: 'Move into Celadon City.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'go-route16', label: 'Exit west to Route16', description: 'Backtrack to Route 16.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE16' } }
    ]
  }, postCascadeHealedContext);
  if (celadonWestEdgeAction.id !== 'walk-east') {
    throw new HarnessError('Celadon west-edge selector left for Route 16 instead of walking back into the city.', { selected: celadonWestEdgeAction });
  }
  const celadonGymApproachAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CELADON CITY, facing right at 11, 24.',
    debug: { mapId: 'MAP_CELADON_CITY', player: { x: 11, y: 24, facing: 'right' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'go-route16', label: 'Exit west to Route16', description: 'Backtrack to Route 16.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE16' } },
      { id: 'walk-south', label: 'Walk south', description: 'Move toward Celadon Gym.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, postCascadeHealedContext);
  if (celadonGymApproachAction.id !== 'walk-south') {
    throw new HarnessError('Celadon gym approach selector did not walk south toward the gym.', { selected: celadonGymApproachAction });
  }
  const celadonGymTreeAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CELADON CITY, facing down at 40, 34.',
    debug: { mapId: 'MAP_CELADON_CITY', player: { x: 40, y: 34, facing: 'down' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET', 'FLAG_BADGE03_GET'] } },
    options: [
      { id: 'go-route16', label: 'Exit west to Route16', description: 'Backtrack to Route 16.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE16' } },
      { id: 'use-cut', label: 'Use Cut', description: 'Cut down the tree in front of you.', enabled: true, action: { type: 'field-move', target: 'cut' } }
    ]
  }, postCascadeHealedContext);
  if (celadonGymTreeAction.id !== 'use-cut') {
    throw new HarnessError('Celadon selector did not use Cut for gym access.', { selected: celadonGymTreeAction });
  }
  const postCascadeBillDetourAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing down at 17, 27.',
    debug: { mapId: 'MAP_CERULEAN_CITY', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'go-route24', label: 'Exit north to Route24', description: 'Head toward Nugget Bridge and Bill.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE24' } },
      { id: 'go-route5', label: 'Exit south to Route5', description: 'Head toward Route 6 and Vermilion City.', enabled: false, disabledReason: 'No reachable path to the south map connection from here.', action: { type: 'navigate', target: 'MAP_ROUTE5' } },
      { id: 'walk-south', label: 'Walk south', description: 'Try walking south.', enabled: true, action: { type: 'move', target: 'south' } }
    ]
  }, postCascadeHealedContext);
  if (postCascadeBillDetourAction.id !== 'go-route24') {
    throw new HarnessError('Post-Cascade selector walked into blocked Route 5 access instead of detouring toward Bill.', { selected: postCascadeBillDetourAction });
  }
  const postRoute24RocketContext = { ...postCascadeHealedContext, route24RocketRecruitmentDone: true };
  const postRoute24RocketAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 24, facing right at 11, 15.',
    debug: { mapId: 'MAP_ROUTE24', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'talk-rocket', label: 'Talk to LOCALID ROUTE24 ROCKET', description: 'Repeat the defeated Rocket recruitment speech.', enabled: true, action: { type: 'interact', target: 'LOCALID_ROUTE24_ROCKET' } },
      { id: 'go-route25', label: 'Go east to Route25', description: 'Continue toward Bill and the Sea Cottage.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE25' } }
    ]
  }, postRoute24RocketContext);
  if (postRoute24RocketAction.id !== 'go-route25') {
    throw new HarnessError('Route 24 selector repeated the Rocket recruitment speech instead of continuing to Route 25.', { selected: postRoute24RocketAction });
  }
  const route25EntryAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 25, facing right at 0, 9.',
    debug: { mapId: 'MAP_ROUTE25', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'go-route24', label: 'Go west to Route24', description: 'Backtrack to Nugget Bridge.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE24', value: { mapId: 'MAP_ROUTE25' } } },
      { id: 'enter-sea-cottage', label: 'Enter Route25 Sea Cottage', description: 'Visit Bill in the Sea Cottage.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE25_SEA_COTTAGE', value: { mapId: 'MAP_ROUTE25' } } }
    ]
  }, postRoute24RocketContext);
  if (route25EntryAction.id !== 'enter-sea-cottage') {
    throw new HarnessError('Route 25 selector backtracked to Route 24 instead of entering Bill’s Sea Cottage.', { selected: route25EntryAction });
  }
  const billPcContext = { ...postRoute24RocketContext, billPcNeeded: true };
  const billPcWalkAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 25, facing up at 7, 6.',
    debug: { mapId: 'MAP_ROUTE25_SEA_COTTAGE', player: { x: 7, y: 6, facing: 'up' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'talk-bill', label: 'Talk to LOCALID BILL HUMAN', description: 'Repeat Bill’s teleporter request.', enabled: true, action: { type: 'interact', target: 'LOCALID_BILL_HUMAN' } },
      { id: 'walk-west', label: 'Walk west', description: 'Move toward Bill’s PC.', enabled: true, action: { type: 'move', target: 'west' } }
    ]
  }, billPcContext);
  if (billPcWalkAction.id !== 'walk-west') {
    throw new HarnessError('Bill PC selector talked to Bill again instead of walking to the PC.', { selected: billPcWalkAction });
  }
  const billPcInteractAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 25, facing up at 4, 6.',
    debug: { mapId: 'MAP_ROUTE25_SEA_COTTAGE', player: { x: 4, y: 6, facing: 'up' }, progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'talk-bill', label: 'Talk to LOCALID BILL HUMAN', description: 'Backtrack to Bill.', enabled: true, action: { type: 'interact', target: 'LOCALID_BILL_HUMAN' } },
      { id: 'inspect-pc', label: 'Inspect object', description: 'Run the Cell Separation System on Bill’s PC.', enabled: true, action: { type: 'inspect-object', target: 'ahead' } },
      { id: 'interact-pc', label: 'Interact with what is ahead', description: 'Fallback PC interaction.', enabled: true, action: { type: 'interact', target: 'ahead' } }
    ]
  }, billPcContext);
  if (billPcInteractAction.id !== 'inspect-pc') {
    throw new HarnessError('Bill PC selector failed to interact with the PC once positioned.', { selected: billPcInteractAction });
  }
  const billPcTriggerAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 25, facing left at 3, 4.',
    debug: {
      mapId: 'MAP_ROUTE25_SEA_COTTAGE',
      player: { x: 3, y: 4, facing: 'left' },
      progression: { flags: ['FLAG_BADGE01_GET', 'BILL_IN_TELEPORTER'] }
    },
    options: [
      { id: 'walk-east', label: 'Walk east', description: 'Move near Bill’s PC.', enabled: true, action: { type: 'move', target: 'east' } },
      { id: 'go-computer', label: 'Go to Route25 SeaCottage EventScript Computer', description: 'Navigate to Bill’s computer.', enabled: true, action: { type: 'navigate', target: 'Route25_SeaCottage_EventScript_Computer' } },
      { id: 'talk-bill', label: 'Go to LOCALID BILL HUMAN', description: 'Repeat Bill’s teleporter request.', enabled: true, action: { type: 'navigate', target: 'LOCALID_BILL_HUMAN' } }
    ]
  }, billPcContext);
  if (billPcTriggerAction.id !== 'go-computer') {
    throw new HarnessError('Bill PC selector ignored the direct computer trigger option.', { selected: billPcTriggerAction });
  }
  const billDoneContext = { ...billPcContext, billPcNeeded: false, billPcDone: true };
  const billDoneExitAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 25, facing up at 11, 9.',
    debug: { mapId: 'MAP_ROUTE25_SEA_COTTAGE', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_GOT_SS_TICKET'] } },
    options: [
      { id: 'talk-bill', label: 'Talk to LOCALID BILL HUMAN', description: 'Hear Bill talk about the S.S. Anne again.', enabled: true, action: { type: 'interact', target: 'LOCALID_BILL_HUMAN' } },
      { id: 'exit-cottage', label: 'Exit to Route25', description: 'Leave Bill’s Sea Cottage.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE25' } }
    ]
  }, billDoneContext);
  if (billDoneExitAction.id !== 'exit-cottage') {
    throw new HarnessError('Bill completion selector talked to Bill again instead of exiting the cottage.', { selected: billDoneExitAction });
  }
  const postCascadeCeruleanInteriorAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'CERULEAN CITY, facing up at 5, 8.',
    debug: { mapId: 'MAP_CERULEAN_CITY_BIKE_SHOP', progression: { flags: ['FLAG_BADGE01_GET', 'FLAG_BADGE02_GET'] } },
    options: [
      { id: 'go-clerk', label: 'Go to CeruleanCity BikeShop ObjectEvent Clerk', description: 'Browse the bike counter.', enabled: true, action: { type: 'navigate', target: 'CeruleanCity_BikeShop_ObjectEvent_Clerk' } },
      { id: 'exit-bike-shop', label: 'Exit to Cerulean City', description: 'Leave the bike shop.', enabled: true, action: { type: 'navigate', target: 'MAP_CERULEAN_CITY' } }
    ]
  }, createActionSelectionContext());
  if (postCascadeCeruleanInteriorAction.id !== 'exit-bike-shop') {
    throw new HarnessError('Post-Cascade selector stayed in a Cerulean interior instead of exiting.', { selected: postCascadeCeruleanInteriorAction });
  }
  const route2SouthAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 2, facing up at 10, 79.',
    options: [
      { id: 'go-pewter', label: 'Go north to Pewter City', description: 'Try the northern Route 2 connection.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } },
      { id: 'enter-forest-south', label: 'Enter Route2 Viridian Forest South Entrance', description: 'Enter the gatehouse toward Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2_VIRIDIAN_FOREST_SOUTH_ENTRANCE' } }
    ]
  }, actionSelection);
  if (route2SouthAction.id !== 'enter-forest-south') {
    throw new HarnessError('Route 2 south selector skipped Viridian Forest.', { selected: route2SouthAction });
  }
  const route2ForestDoorAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 2, facing left at 5, 51.',
    options: [
      { id: 'go-pewter', label: 'Go north to Pewter City', description: 'Advertised but unreachable from the south Route 2 component.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } },
      { id: 'enter-forest-south', label: 'Enter Route2 Viridian Forest South Entrance', description: 'Enter the gatehouse toward Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2_VIRIDIAN_FOREST_SOUTH_ENTRANCE' } }
    ]
  }, actionSelection);
  if (route2ForestDoorAction.id !== 'enter-forest-south') {
    throw new HarnessError('Route 2 forest-door selector chose the unreachable Pewter connection.', { selected: route2ForestDoorAction });
  }
  const route2GatehouseAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 2, facing up at 7, 10.',
    options: [
      { id: 'exit-route2', label: 'Exit to Route2', description: 'Return to Route 2.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2' } },
      { id: 'enter-forest', label: 'Exit to Viridian Forest', description: 'Continue into Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_FOREST' } }
    ]
  }, actionSelection);
  if (route2GatehouseAction.id !== 'enter-forest') {
    throw new HarnessError('Route 2 gatehouse selector returned to Route 2 instead of Viridian Forest.', { selected: route2GatehouseAction });
  }
  const route2SouthGatehouseAfterNorthContext = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 2, facing up at 7, 10.',
    options: [
      { id: 'v2:overworld:navigate:warp:map-route2:6:10', label: 'Exit to Route2', description: 'Backtrack to the Route 2 south segment.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2' } },
      { id: 'enter-forest', label: 'Exit to Viridian Forest', description: 'Continue into Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_FOREST' } }
    ]
  }, { ...actionSelection, forestNorthReached: true });
  if (route2SouthGatehouseAfterNorthContext.id !== 'enter-forest') {
    throw new HarnessError('Route 2 south gatehouse selector backtracked after forest north context.', { selected: route2SouthGatehouseAfterNorthContext });
  }
  const viridianForestAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'VIRIDIAN FOREST, facing up at 29, 62.',
    options: [
      { id: 'south-entrance', label: 'Enter Route2 Viridian Forest South Entrance', description: 'Backtrack to the Route 2 south gatehouse.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2_VIRIDIAN_FOREST_SOUTH_ENTRANCE' } },
      { id: 'north-entrance', label: 'Enter Route2 Viridian Forest North Entrance', description: 'Continue toward Pewter City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2_VIRIDIAN_FOREST_NORTH_ENTRANCE' } }
    ]
  }, actionSelection);
  if (viridianForestAction.id !== 'north-entrance') {
    throw new HarnessError('Viridian Forest selector backtracked to the south entrance.', { selected: viridianForestAction });
  }
  const route2NorthGatehouseAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 2, facing right at 7, 10.',
    options: [
      { id: 'exit-route2', label: 'Exit to Route2', description: 'Continue onto the Route 2 north segment.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2' } },
      { id: 'enter-forest', label: 'Enter Viridian Forest', description: 'Backtrack into Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_VIRIDIAN_FOREST' } }
    ]
  }, actionSelection);
  if (route2NorthGatehouseAction.id !== 'exit-route2') {
    throw new HarnessError('Route 2 north gatehouse selector backtracked into Viridian Forest.', { selected: route2NorthGatehouseAction });
  }
  const route2NorthSegmentAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 2, facing up at 5, 13.',
    options: [
      { id: 'enter-north-gatehouse', label: 'Enter Route2 Viridian Forest North Entrance', description: 'Backtrack into the north gatehouse.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2_VIRIDIAN_FOREST_NORTH_ENTRANCE' } },
      { id: 'go-pewter', label: 'Go north to Pewter City', description: 'Continue to Pewter City.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } }
    ]
  }, actionSelection);
  if (route2NorthSegmentAction.id !== 'go-pewter') {
    throw new HarnessError('Route 2 north segment selector backtracked into the gatehouse.', { selected: route2NorthSegmentAction });
  }
  const pewterContext = { ...actionSelection, preBrockHealNeeded: false };
  const pewterCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing up at 20, 39.',
    debug: { mapId: 'MAP_PEWTER_CITY' },
    options: [
      { id: 'exit-route2', label: 'Exit south to Route2', description: 'Backtrack toward Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2' } },
      { id: 'enter-pewter-gym', label: 'Enter Pewter City Gym', description: 'Challenge Brock for the Boulder Badge.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY_GYM' } }
    ]
  }, pewterContext);
  if (pewterCityAction.id !== 'enter-pewter-gym') {
    throw new HarnessError('Pewter City selector exited south instead of entering Pewter Gym.', { selected: pewterCityAction });
  }
  const preBrockPewterCityAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing right at 15, 18.',
    debug: { mapId: 'MAP_PEWTER_CITY' },
    options: [
      { id: 'go-route3', label: 'Exit east to Route3', description: 'Leave for Route 3.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE3' } },
      { id: 'enter-center', label: 'Enter Pewter City Pokemon Center 1f', description: 'Heal before Brock.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY_POKEMON_CENTER_1F' } }
    ]
  }, { ...createActionSelectionContext(), preBrockHealNeeded: true });
  if (preBrockPewterCityAction.id !== 'enter-center') {
    throw new HarnessError('Pre-Brock Pewter selector attempted Route 3 before healing/challenging Brock.', { selected: preBrockPewterCityAction });
  }
  const pewterCenterDoorAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing up at 7, 8.',
    debug: { mapId: 'MAP_PEWTER_CITY_POKEMON_CENTER_1F' },
    options: [
      { id: 'interact', label: 'Interact with what is ahead', description: 'Interact with the tile ahead.', enabled: true, action: { type: 'interact' } },
      { id: 'v1:overworld:move:north', label: 'Move north', description: 'Move toward the nurse counter.', enabled: true, action: { type: 'move', target: 'north' } },
      { id: 'go-nurse', label: 'Go to LOCALID PEWTER NURSE', description: 'Approach the nurse.', enabled: true, action: { type: 'navigate', target: 'LOCALID_PEWTER_NURSE' } }
    ]
  }, { ...createActionSelectionContext(), preBrockHealNeeded: true });
  if (pewterCenterDoorAction.id !== 'go-nurse') {
    throw new HarnessError('Pewter Center selector interacted from the door instead of navigating to the nurse.', { selected: pewterCenterDoorAction });
  }
  const pewterCenterNurseAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing up at 7, 4.',
    debug: { mapId: 'MAP_PEWTER_CITY_POKEMON_CENTER_1F' },
    options: [
      { id: 'interact', label: 'Interact with what is ahead', description: 'Interact with the tile ahead.', enabled: true, action: { type: 'interact' } },
      { id: 'talk-nurse', label: 'Talk to LOCALID PEWTER NURSE', description: 'Talk to the nurse.', enabled: true, action: { type: 'talk-to', target: 'LOCALID_PEWTER_NURSE' } },
      { id: 'go-nurse', label: 'Go to LOCALID PEWTER NURSE', description: 'Approach the nurse.', enabled: true, action: { type: 'navigate', target: 'LOCALID_PEWTER_NURSE' } }
    ]
  }, { ...createActionSelectionContext(), preBrockHealNeeded: true });
  if (pewterCenterNurseAction.id !== 'talk-nurse') {
    throw new HarnessError('Pewter Center selector did not talk to the nurse once positioned at the counter.', { selected: pewterCenterNurseAction });
  }
  const pewterCenterPostHealAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing up at 7, 4.',
    debug: { mapId: 'MAP_PEWTER_CITY_POKEMON_CENTER_1F' },
    options: [
      { id: 'talk-nurse', label: 'Talk to LOCALID PEWTER NURSE', description: 'Talk to the nurse again.', enabled: true, action: { type: 'talk-to', target: 'LOCALID_PEWTER_NURSE' } },
      { id: 'exit-center', label: 'Exit to Pewter City', description: 'Leave the Pokémon Center.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } }
    ]
  }, { ...createActionSelectionContext(), preBrockHealNeeded: false });
  if (pewterCenterPostHealAction.id !== 'exit-center') {
    throw new HarnessError('Post-heal Pewter Center selector talked to the nurse again instead of leaving.', { selected: pewterCenterPostHealAction });
  }
  const pewterGymAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY GYM, facing up at 5, 10.',
    options: [
      { id: 'exit-gym', label: 'Exit to Pewter City', description: 'Leave the gym before earning the Boulder Badge.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } },
      { id: 'go-brock', label: 'Go to PewterCity Gym ObjectEvent Brock', description: 'Approach Gym Leader Brock.', enabled: true, action: { type: 'navigate', target: 'PewterCity_Gym_ObjectEvent_Brock' } }
    ]
  }, pewterContext);
  if (pewterGymAction.id !== 'go-brock') {
    throw new HarnessError('Pewter Gym selector avoided Brock before Boulder Badge.', { selected: pewterGymAction });
  }
  const ambiguousPewterGymAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing down at 14, 17.',
    options: [
      { id: 'exit-gym-ambiguous', label: 'Exit to Pewter City', description: 'Leave the gym before earning the Boulder Badge.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } },
      { id: 'go-brock-ambiguous', label: 'Go to PewterCity Gym ObjectEvent Brock', description: 'Approach Gym Leader Brock.', enabled: true, action: { type: 'navigate', target: 'PewterCity_Gym_ObjectEvent_Brock' } }
    ]
  }, pewterContext);
  if (ambiguousPewterGymAction.id !== 'go-brock-ambiguous') {
    throw new HarnessError('Ambiguous Pewter Gym selector exited before challenging Brock.', { selected: ambiguousPewterGymAction });
  }
  observeActionSelectionSnapshot(pewterContext, { ...snapshot, summary: 'system: PLAYER received the Boulder Badge.', debug: { progression: { flags: ['FLAG_BADGE01_GET'] } }, options: [] });
  pewterContext.boulderBadgeEarned = true;
  const postBrockAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'PEWTER CITY, facing right at 30, 17.',
    options: [
      { id: 'exit-route2', label: 'Exit south to Route2', description: 'Backtrack toward Viridian Forest.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE2' } },
      { id: 'go-route3', label: 'Exit east to Route3', description: 'Continue toward Mt. Moon.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE3' } }
    ]
  }, pewterContext);
  if (postBrockAction.id !== 'go-route3') {
    throw new HarnessError('Post-Boulder selector did not continue to Route 3.', { selected: postBrockAction });
  }
  const postBrockRoute3Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 3, facing right at 0, 11.',
    options: [
      { id: 'go-route4', label: 'Go north to Route4', description: 'Continue toward Mt. Moon.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4' } },
      { id: 'go-pewter', label: 'Go west to Pewter City', description: 'Backtrack toward Pewter City.', enabled: true, action: { type: 'navigate', target: 'MAP_PEWTER_CITY' } }
    ]
  }, pewterContext);
  if (postBrockRoute3Action.id !== 'go-route4') {
    throw new HarnessError('Post-Boulder Route 3 selector backtracked to Pewter City.', { selected: postBrockRoute3Action });
  }
  const postRoute3Route4Action = chooseFirstEnabledSemanticAction({
    ...snapshot,
    summary: 'ROUTE 4, facing up at 15, 19.',
    debug: { mapId: 'MAP_ROUTE4' },
    options: [
      { id: 'go-route3', label: 'Go south to Route3', description: 'Backtrack toward Pewter City.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE3' } },
      { id: 'enter-route4-center', label: 'Enter Route4 Pokemon Center 1f', description: 'Heal before Mt. Moon.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE4_POKEMON_CENTER_1F' } },
      { id: 'enter-mt-moon', label: 'Exit to Mt Moon 1f', description: 'Enter Mt. Moon.', enabled: true, action: { type: 'navigate', target: 'MAP_MT_MOON_1F' } }
    ]
  }, pewterContext);
  if (postRoute3Route4Action.id !== 'enter-mt-moon') {
    throw new HarnessError('Route 4 selector did not enter Mt. Moon.', { selected: postRoute3Route4Action });
  }
  const boulderMilestone = policy.milestones.find((milestone) => milestone.id === 'boulder-badge');
  if (!boulderMilestone || detectMilestone({ ...snapshot, summary: 'PEWTER CITY GYM, facing up at 5, 10.', debug: {}, options: [] }, boulderMilestone)) {
    throw new HarnessError('Boulder Badge detector matched location text before the badge flag/text proof.');
  }
  if (!detectMilestone({ ...snapshot, summary: 'system: PLAYER received the Boulder Badge.', debug: { progression: { flags: ['FLAG_BADGE01_GET'] } }, options: [] }, boulderMilestone)) {
    throw new HarnessError('Boulder Badge detector missed actual badge proof.');
  }
  const championMilestone = policy.milestones.find((milestone) => milestone.id === 'champion');
  if (!championMilestone || detectMilestone({ ...snapshot, summary: 'The rival wants to become Champion.', debug: {}, options: [] }, championMilestone)) {
    throw new HarnessError('Champion detector matched rival/champion text before the champion defeated flag.');
  }
  const hallOfFameMilestone = policy.milestones.find((milestone) => milestone.id === 'hall-of-fame');
  if (!hallOfFameMilestone || detectMilestone({ ...snapshot, summary: 'Hall of Fame record viewer stub.', debug: { progression: { flags: ['FLAG_SYS_GAME_CLEAR'], gameStats: { GAME_STAT_ENTERED_HOF: 0 } } }, options: [] }, hallOfFameMilestone)) {
    throw new HarnessError('Hall of Fame detector matched text/game-clear without HOF stat proof.');
  }
  if (!detectMilestone({ ...snapshot, summary: 'Hall of Fame registration complete.', debug: { progression: { flags: ['FLAG_SYS_GAME_CLEAR'], gameStats: { GAME_STAT_ENTERED_HOF: 1 } } }, options: [] }, hallOfFameMilestone)) {
    throw new HarnessError('Hall of Fame detector missed game-clear plus HOF stat proof.');
  }
  const battleAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: BULBASAUR faces WEEDLE.',
    options: [
      { id: 'review-bulbasaur', label: 'Review active BULBASAUR', description: 'Inspect the active battler.', enabled: true, action: { type: 'battle', target: 'BULBASAUR' } },
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } }
    ]
  }, actionSelection);
  if (battleAction.id !== 'fight') {
    throw new HarnessError('Battle selector reviewed the active Pokémon instead of fighting.', { selected: battleAction });
  }
  const cinnabarBattleAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces GROWLITHE.',
    debug: { ...snapshot.debug, location: { mapId: 'MAP_CINNABAR_ISLAND_GYM' } },
    options: [
      { id: 'review-charizard', label: 'Review active CHARIZARD', description: 'Inspect the active battler.', enabled: true, action: { type: 'battle', target: 'CHARIZARD' } },
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } }
    ]
  }, actionSelection);
  if (cinnabarBattleAction.id !== 'fight') {
    throw new HarnessError('Cinnabar Gym policy overrode battle fighting.', { selected: cinnabarBattleAction });
  }
  const blaineSwitchAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces GROWLITHE.',
    options: [
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'party', label: 'Open Pokémon party', description: 'Open Pokémon party.', enabled: true, action: { type: 'battle', target: 'pokemon' } }
    ]
  }, actionSelection);
  if (blaineSwitchAction.id !== 'party') {
    throw new HarnessError('Blaine battle selector did not open party for Lapras.', { selected: blaineSwitchAction });
  }
  const laprasSwitchAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces GROWLITHE.',
    options: [
      { id: 'switch-lapras', label: 'Switch to LAPRAS', description: 'Switch to LAPRAS.', enabled: true, action: { type: 'battle', target: 'party', value: 3 } },
      { id: 'switch-pidgey', label: 'Switch to PIDGEY', description: 'Switch to PIDGEY.', enabled: true, action: { type: 'battle', target: 'party', value: 1 } }
    ]
  }, actionSelection);
  if (laprasSwitchAction.id !== 'switch-lapras') {
    throw new HarnessError('Blaine battle selector did not choose Lapras.', { selected: laprasSwitchAction });
  }
  const surfAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces RAPIDASH.',
    options: [
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } },
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } }
    ]
  }, actionSelection);
  if (surfAction.id !== 'surf') {
    throw new HarnessError('Blaine battle selector did not prefer Surf.', { selected: surfAction });
  }
  const championRhydonPartyAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    debug: { ...snapshot.debug, party: [{ species: 'CHARIZARD', hp: 109 }, { species: 'LAPRAS', hp: 110 }] },
    options: [
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'party', label: 'Open Pokémon party', description: 'Open Pokémon party.', enabled: true, action: { type: 'battle', target: 'pokemon' } }
    ]
  }, createActionSelectionContext());
  if (championRhydonPartyAction.id !== 'party') {
    throw new HarnessError('Champion Rhydon policy did not open party for Lapras.', { selected: championRhydonPartyAction });
  }
  const championRhydonCharizardHealContext = createActionSelectionContext();
  const championRhydonCharizardHealOpenAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    debug: {
      ...snapshot.debug,
      inventory: [{ itemId: 'ITEM_FULL_RESTORE', quantity: 1 }, { itemId: 'ITEM_REVIVE', quantity: 1 }],
      party: [{ species: 'CHARIZARD', hp: 80, maxHp: 215 }, { species: 'LAPRAS', hp: 0, maxHp: 110 }]
    },
    options: [
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'bag', label: 'Open Bag', description: 'Choose battle-usable inventory from the Bag.', enabled: true, action: { type: 'battle', target: 'bag' } },
      { id: 'party', label: 'Open Pokémon party', description: 'Review the party and choose Pokémon.', enabled: false, disabledReason: 'No other able Pokémon can switch in.', action: { type: 'battle', target: 'pokemon' } }
    ]
  }, championRhydonCharizardHealContext);
  if (championRhydonCharizardHealOpenAction.id !== 'bag') {
    throw new HarnessError('Champion Rhydon policy did not open Bag to heal Charizard before Rhydon.', { selected: championRhydonCharizardHealOpenAction });
  }
  const championRhydonCharizardHealUseAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    options: [
      { id: 'full-restore', label: 'Use FULL RESTORE', description: 'Choose a Pokémon to heal.', enabled: true, action: { type: 'battleItem', target: 'ITEM_FULL_RESTORE' } },
      { id: 'revive', label: 'Use REVIVE', description: 'Choose a fainted Pokémon to revive.', enabled: true, action: { type: 'battleItem', target: 'ITEM_REVIVE' } }
    ]
  }, championRhydonCharizardHealContext);
  if (championRhydonCharizardHealUseAction.id !== 'full-restore') {
    throw new HarnessError('Champion Rhydon policy did not heal Charizard before spending a Revive.', { selected: championRhydonCharizardHealUseAction });
  }
  const championRhydonCharizardHealTargetAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    options: [
      { id: 'target-lapras', label: 'Use on LAPRAS', description: 'Use the selected item on LAPRAS.', enabled: true, category: 'battleItemTarget', action: { type: 'battleItemTarget', target: 'battleItemTarget', value: 3 } },
      { id: 'target-charizard', label: 'Use on CHARIZARD', description: 'Use the selected item on CHARIZARD.', enabled: true, category: 'battleItemTarget', action: { type: 'battleItemTarget', target: 'battleItemTarget', value: 0 } }
    ]
  }, championRhydonCharizardHealContext);
  if (championRhydonCharizardHealTargetAction.id !== 'target-charizard') {
    throw new HarnessError('Champion Rhydon policy did not target Charizard for pending HP medicine.', { selected: championRhydonCharizardHealTargetAction });
  }
  const lateChampionRhydonHealContext = {
    ...createActionSelectionContext(),
    championRhydonCharizardFullRestoresUsed: 1
  };
  const lateChampionRhydonFightAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    debug: {
      ...snapshot.debug,
      inventory: [{ itemId: 'ITEM_FULL_RESTORE', quantity: 11 }],
      party: [{ species: 'CHARIZARD', level: 100, hp: 80, maxHp: 277 }, { species: 'LAPRAS', hp: 0, maxHp: 110 }]
    },
    options: [
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'bag', label: 'Open Bag', description: 'Choose battle-usable inventory from the Bag.', enabled: true, action: { type: 'battle', target: 'bag' } },
      { id: 'party', label: 'Open Pokémon party', description: 'Review the party and choose Pokémon.', enabled: false, disabledReason: 'No other able Pokémon can switch in.', action: { type: 'battle', target: 'pokemon' } }
    ]
  }, lateChampionRhydonHealContext);
  if (lateChampionRhydonFightAction.id !== 'fight') {
    throw new HarnessError('Late-target Champion Rhydon policy repeated HP medicine instead of attacking.', { selected: lateChampionRhydonFightAction });
  }
  const lateChampionRhydonMoveAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    debug: {
      ...snapshot.debug,
      party: [{ species: 'CHARIZARD', level: 100, hp: 80, maxHp: 277 }]
    },
    options: [
      { id: 'dragon-rage', label: 'Use DRAGON RAGE', description: 'Attack with DRAGON RAGE.', enabled: true, action: { type: 'battle', target: 'dragon-rage' } },
      { id: 'slash', label: 'Use SLASH', description: 'Attack with SLASH.', enabled: true, action: { type: 'battle', target: 'slash' } },
      { id: 'flamethrower', label: 'Use FLAMETHROWER', description: 'Attack with FLAMETHROWER.', enabled: true, action: { type: 'battle', target: 'flamethrower' } }
    ]
  }, createActionSelectionContext());
  if (lateChampionRhydonMoveAction.id !== 'flamethrower') {
    throw new HarnessError('Late-target Champion Rhydon policy did not prefer Flamethrower over Dragon Rage.', { selected: lateChampionRhydonMoveAction });
  }
  const championRhydonReviveContext = createActionSelectionContext();
  const championRhydonReviveOpenAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    debug: { ...snapshot.debug, inventory: [{ itemId: 'ITEM_REVIVE', quantity: 1 }] },
    options: [
      { id: 'fight', label: 'Fight', description: 'Open the move list.', enabled: true, action: { type: 'battle', target: 'fight' } },
      { id: 'bag', label: 'Open Bag', description: 'Choose battle-usable inventory from the Bag.', enabled: true, action: { type: 'battle', target: 'bag' } },
      { id: 'party', label: 'Open Pokémon party', description: 'Review the party and choose Pokémon.', enabled: false, disabledReason: 'No other able Pokémon can switch in.', action: { type: 'battle', target: 'pokemon' } }
    ]
  }, championRhydonReviveContext);
  if (championRhydonReviveOpenAction.id !== 'bag') {
    throw new HarnessError('Champion Rhydon policy did not open Bag to revive Lapras.', { selected: championRhydonReviveOpenAction });
  }
  const championRhydonReviveUseAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    options: [
      { id: 'revive', label: 'Use REVIVE', description: 'Choose a fainted Pokémon to revive.', enabled: true, action: { type: 'battleItem', target: 'ITEM_REVIVE' } },
      { id: 'close', label: 'Close battle bag', description: 'Return to battle commands.', enabled: true, action: { type: 'battleItem', target: 'cancel' } }
    ]
  }, championRhydonReviveContext);
  if (championRhydonReviveUseAction.id !== 'revive') {
    throw new HarnessError('Champion Rhydon policy did not use Revive after opening Bag.', { selected: championRhydonReviveUseAction });
  }
  const championRhydonSwitchAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: CHARIZARD faces RHYDON.',
    debug: { ...snapshot.debug, party: [{ species: 'CHARIZARD', hp: 109 }, { species: 'LAPRAS', hp: 110 }] },
    options: [
      { id: 'switch-lapras', label: 'Switch to LAPRAS', description: 'Switch to LAPRAS.', enabled: true, action: { type: 'battle', target: 'party', value: 3 } },
      { id: 'switch-pidgey', label: 'Switch to PIDGEY', description: 'Switch to PIDGEY.', enabled: true, action: { type: 'battle', target: 'party', value: 1 } }
    ]
  }, createActionSelectionContext());
  if (championRhydonSwitchAction.id !== 'switch-lapras') {
    throw new HarnessError('Champion Rhydon policy did not choose Lapras.', { selected: championRhydonSwitchAction });
  }
  const championRhydonSurfAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'battle',
    summary: 'trainer battle: LAPRAS faces RHYDON.',
    options: [
      { id: 'body-slam', label: 'Use BODY SLAM', description: 'Attack with BODY SLAM.', enabled: true, action: { type: 'battle', target: 'body-slam' } },
      { id: 'surf', label: 'Use SURF', description: 'Attack with SURF.', enabled: true, action: { type: 'battle', target: 'surf' } }
    ]
  }, createActionSelectionContext());
  if (championRhydonSurfAction.id !== 'surf') {
    throw new HarnessError('Champion Rhydon policy did not prefer Surf.', { selected: championRhydonSurfAction });
  }
  const lateGameResupplyContext = {
    ...createActionSelectionContext(),
    earthBadgeEarned: true,
    victoryRoadEntered: true,
    lateGameGrinding: true,
    indigoPlateauHealed: true
  };
  const lateGameResupplyAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'INDIGO PLATEAU POKEMON CENTER 1F',
    debug: {
      ...snapshot.debug,
      mapId: 'MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F',
      inventory: [],
      bag: { pockets: { items: [] } },
      progression: { vars: { money: 47596 } }
    },
    options: [
      { id: 'buy', label: 'BUY items', description: 'Buy items from the Indigo Plateau clerk.', enabled: true, action: { type: 'shop', target: 'buy' } },
      { id: 'exterior', label: 'Exit to Indigo Plateau Exterior', description: 'Use the south exit to MAP_INDIGO_PLATEAU_EXTERIOR.', enabled: true, action: { type: 'navigate', target: 'MAP_INDIGO_PLATEAU_EXTERIOR' } },
      { id: 'league', label: 'Exit to Pokemon League Loreleis Room', description: 'Enter MAP_POKEMON_LEAGUE_LORELEIS_ROOM.', enabled: true, action: { type: 'navigate', target: 'MAP_POKEMON_LEAGUE_LORELEIS_ROOM' } }
    ]
  }, lateGameResupplyContext);
  if (lateGameResupplyAction.id !== 'buy') {
    throw new HarnessError('Late-game grinding selector left Indigo Plateau before legal resupply.', { selected: lateGameResupplyAction });
  }
  const lateGameExteriorResupplyAction = chooseFirstEnabledSemanticAction({
    ...snapshot,
    mode: 'overworld',
    summary: 'INDIGO PLATEAU, facing up at 12, 19.',
    debug: {
      ...snapshot.debug,
      mapId: 'MAP_INDIGO_PLATEAU_EXTERIOR',
      inventory: [],
      bag: { pockets: { items: [] } },
      progression: { vars: { money: 47596 } }
    },
    options: [
      { id: 'center', label: 'Exit to Indigo Plateau Pokemon Center 1F', description: 'Use the north door to MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F.', enabled: true, action: { type: 'navigate', target: 'MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F' } },
      { id: 'route23', label: 'Exit south to Route23', description: 'Use the south connection to MAP_ROUTE23.', enabled: true, action: { type: 'navigate', target: 'MAP_ROUTE23' } }
    ]
  }, lateGameResupplyContext);
  if (lateGameExteriorResupplyAction.id !== 'center') {
    throw new HarnessError('Late-game grinding selector left Indigo Plateau exterior before legal resupply.', { selected: lateGameExteriorResupplyAction });
  }

  const serverError = { status: 500, body: { error: 'synthetic server failure' } };
  try {
    assertNoServerError(serverError, 'GET /sessions/:id/state');
  } catch (error) {
    results.push({ detector: 'api-5xx', message: error.message, details: error.details });
  }

  if (results.length !== 4) throw new HarnessError('Synthetic stuck detection did not cover every expected detector.', { results });
  const evidence = [
    'API Elite Four stuck detection: PASS',
    `Policy: ${options.routePolicy}`,
    `Rollback checkpoint: ${tracker.latestCheckpoint.path}`,
    'Synthetic detector results:',
    ...results.map((result) => `- ${result.detector}: ${result.message}; checkpoint=${result.details?.rollbackCheckpoint ?? 'n/a'}`),
    'Save/load rollback policy: implemented via POST /sessions/:id/load using the latest checkpoint save blob; non-200 or 5xx load responses are classified as save/load failure.',
    ''
  ].join('\n');
  if (options.evidence) await writeTextFile(options.evidence, evidence);
  console.log(evidence.trim());
};

const runSmoke = async (options) => {
  const policy = await loadRoutePolicy(options.routePolicy);
  const client = new TextApiClient(options.baseUrl);
  const trace = new JsonlTrace(options.trace);
  const progress = new RouteProgressTracker(policy);
  const stuck = new StuckRecoveryTracker(options, policy);
  const actionSelection = createActionSelectionContext();
  const statuses = [];
  let sessionId = null;
  let latestSnapshot = null;
  let checkpointPath = null;
  let step = 0;
  const hallOfFameMilestone = policy.milestones.find((milestone) => milestone.id === 'hall-of-fame');
  if (!hallOfFameMilestone) throw new HarnessError('Route policy is missing Hall of Fame milestone.');
  const exportCheckpoint = async (step, label) => {
    const checkpoint = await client.exportSave(sessionId);
    statuses.push({ endpoint: 'GET /sessions/:id/save checkpoint', status: checkpoint.status, expected: 200 });
    assertNoServerError(checkpoint, 'GET /sessions/:id/save checkpoint');
    if (checkpoint.status !== 200) throw new HarnessError('Checkpoint export failed.', { status: checkpoint.status, body: checkpoint.body });
    checkpointPath = await writeCheckpoint(options.checkpointDir, sessionId, step, checkpoint.body, label);
    stuck.rememberCheckpoint({ path: checkpointPath, label, save: checkpoint.body, step });
    maybeUpdateLateGameGrindingFromSave(actionSelection, checkpoint.body);
    return checkpointPath;
  };

  try {
    const created = await client.createSession();
    statuses.push({ endpoint: 'POST /sessions', status: created.status, expected: 201 });
    assertNoServerError(created, 'POST /sessions');
    if (created.status !== 201) throw new HarnessError('Session creation failed.', { status: created.status, body: created.body });
    sessionId = created.body.sessionId;
    assertSnapshot(created.body.snapshot, 'POST /sessions');

    const automaticResume = options.untilCompletion && !options.resumeCheckpoint
      ? await findLatestLegalCheckpoint(options.checkpointDir)
      : null;
    const resumeCheckpointPath = options.resumeCheckpoint ?? automaticResume?.path ?? null;
    if (resumeCheckpointPath) {
      const checkpoint = automaticResume?.checkpoint ?? await readJsonFile(resumeCheckpointPath);
      const loadResponse = await client.importSave(sessionId, checkpoint.save);
      statuses.push({ endpoint: `POST /sessions/:id/load ${automaticResume ? 'auto-resume' : 'resume'}`, status: loadResponse.status, expected: 200 });
      assertNoServerError(loadResponse, 'POST /sessions/:id/load resume');
      if (loadResponse.status !== 200) {
        throw new HarnessError('Resume checkpoint load failed.', {
          status: loadResponse.status,
          body: loadResponse.body,
          checkpoint: resumeCheckpointPath
        });
      }
      assertSnapshot(loadResponse.body, 'POST /sessions/:id/load resume');
      step = checkpoint.step ?? 0;
      stuck.rememberCheckpoint({
        path: resumeCheckpointPath,
        label: checkpoint.label ?? 'resume-checkpoint',
        save: checkpoint.save,
        step
      });
      const checkpointParty = checkpoint.save?.data?.payload?.runtime?.party
        ?? checkpoint.save?.data?.payload?.party
        ?? [];
      if (valueContainsItem(checkpointParty, 'MOVE_SURF')
        || valueContainsItem(checkpointParty, 'SURF')) {
        actionSelection.surfTaughtForCinnabar = true;
      }
      if (valueContainsItem(checkpoint.save?.data?.payload?.runtime?.bag, 'ITEM_SS_TICKET')
        || (checkpoint.save?.data?.payload?.runtime?.flags ?? []).includes?.('FLAG_GOT_SS_TICKET')) {
        actionSelection.billPcNeeded = false;
        actionSelection.billPcDone = true;
      }
      if ((checkpoint.save?.data?.payload?.runtime?.flags ?? []).includes?.('FLAG_GOT_MASTER_BALL_FROM_SILPH')
        || (checkpoint.save?.data?.payload?.runtime?.flags ?? []).includes?.('FLAG_HIDE_SAFFRON_ROCKETS')) {
        actionSelection.silphCoCleared = true;
      }
      if ((checkpoint.save?.data?.payload?.runtime?.flags ?? []).includes?.('FLAG_HIDE_SAFARI_ZONE_WEST_GOLD_TEETH')
        || valueContainsItem(checkpoint.save?.data?.payload?.runtime?.bag, 'ITEM_GOLD_TEETH')) {
        actionSelection.goldTeethObtained = true;
      }
      if ((checkpoint.save?.data?.payload?.runtime?.flags ?? []).includes?.('FLAG_BADGE08_GET')) {
        actionSelection.earthBadgeEarned = true;
      }
      const checkpointMapId = checkpoint.save?.data?.payload?.mapId;
      const checkpointFlags = checkpoint.save?.data?.payload?.runtime?.flags ?? [];
      if (/^MAP_SILPH_CO_ELEVATOR$/iu.test(String(checkpointMapId ?? ''))
        && /^MAP_SILPH_CO_/iu.test(`${checkpoint.save?.data?.payload?.runtime?.dynamicWarp?.mapId ?? ''}`)) {
        actionSelection.silphElevatorFloorSelected = true;
      }
      for (const trainer of ['KAY', 'BRIDGET', 'TINA', 'TAMIA', 'LORI', 'LISA', 'MARY']) {
        if (checkpointFlags.some((flag) => new RegExp(`TRAINER_DEFEATED_TRAINER_[A-Z_]*${trainer}\\b`, 'u').test(flag))) {
          actionSelection.celadonGymDefeatedTrainers.add(trainer.toLowerCase());
        }
      }
      if (/^MAP_VICTORY_ROAD_(?:1F|2F|3F)$/iu.test(String(checkpointMapId ?? ''))
        || checkpointFlags.includes?.('FLAG_HIDE_VICTORY_ROAD_2F_BOULDER')
        || checkpointFlags.includes?.('FLAG_HIDE_VICTORY_ROAD_3F_BOULDER')) {
        actionSelection.victoryRoadEntered = true;
      }
      if (/^MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F$/iu.test(String(checkpointMapId ?? ''))
        && itemQuantityInValue(checkpoint.save?.data?.payload?.runtime?.bag, 'ITEM_FULL_RESTORE')
          + itemQuantityInValue(checkpoint.save?.data?.payload?.runtime?.bag, 'ITEM_MAX_POTION') >= INDIGO_PLATEAU_TARGET_HP_MEDICINE
        && itemQuantityInValue(checkpoint.save?.data?.payload?.runtime?.bag, 'ITEM_REVIVE') >= INDIGO_PLATEAU_TARGET_REVIVES) {
        actionSelection.indigoPlateauSuppliesBought = true;
      }
      const route23Scene = Number(checkpoint.save?.data?.payload?.runtime?.vars?.VAR_MAP_SCENE_ROUTE23);
      if (Number.isFinite(route23Scene) && route23Scene > 0) {
        actionSelection.route23Scene = route23Scene;
      }
      maybeUpdateLateGameGrindingFromSave(actionSelection, checkpoint.save);
    }

    const stateResponse = await client.readState(sessionId, options.debug);
    statuses.push({ endpoint: `GET /sessions/:id/state${options.debug ? '?debug=true' : ''}`, status: stateResponse.status, expected: 200 });
    assertNoServerError(stateResponse, 'GET /sessions/:id/state');
    if (stateResponse.status !== 200) throw new HarnessError('Initial state read failed.', { status: stateResponse.status, body: stateResponse.body });
    assertSnapshot(stateResponse.body, 'GET /sessions/:id/state');
    latestSnapshot = stateResponse.body;
    progress.observe(latestSnapshot);

    while (options.untilCompletion || step < options.maxSteps) {
      if (detectMilestone(latestSnapshot, hallOfFameMilestone)) break;
      step += 1;
      stuck.observeSnapshot(latestSnapshot, step, progress.actionsSinceMilestone);
      observeActionSelectionSnapshot(actionSelection, latestSnapshot);
      if (!actionSelection.surfTaughtForCinnabar && /"SURF"/u.test(JSON.stringify(stuck.latestCheckpoint?.save ?? {}))) {
        actionSelection.surfTaughtForCinnabar = true;
      }

      let action = chooseFirstEnabledSemanticAction(latestSnapshot, actionSelection);
      action = safariWaypointAction(latestSnapshot) ?? action;
      action = safariPostSurfAction(latestSnapshot) ?? action;
      action = fuchsiaGoldTeethAction(latestSnapshot, actionSelection) ?? action;
      if (snapshotHasBadge(latestSnapshot, 3) && /MAP_VERMILION_CITY_GYM\b/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const exitGym = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /exit to vermilion city|MAP_VERMILION_CITY\b/iu
        );
        if (exitGym) action = exitGym;
      }
      if (snapshotHasBadge(latestSnapshot, 3) && /^MAP_VERMILION_CITY$/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const useCut = latestSnapshot.options.find((option) => option.enabled && /use-cut|Use Cut/iu.test(semanticOptionText(option)));
        if (useCut) action = useCut;
        const leaveVermilion = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /route\s*6|route\s*5|cerulean|celadon|MAP_ROUTE6|MAP_ROUTE5|MAP_CERULEAN_CITY|MAP_CELADON_CITY/iu.test(text)
            && !/gym|MAP_VERMILION_CITY_GYM|no reachable|cannot/iu.test(text);
        });
        if (leaveVermilion) action = leaveVermilion;
        else if (/MAP_VERMILION_CITY_GYM|Enter Vermilion City Gym/iu.test(semanticOptionText(action))) {
          const fallbackLabel = parsed.x === 14 && parsed.y === 25
            ? 'Walk south'
            : parsed.x !== null && parsed.x < 19
              ? 'Walk east'
              : parsed.x !== null && parsed.x > 19
                ? 'Walk west'
                : parsed.y !== null && parsed.y > 24
                  ? 'Walk north'
                  : 'Walk south';
          const fallback = latestSnapshot.options.find((option) => option.enabled && option.label === fallbackLabel)
            ?? latestSnapshot.options.find((option) => option.enabled && option.label === 'Walk south');
          if (fallback) action = fallback;
        }
      }
      if (snapshotHasBadge(latestSnapshot, 3)
        && !snapshotHasBadge(latestSnapshot, 4)
        && /^MAP_CERULEAN_CITY$/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const route9 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /route\s*9|MAP_ROUTE9/iu.test(text)
            && !/route\s*4|MAP_ROUTE4|gym|bike|house|mart|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route9) action = route9;
      }
      if (snapshotHasBadge(latestSnapshot, 3)
        && !snapshotHasBadge(latestSnapshot, 4)
        && /^MAP_ROUTE9$/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const useCut = latestSnapshot.options.find((option) => option.enabled && /use-cut|Use Cut/iu.test(semanticOptionText(option)));
        const cutTree = latestSnapshot.options.find((option) => {
          const text = semanticOptionText(option);
          return /route9[-_\s]*cut[-_\s]*tree|LOCALID[_\s-]*ROUTE9[_\s-]*CUT[_\s-]*TREE|CUT_TREE/iu.test(text)
            && !/cerulean|MAP_CERULEAN_CITY|no reachable|cannot/iu.test(text);
        });
        const eastProgress = latestSnapshot.options.find((option) => {
          const text = semanticOptionText(option);
          return /route\s*10|rock tunnel|MAP_ROUTE10|MAP_ROCK_TUNNEL|walk east|move:east/iu.test(text)
            && !/cerulean|MAP_CERULEAN_CITY|no reachable|cannot/iu.test(text);
        });
        if (useCut) action = useCut;
        else if (cutTree) action = cutTree;
        else if (eastProgress) action = eastProgress;
      }
      if (!snapshotHasBadge(latestSnapshot, 4)
        && /^MAP_CELADON_CITY_GYM$/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const defeatedCeladonGymTrainer = (text) => {
          const match = /CeladonCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*(Kay|Bridget|Tina|Tamia|Lori|Lisa|Mary)/iu.exec(text);
          return match !== null && actionSelection.celadonGymDefeatedTrainers.has(match[1].toLowerCase());
        };
        const gymProgress = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /erika|CeladonCity[_\s-]*Gym[_\s-]*ObjectEvent[_\s-]*(?:Erika|Kay|Bridget|Tina|Tamia|9|10|11)/iu.test(text)
            && !defeatedCeladonGymTrainer(text)
            && !/exit to celadon city|MAP_CELADON_CITY\b|no reachable|cannot/iu.test(text);
        });
        if (gymProgress) action = gymProgress;
      }
      if (actionSelection.surfTaughtForCinnabar
        && /MAP_SILPH_CO_7F\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_SILPH_CO_11F|silph\s*co\.?\s*11f|11F/iu.test(semanticOptionText(action))) {
        const thirdFloorWarp = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SILPH_CO_3F|silph\s*co\.?\s*3f|3F/iu.test(text)
            && !/MAP_SILPH_CO_11F|11F|no reachable|cannot/iu.test(text);
        });
        if (thirdFloorWarp) action = thirdFloorWarp;
      }
      if (actionSelection.surfTaughtForCinnabar
        && /MAP_SILPH_CO_3F\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_SILPH_CO_7F|silph\s*co\.?\s*7f|7F/iu.test(semanticOptionText(action))) {
        const elevator = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu
        );
        if (elevator) action = elevator;
      }
      if (actionSelection.surfTaughtForCinnabar
        && /MAP_SILPH_CO_2F\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_SILPH_CO_3F|silph\s*co\.?\s*3f|3F/iu.test(semanticOptionText(action))) {
        const firstFloor = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_SILPH_CO_1F|silph\s*co\.?\s*1f|1F/iu.test(text)
            && !/MAP_SILPH_CO_3F|3F|no reachable|cannot/iu.test(text);
        });
        if (firstFloor) action = firstFloor;
      }
      if (/MAP_ROUTE12\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /connection:south:map-route13|Go south to Route13|MAP_ROUTE13/iu.test(semanticOptionText(action))) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        if (parsed.y !== null && parsed.y <= 22) {
          const northEntranceSouthSide = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
            const text = semanticOptionText(option);
            return /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance/iu.test(text)
              && /:14:21\b|:15:21\b|\b14,\s*21\b|\b15,\s*21\b/iu.test(text);
          });
          if (northEntranceSouthSide) action = northEntranceSouthSide;
        }
      }
      if (/MAP_ROUTE12\b/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        if (parsed.y !== null && parsed.y >= 21 && parsed.y < 119
          && /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance|connection:south:map-route13|Go south to Route13|MAP_ROUTE13/iu.test(semanticOptionText(action))) {
          const south = latestSnapshot.options.find((option) => option.enabled && option.label === 'Walk south');
          if (south) action = south;
        }
      }
      if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && !snapshotHasSecretKey(latestSnapshot)) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const route12 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /connection:north:map-route12|Go north to Route12|MAP_ROUTE12/iu.test(text)
            && !/route\s*14|MAP_ROUTE14|no reachable|cannot/iu.test(text);
        });
        const route13PathLabel = parsed.x !== null && parsed.y !== null && parsed.x < 7
          ? 'Walk east'
          : parsed.x === 7 && parsed.y > 9
          ? 'Walk north'
          : parsed.y === 9 && parsed.x < 12
          ? 'Walk east'
          : null;
        const route13Path = route13PathLabel
          ? latestSnapshot.options.find((option) => option.enabled && option.label === route13PathLabel)
          : null;
        if (route13Path) {
          action = route13Path;
        } else if (route12) {
          action = route12;
        }
      }
      if (snapshotNeedsSilphLapras(latestSnapshot)
        && /MAP_FUCHSIA_CITY\b|FUCHSIA CITY/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && /MAP_ROUTE19\b|route\s*19/iu.test(semanticOptionText(action))) {
        const route15 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15\b|route\s*15/iu.test(text)
            && !/route\s*19|MAP_ROUTE19|route\s*18|MAP_ROUTE18|gym|mart|house|safari|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route15) action = route15;
      }
      if (snapshotNeedsSilphLapras(latestSnapshot)
        && /MAP_SILPH_CO_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(semanticOptionText(action))
        && `${latestSnapshot.debug?.internal?.dynamicWarpMapId ?? ''}` !== desiredSilphElevatorDynamicWarpMapId(latestSnapshot, actionSelection)) {
        const floorSelect = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu
        );
        if (floorSelect) action = floorSelect;
      }
      if (/MAP_SILPH_CO_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && !debugProgressionFlags(latestSnapshot).has('FLAG_HIDE_SAFFRON_ROCKETS')
        && !snapshotHasInventoryItem(latestSnapshot, 'ITEM_MASTER_BALL')
        && /^MAP_SILPH_CO_7F$/iu.test(`${latestSnapshot.debug?.internal?.dynamicWarpMapId ?? ''}`)
        && desiredSilphElevatorDynamicWarpMapId(latestSnapshot, actionSelection) === 'MAP_SILPH_CO_7F'
        && !/navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(semanticOptionText(action))) {
        const elevatorExit = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu
        );
        if (elevatorExit) action = elevatorExit;
      }
      if (isStaleSilphElevatorDynamicExit(latestSnapshot, action)) {
        const elevatorControl = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu
        );
        if (elevatorControl) action = elevatorControl;
      }
      if (actionSelection.silphElevatorFloorSelected
        && /MAP_SILPH_CO_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && `${latestSnapshot.debug?.internal?.dynamicWarpMapId ?? ''}` === desiredSilphElevatorDynamicWarpMapId(latestSnapshot, actionSelection)
        && /FloorSelect|floor select|Which floor/iu.test(semanticOptionText(action))) {
        const elevatorExit = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu
        );
        if (elevatorExit) action = elevatorExit;
      }
      if (!snapshotHasSurfHm(latestSnapshot)
        && /MAP_FUCHSIA_CITY_SAFARI_ZONE_ENTRANCE\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_FUCHSIA_CITY\b|Exit to Fuchsia City/iu.test(semanticOptionText(action))) {
        const safariCenter = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /MAP_SAFARI_ZONE_CENTER|safari zone center/iu
        );
        if (safariCenter) action = safariCenter;
      }
      {
        const flags = debugProgressionFlags(latestSnapshot);
        const vars = latestSnapshot.debug?.progression?.vars ?? latestSnapshot.debug?.vars ?? {};
        const hasCardKeyForSilph = snapshotHasInventoryItem(latestSnapshot, 'ITEM_CARD_KEY')
          || flags.has('FLAG_HIDE_SILPH_CO_5F_CARD_KEY');
        if (/MAP_SILPH_CO_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))
          && /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(`${action.id}\n${action.label}\n${action.description}\n${action.action?.target ?? ''}`)) {
          const needsBossWarpRoute = hasCardKeyForSilph
            && !flags.has('FLAG_HIDE_SAFFRON_ROCKETS')
            && (vars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) === 0;
          const needsLaprasForSurf = snapshotNeedsSilphLapras(latestSnapshot);
          const laprasElevatorDestinationMapId = !hasCardKeyForSilph
            ? 'MAP_SILPH_CO_5F'
            : 'MAP_SILPH_CO_3F';
          const desiredDynamicWarpMapId = needsLaprasForSurf
            ? laprasElevatorDestinationMapId
            : !hasCardKeyForSilph
            ? 'MAP_SILPH_CO_5F'
            : needsBossWarpRoute
            ? 'MAP_SILPH_CO_3F'
            : flags.has('FLAG_HIDE_SAFFRON_ROCKETS')
              || (vars.VAR_MAP_SCENE_SILPH_CO_11F ?? 0) >= 1
              || actionSelection.silphCoCleared
              || snapshotHasInventoryItem(latestSnapshot, 'ITEM_MASTER_BALL')
            ? 'MAP_SILPH_CO_1F'
            : 'MAP_SILPH_CO_11F';
          if (`${latestSnapshot.debug?.internal?.dynamicWarpMapId ?? ''}` !== desiredDynamicWarpMapId
            && hasSilphElevatorFloorSelect(latestSnapshot.options ?? [])) {
            const elevatorControl = enabledOptionMatching(
              latestSnapshot.options.filter((option) => option.enabled),
              /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu
            );
            if (elevatorControl) action = elevatorControl;
          }
        }
        if (!hasCardKeyForSilph
          && /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(`${action.id}\n${action.label}\n${action.description}\n${action.action?.target ?? ''}`)
          && !/^MAP_SILPH_CO_5F$/iu.test(`${latestSnapshot.debug?.internal?.dynamicWarpMapId ?? ''}`)
          && hasSilphElevatorFloorSelect(latestSnapshot.options ?? [])) {
          const elevatorControl = enabledOptionMatching(
            latestSnapshot.options.filter((option) => option.enabled),
            /SilphCo[_\s-]*Elevator[_\s-]*EventScript[_\s-]*FloorSelect|silphco-elevator-eventscript-floorselect|FloorSelect|floor\s*select/iu
          );
          if (elevatorControl) action = elevatorControl;
        }
        if (!hasCardKeyForSilph
          && (flags.has('TRAINER_DEFEATED_TRAINER_TEAM_ROCKET_GRUNT_40') || actionSelection.silph11fGrunt1Defeated)
          && /localid-silph-co-11f-grunt1|LOCALID[_\s-]*SILPH[_\s-]*CO[_\s-]*11F[_\s-]*GRUNT1/iu.test(`${action.id}\n${action.label}\n${action.action?.target ?? ''}`)) {
          const elevator = enabledOptionMatching(
            latestSnapshot.options.filter((option) => option.enabled),
            /MAP_SILPH_CO_ELEVATOR|silph co elevator|elevator/iu
          );
          if (elevator) action = elevator;
        }
      }
      if (/MAP_ROUTE19\b|ROUTE\s*19/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && !snapshotHasSecretKey(latestSnapshot)) {
        const route19North = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_FUCHSIA_CITY\b|fuchsia|north/iu.test(text)
            && !/route\s*20|MAP_ROUTE20|no reachable|cannot/iu.test(text);
        }) ?? latestSnapshot.options.find((option) => option.enabled && option.label === 'Walk north');
        if (route19North) action = route19North;
      }
      if (/MAP_DIGLETTS_CAVE_SOUTH_ENTRANCE\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_ROUTE11\b|Exit to Route11|route\s*11/iu.test(semanticOptionText(action))) {
        const cave = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_DIGLETTS_CAVE_B1F\b|Digletts Cave B1f/iu.test(text)
            && !/MAP_ROUTE11\b|route\s*11|no reachable|cannot/iu.test(text);
        });
        if (cave) action = cave;
      }
      if ((snapshotHasBadge(latestSnapshot, 6) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE06_GET'))
        && !snapshotHasBadge(latestSnapshot, 7)
        && (/MAP_VERMILION_CITY\b|VERMILION CITY/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`))
        && /MAP_ROUTE6\b|route\s*6|north/iu.test(semanticOptionText(action))) {
        const route11 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE11\b|route\s*11|east/iu.test(text)
            && !/route\s*6|MAP_ROUTE6|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route11) action = route11;
      }
      if ((snapshotHasBadge(latestSnapshot, 6) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE06_GET'))
        && !snapshotHasBadge(latestSnapshot, 7)
        && /^MAP_VIRIDIAN_CITY$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /mart|gym|house|pokemon center|MAP_VIRIDIAN_CITY_(?:MART|GYM|POKEMON_CENTER|SCHOOL)|ViridianCity[_\s-]*ObjectEvent/iu.test(semanticOptionText(action))) {
        const route1 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE1\b|route\s*1|south/iu.test(text)
            && !/route\s*2|MAP_ROUTE2|gym|mart|house|pokemon center|no reachable|cannot/iu.test(text);
        }) ?? movementOptionByLabel(latestSnapshot.options.filter((option) => option.enabled), 'Walk south');
        if (route1) action = route1;
      }
      if ((snapshotHasBadge(latestSnapshot, 6) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE06_GET'))
        && !snapshotHasBadge(latestSnapshot, 7)
        && /^MAP_VIRIDIAN_CITY_MART$/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const exitMart = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /exit to viridian city|MAP_VIRIDIAN_CITY\b|viridian city/iu.test(text)
            && !/clerk|buy|sell|no reachable|cannot/iu.test(text);
        });
        if (exitMart) action = exitMart;
      }
      if ((snapshotHasBadge(latestSnapshot, 6) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE06_GET'))
        && !snapshotHasBadge(latestSnapshot, 7)
        && /^MAP_ROUTE1$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_VIRIDIAN_CITY\b|viridian|north/iu.test(semanticOptionText(action))) {
        const pallet = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_PALLET_TOWN\b|pallet|south/iu.test(text)
            && !/MAP_VIRIDIAN_CITY\b|viridian|no reachable|cannot/iu.test(text);
        }) ?? movementOptionByLabel(latestSnapshot.options.filter((option) => option.enabled), 'Walk south');
        if (pallet) action = pallet;
      }
      if ((snapshotHasBadge(latestSnapshot, 6) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE06_GET'))
        && !snapshotHasBadge(latestSnapshot, 7)
        && /^MAP_PALLET_TOWN$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_ROUTE1\b|route\s*1|north|house|lab|sign|LOCALID[_\s-]*PALLET|trainer\s*tips/iu.test(semanticOptionText(action))) {
        const enabledLatest = latestSnapshot.options.filter((option) => option.enabled);
        const surf = enabledOptionMatching(enabledLatest, /use surf|surf/iu);
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const palletProgress = surf
          ?? (parsed.y !== null && parsed.y < 16 ? movementOptionByLabel(enabledLatest, 'Walk south') : null)
          ?? (parsed.y !== null && parsed.y >= 16 && parsed.x !== null && parsed.x > 10 ? movementOptionByLabel(enabledLatest, 'Walk west') : null)
          ?? (parsed.y !== null && parsed.y >= 16 && parsed.x !== null && parsed.x < 7 ? movementOptionByLabel(enabledLatest, 'Walk east') : null)
          ?? movementOptionByLabel(enabledLatest, 'Walk south')
          ?? movementOptionByLabel(enabledLatest, 'Walk west')
          ?? movementOptionByLabel(enabledLatest, 'Walk east');
        if (palletProgress) action = palletProgress;
      }
      if ((snapshotHasBadge(latestSnapshot, 7) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE07_GET'))
        && !snapshotHasBadge(latestSnapshot, 8)
        && /^MAP_ROUTE21_(?:NORTH|SOUTH)$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_CINNABAR_ISLAND\b|cinnabar|south/iu.test(semanticOptionText(action))) {
        const enabledLatest = latestSnapshot.options.filter((option) => option.enabled);
        const surf = enabledOptionMatching(enabledLatest, /use surf|surf/iu);
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const westAtNorthBend = /^MAP_ROUTE21_NORTH$/iu.test(mapIdFromSnapshot(latestSnapshot))
          && parsed.y !== null
          && parsed.y <= 1
          && parsed.x !== null
          && parsed.x > 10
          ? movementOptionByLabel(enabledLatest, 'Walk west')
          : null;
        const pallet = enabledLatest.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_PALLET_TOWN\b|pallet|north/iu.test(text)
            && !/cinnabar|MAP_CINNABAR_ISLAND|no reachable|cannot/iu.test(text);
        });
        const route21North = surf
          ?? westAtNorthBend
          ?? pallet
          ?? movementOptionByLabel(enabledLatest, 'Walk north');
        if (route21North) action = route21North;
      }
      if ((snapshotHasBadge(latestSnapshot, 7) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE07_GET'))
        && !snapshotHasBadge(latestSnapshot, 8)
        && /^MAP_PALLET_TOWN$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_ROUTE21|route\s*21|south|house|lab|sign|LOCALID[_\s-]*PALLET|trainer\s*tips/iu.test(semanticOptionText(action))) {
        const enabledLatest = latestSnapshot.options.filter((option) => option.enabled);
        const route1 = enabledLatest.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE1\b|route\s*1|north/iu.test(text)
            && !/route\s*21|MAP_ROUTE21|lab|house|no reachable|cannot/iu.test(text);
        }) ?? movementOptionByLabel(enabledLatest, 'Walk north');
        if (route1) action = route1;
      }
      if ((snapshotHasBadge(latestSnapshot, 7) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE07_GET'))
        && !snapshotHasBadge(latestSnapshot, 8)
        && /^MAP_ROUTE1$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_PALLET_TOWN\b|pallet|south|npc|sign/iu.test(semanticOptionText(action))) {
        const enabledLatest = latestSnapshot.options.filter((option) => option.enabled);
        const viridian = enabledLatest.find((option) => {
          const text = semanticOptionText(option);
          return /MAP_VIRIDIAN_CITY\b|viridian|north/iu.test(text)
            && !/pallet|MAP_PALLET_TOWN|no reachable|cannot/iu.test(text);
        }) ?? movementOptionByLabel(enabledLatest, 'Walk north');
        if (viridian) action = viridian;
      }
      if ((snapshotHasBadge(latestSnapshot, 7) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE07_GET'))
        && !snapshotHasBadge(latestSnapshot, 8)
        && /^MAP_VIRIDIAN_CITY$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /MAP_ROUTE1\b|route\s*1|south|mart|house|school|pokemon center|npc|sign/iu.test(semanticOptionText(action))) {
        const gym = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_VIRIDIAN_CITY_GYM\b|viridian city gym|viridian gym|map-viridian-city-gym:36:10/iu.test(text)
            && !/pokemon center|mart|house|school|route|MAP_ROUTE|no reachable|cannot/iu.test(text);
        });
        if (gym) action = gym;
      }
      if ((snapshotHasBadge(latestSnapshot, 8) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE08_GET'))
        && /^MAP_CINNABAR_ISLAND_POKEMON_CENTER_1F$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /Cooltrainer|LOCALID|ObjectEvent|npc|talk|sign|nurse|heal/iu.test(semanticOptionText(action))) {
        const exitCenter = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_CINNABAR_ISLAND\b|exit to cinnabar|cinnabar island/iu.test(text)
            && !/2F|nurse|Cooltrainer|LOCALID|no reachable|cannot/iu.test(text);
        });
        if (exitCenter) action = exitCenter;
      }
      if ((snapshotHasBadge(latestSnapshot, 8) || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE08_GET'))
        && /^MAP_ROUTE23$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /Walk (?:east|west|south)|move:(?:east|west|south)/iu.test(semanticOptionText(action))) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const badgeGuard = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /badge[_\s-]*guard|LOCALID[_\s-]*(?:BOULDER|CASCADE|THUNDER|RAINBOW|SOUL|MARSH|VOLCANO|EARTH)[_\s-]*BADGE[_\s-]*GUARD|Route23[_\s-]*EventScript[_\s-]*(?:Boulder|Cascade|Thunder|Rainbow|Soul|Marsh|Volcano|Earth)BadgeGuard/iu.test(text)
            && !/no reachable|cannot/iu.test(text);
        });
        if (badgeGuard && parsed.y !== null && parsed.y > 28) action = badgeGuard;
      }
      if (/MAP_CERULEAN_CITY\b|CERULEAN CITY/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && /CeruleanCity|LOCALID[_\s-]*CERULEAN|MAP_CERULEAN_CITY|Bicycle|TrainerTips|sign|house|mart|gym/iu.test(semanticOptionText(action))) {
        action = choosePostEarthCeruleanAction(latestSnapshot, actionSelection) ?? action;
      }
      if (/^MAP_CERULEAN_CITY$/iu.test(mapIdFromSnapshot(latestSnapshot))
        && (actionSelection.earthBadgeEarned || debugProgressionFlags(latestSnapshot).has('FLAG_BADGE08_GET'))) {
        const route4 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE4\b|route\s*4/iu.test(text)
            && !/route\s*24|MAP_ROUTE24|route\s*9|MAP_ROUTE9|gym|bike shop|house|pokemon center|no reachable|cannot/iu.test(text);
        });
        if (route4) action = route4;
      }
      action = choosePostEarthCeruleanAction(latestSnapshot, actionSelection) ?? action;
      action = choosePostEarthRoute4Action(latestSnapshot, actionSelection) ?? action;
      action = choosePostEarthViridianAction(latestSnapshot, actionSelection) ?? action;
      action = choosePostEarthRoute22Action(latestSnapshot, actionSelection) ?? action;
      action = choosePostEarthRoute22NorthEntranceAction(latestSnapshot, actionSelection) ?? action;
      action = choosePostEarthRoute23Action(latestSnapshot, actionSelection) ?? action;
      if (!snapshotHasSurfHm(latestSnapshot)
        && /MAP_SAFARI_ZONE_SECRET_HOUSE\b/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const attendant = latestSnapshot.options.find((option) => option.enabled
          && /safarizone[-_\s]*secrethouse[-_\s]*objectevent[-_\s]*attendant|attendant/iu.test(semanticOptionText(option))
          && !/MAP_SAFARI_ZONE_WEST|Exit to Safari Zone West|no reachable|cannot/iu.test(semanticOptionText(option)));
        if (attendant) action = attendant;
      }
      if (snapshotHasInventoryItem(latestSnapshot, 'ITEM_POKE_FLUTE')
        && /MAP_ROUTE12\b|ROUTE\s*12/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const inRoute12NorthEntrance = latestSnapshot.options.some((option) => /MAP_ROUTE12_NORTH_ENTRANCE_1F/iu.test(`${option.action?.value?.mapId ?? ''}`));
        if (inRoute12NorthEntrance) {
          if (!snapshotHasSecretKey(latestSnapshot)) {
            const northExit = latestSnapshot.options.find((option) => {
              const text = semanticOptionText(option);
              return /MAP_ROUTE12\b|Exit to Route12/iu.test(text)
                && /:5:1\b|"x":5,"y":1/iu.test(text)
                && !/MAP_ROUTE12_NORTH_ENTRANCE_2F|2f|guard|no reachable|cannot/iu.test(text);
            });
            if (northExit) action = northExit;
          } else {
          const southExit = latestSnapshot.options.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_ROUTE12\b|Exit to Route12/iu.test(text)
              && /:5:11\b|:6:11\b|"x":5,"y":11|"x":6,"y":11/iu.test(text)
              && !/MAP_ROUTE12_NORTH_ENTRANCE_2F|2f|guard|no reachable|cannot/iu.test(text);
          });
          if (southExit) action = southExit;
          }
        } else
        if (parsed.y !== null && parsed.y < 119) {
          if (!snapshotHasSecretKey(latestSnapshot)) {
            const lavender = parsed.y !== null && parsed.y <= 15
              ? latestSnapshot.options.find((option) => {
                const text = semanticOptionText(option);
                return /connection:north:map-lavender-town|Go north to Lavender Town|MAP_LAVENDER_TOWN\b|lavender/iu.test(text)
                  && !/no reachable|cannot/iu.test(text);
              })
              : null;
            if (lavender) action = lavender;
            const northEntrance = latestSnapshot.options.find((option) => {
              const text = semanticOptionText(option);
              return /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance/iu.test(text)
                && !/no reachable|cannot/iu.test(text);
            });
            if (!lavender && northEntrance) action = northEntrance;
            const route12NorthboundLabel = parsed.x !== null && parsed.x < 13
              ? 'Walk east'
              : parsed.x !== null && parsed.x > 14
                ? 'Walk west'
                : 'Walk north';
            const route12NorthboundPath = latestSnapshot.options.find((option) => option.enabled && option.label === route12NorthboundLabel);
            if (!lavender && !northEntrance && route12NorthboundPath) action = route12NorthboundPath;
          } else {
          const northGate = latestSnapshot.options.find((option) => {
            const text = semanticOptionText(option);
            return /MAP_ROUTE12_NORTH_ENTRANCE_1F|route12 north entrance/iu.test(text)
              && !/no reachable|cannot/iu.test(text);
          });
          if (northGate && parsed.y >= 13 && parsed.y <= 15) {
            action = northGate;
          } else {
          const route12PathLabel = parsed.x !== null && parsed.x < 13
            ? 'Walk east'
            : parsed.x !== null && parsed.x > 14
              ? 'Walk west'
              : 'Walk south';
          const route12Path = latestSnapshot.options.find((option) => option.enabled && option.label === route12PathLabel);
          if (route12Path) action = route12Path;
          }
          }
        }
      }
      if (snapshotHasInventoryItem(latestSnapshot, 'ITEM_POKE_FLUTE')
        && /MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        const route12North = latestSnapshot.options.find((option) => option.enabled && (() => {
          const text = semanticOptionText(option);
          return /connection:north:map-route12|Go north to Route12|MAP_ROUTE12\b|route\s*12/iu.test(text)
            && !/route\s*14|MAP_ROUTE14|west|no reachable|cannot/iu.test(text);
        })());
        const route13PathLabel = !snapshotHasSecretKey(latestSnapshot) && parsed.x !== null && parsed.x < 7
          ? 'Walk east'
          : parsed.x !== null && parsed.x >= 60 && parsed.y !== null && parsed.y < 11
          ? 'Walk south'
          : 'Walk west';
        const route13Path = latestSnapshot.options.find((option) => option.enabled && option.label === route13PathLabel);
        const route14 = latestSnapshot.options.find((option) => {
          const text = semanticOptionText(option);
          return /route\s*14|MAP_ROUTE14|fuchsia/iu.test(text)
            && !/route\s*12|MAP_ROUTE12|north|no reachable|cannot/iu.test(text);
        });
        action = (!snapshotHasSecretKey(latestSnapshot) ? route12North : null) ?? route13Path ?? route14 ?? action;
      }
      if (/MAP_ROUTE14\b|ROUTE\s*14/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && !snapshotHasSecretKey(latestSnapshot)) {
        const route13 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /connection:east:map-route13|Go east to Route13|MAP_ROUTE13\b|route\s*13/iu.test(text)
            && !/route\s*15|MAP_ROUTE15|west|no reachable|cannot/iu.test(text);
        });
        if (route13) action = route13;
        else {
          const parsed = parsedPositionFromSummary(latestSnapshot.summary);
          const label = parsed.x !== null && parsed.x < 23
            ? 'Walk east'
            : parsed.y !== null && parsed.y > 11
              ? 'Walk north'
              : null;
          const route14Path = latestSnapshot.options.find((option) => option.enabled && option.label === label);
          if (route14Path) action = route14Path;
        }
      }
      if (/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.options.map(semanticOptionText).join('\n')}`)
        && !snapshotHasSecretKey(latestSnapshot)) {
        const eastExit = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /MAP_ROUTE15\b|Exit to Route15|Enter Route15/iu.test(text)
            && /:11:6\b|:11:7\b|"x"\s*:\s*11\s*,\s*"y"\s*:\s*[67]/iu.test(text)
            && !/:1:6\b|:1:7\b|"x"\s*:\s*1\s*,|MAP_ROUTE15_WEST_ENTRANCE_2F|2f|guard|no reachable|cannot/iu.test(text);
        });
        if (eastExit) action = eastExit;
      }
      if (/MAP_ROUTE15\b|ROUTE\s*15/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && !/MAP_ROUTE15_WEST_ENTRANCE_1F\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && !snapshotHasSecretKey(latestSnapshot)) {
        const route14 = latestSnapshot.options.filter((option) => option.enabled).find((option) => {
          const text = semanticOptionText(option);
          return /connection:east:map-route14|Go east to Route14|MAP_ROUTE14\b|route\s*14/iu.test(text)
            && !/MAP_ROUTE15_WEST_ENTRANCE_1F|west entrance|no reachable|cannot/iu.test(text);
        });
        if (route14) action = route14;
        else {
          const east = latestSnapshot.options.find((option) => option.enabled && option.label === 'Walk east');
          if (east) action = east;
        }
      }
      if (/^MAP_(?!CINNABAR_ISLAND_MART$|INDIGO_PLATEAU_POKEMON_CENTER_1F$)[A-Z0-9_]+(?:_CITY|_TOWN)?_MART$/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        const enabledOptions = latestSnapshot.options.filter((option) => option.enabled);
        const leaveShop = enabledOptions.find((option) => /dialogue:shop:main:see-ya|SEE YA|see ya|Leave shop|Stop buying/iu.test(semanticOptionText(option)));
        const exitMart = enabledOptions.find((option) => {
          const text = semanticOptionText(option);
          return /navigate:warp:|Exit to |MAP_[A-Z0-9_]+(?:_CITY|_TOWN)\b|map-[a-z0-9-]+:/iu.test(text)
            && !/mart objectevent|clerk|woman|youngster|npc|talk-to|no reachable|cannot/iu.test(text);
        });
        action = leaveShop ?? exitMart ?? action;
      }
      if (actionSelection.silphElevatorFloorSelected
        && /MAP_SILPH_CO_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && `${latestSnapshot.debug?.internal?.dynamicWarpMapId ?? ''}` === desiredSilphElevatorDynamicWarpMapId(latestSnapshot, actionSelection)
        && /FloorSelect|floor select|Which floor/iu.test(semanticOptionText(action))) {
        const elevatorExit = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu
        );
        if (elevatorExit) action = elevatorExit;
      }
      if (/navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(semanticOptionText(action))
        && /MAP_SILPH_CO_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        actionSelection.silphElevatorFloorSelected = false;
      }
      if (/dialogue-choice:\d+:(?:1f|3f|5f|7f|11f)|Choose (?:1F|3F|5F|7F|11F)/iu.test(`${action.id}\n${action.label}`)) {
        actionSelection.silphElevatorFloorSelected = true;
      }
      if (actionSelection.rocketHideoutElevatorFloorSelected
        && /MAP_ROCKET_HIDEOUT_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /FloorSelect|floor select|Which floor/iu.test(semanticOptionText(action))) {
        const elevatorExit = enabledOptionMatching(
          latestSnapshot.options.filter((option) => option.enabled),
          /navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu
        );
        if (elevatorExit) action = elevatorExit;
      }
      if (/navigate:warp:map-dynamic|Exit to Dynamic|MAP_DYNAMIC/iu.test(semanticOptionText(action))
        && /MAP_ROCKET_HIDEOUT_ELEVATOR\b/iu.test(mapIdFromSnapshot(latestSnapshot))) {
        actionSelection.rocketHideoutElevatorFloorSelected = false;
      }
      if (/dialogue-choice:\d+:b[124]f|Choose B[124]F/iu.test(`${action.id}\n${action.label}`)) {
        actionSelection.rocketHideoutElevatorFloorSelected = true;
      }
      action = fuchsiaGoldTeethAction(latestSnapshot, actionSelection) ?? action;
      if (/MAP_ROUTE13\b|ROUTE\s*13/iu.test(`${mapIdFromSnapshot(latestSnapshot)}\n${latestSnapshot.summary}`)
        && /MAP_ROUTE12\b|route\s*12|connection:north:map-route12/iu.test(semanticOptionText(action))) {
        const parsed = parsedPositionFromSummary(latestSnapshot.summary);
        if (parsed.y === null || parsed.y > 1 || action.enabled === false || /no reachable|cannot/iu.test(semanticOptionText(action))) {
          const east = latestSnapshot.options.find((option) => option.enabled && option.label === 'Walk east');
          if (east) action = east;
        }
      }
      const traceDiagnostics = /^CERULEAN CITY/iu.test(latestSnapshot.summary)
        ? {
            mapId: mapIdFromSnapshot(latestSnapshot),
            earthBadgeContext: actionSelection.earthBadgeEarned,
            hasEarthBadgeFlag: debugProgressionFlags(latestSnapshot).has('FLAG_BADGE08_GET'),
            postEarthCeruleanActionId: choosePostEarthCeruleanAction(latestSnapshot, actionSelection)?.id ?? null
          }
        : /^ROUTE\s*23/iu.test(latestSnapshot.summary)
        ? {
            mapId: mapIdFromSnapshot(latestSnapshot),
            earthBadgeContext: actionSelection.earthBadgeEarned,
            route23SceneContext: actionSelection.route23Scene,
            route23SceneSnapshot: latestSnapshot.debug?.progression?.vars?.VAR_MAP_SCENE_ROUTE23 ?? latestSnapshot.debug?.vars?.VAR_MAP_SCENE_ROUTE23 ?? null,
            postEarthRoute23ActionId: choosePostEarthRoute23Action(latestSnapshot, actionSelection)?.id ?? null
          }
        : {};
      trace.record({
        step,
        version: latestSnapshot.version,
        actionId: action.id,
        label: action.label,
        summary: latestSnapshot.summary,
        ...traceDiagnostics
      });
      if (/teach:hm03:surf|Teach Surf/iu.test(`${action.id}\n${action.label}`)) {
        actionSelection.surfTaughtForCinnabar = true;
      }
      if (/SafariZone[_\s-]*West[_\s-]*ObjectEvent[_\s-]*ItemGoldTeeth|itemgoldteeth|GOLD\s+TEETH|ITEM_GOLD_TEETH/iu.test(semanticOptionText(action))) {
        actionSelection.goldTeethObtained = true;
      }
      if (/MAP_POKEMON_MANSION_1F\b/iu.test(mapIdFromSnapshot(latestSnapshot))
        && /PokemonMansion[_\s-]*1F[_\s-]*EventScript[_\s-]*Statue|mansion-1f-eventscript-statue|statue/iu.test(semanticOptionText(action))) {
        actionSelection.pokemonMansion1fSwitchPressed = true;
      }
      const actionResponse = await client.executeAction(sessionId, latestSnapshot.version, action.id);
      statuses.push({ endpoint: 'POST /sessions/:id/actions', status: actionResponse.status, expected: 200 });
      assertNoServerError(actionResponse, 'POST /sessions/:id/actions');
      if (actionResponse.status !== 200 || !actionResponse.body?.success) {
        const signature = movementSignatureFor(latestSnapshot);
        stuck.recordActionFailure(action.id, actionResponse.status, actionResponse.body, step, signature);
        throw new HarnessError('Classified blocker: semantic action failed.', {
          reason: 'semantic-action-failed-blocker',
          rollbackCheckpoint: stuck.latestCheckpoint?.path ?? null,
          checkpointLabel: stuck.latestCheckpoint?.label ?? null,
          status: actionResponse.status,
          body: actionResponse.body,
          actionId: action.id,
          step,
          signature
        });
      }
      assertSnapshot(actionResponse.body.snapshot, 'POST /sessions/:id/actions');
      if (actionResponse.body.snapshot.version !== actionResponse.body.newVersion) {
        throw new HarnessError('Action response returned mismatched snapshot/newVersion.', actionResponse.body);
      }
      latestSnapshot = actionResponse.body.snapshot;
      if (options.debug) {
        const debugStateResponse = await client.readState(sessionId, true);
        statuses.push({ endpoint: 'GET /sessions/:id/state?debug=true post-action', status: debugStateResponse.status, expected: 200 });
        assertNoServerError(debugStateResponse, 'GET /sessions/:id/state?debug=true post-action');
        if (debugStateResponse.status !== 200) throw new HarnessError('Post-action debug state read failed.', { status: debugStateResponse.status, body: debugStateResponse.body });
        assertSnapshot(debugStateResponse.body, 'GET /sessions/:id/state?debug=true post-action');
        latestSnapshot = debugStateResponse.body;
      }
      progress.recordAction();
      const milestones = progress.observe(latestSnapshot);
      for (const milestone of milestones) await exportCheckpoint(step, milestone.checkpointLabel);
      if (detectMilestone(latestSnapshot, hallOfFameMilestone)) break;

      if (step % options.checkpointInterval === 0) {
        await exportCheckpoint(step, `interval-${step}`);
      }
    }

    if (options.untilCompletion && !detectMilestone(latestSnapshot, hallOfFameMilestone)) {
      throw new HarnessError('Continuous completion stopped without Hall of Fame proof.', {
        step,
        mode: latestSnapshot.mode,
        version: latestSnapshot.version,
        summary: latestSnapshot.summary,
        signature: movementSignatureFor(latestSnapshot)
      });
    }

    const saveResponse = await client.exportSave(sessionId);
    statuses.push({ endpoint: 'GET /sessions/:id/save', status: saveResponse.status, expected: 200 });
    assertNoServerError(saveResponse, 'GET /sessions/:id/save');
    if (saveResponse.status !== 200) throw new HarnessError('Save export failed.', { status: saveResponse.status, body: saveResponse.body });
    checkpointPath = await writeCheckpoint(options.checkpointDir, sessionId, step, saveResponse.body, options.untilCompletion ? 'hall-of-fame' : 'final-smoke');
    stuck.rememberCheckpoint({ path: checkpointPath, label: options.untilCompletion ? 'hall-of-fame' : 'final-smoke', save: saveResponse.body, step });

    const deleteResponse = await client.deleteSession(sessionId);
    statuses.push({ endpoint: 'DELETE /sessions/:id', status: deleteResponse.status, expected: 204 });
    assertNoServerError(deleteResponse, 'DELETE /sessions/:id');
    if (deleteResponse.status !== 204) throw new HarnessError('Session cleanup failed.', { status: deleteResponse.status, body: deleteResponse.body });
    sessionId = null;

    await trace.flush();
    const evidence = [
      `API harness ${options.untilCompletion ? 'until-completion' : 'smoke'}: PASS`,
      `Base URL: ${options.baseUrl}`,
      `Actions executed: ${step}`,
      `Hall of Fame proof: ${detectMilestone(latestSnapshot, hallOfFameMilestone) ? 'yes' : 'not requested'}`,
      `Trace: ${options.trace}`,
      `Latest checkpoint: ${checkpointPath}`,
      `Final mode/version: ${latestSnapshot.mode}/${latestSnapshot.version}`,
      `Milestones observed: ${Array.from(progress.completedMilestoneIds).join(', ') || 'none'}`,
      'HTTP statuses:',
      ...statuses.map((entry) => `- ${entry.endpoint}: ${entry.status} (expected ${entry.expected})`),
      ''
    ].join('\n');
    if (options.evidence) await writeTextFile(options.evidence, evidence);
    console.log(evidence.trim());
  } catch (error) {
    if (sessionId && error instanceof HarnessError && error.details?.reason) {
      const rolledBackSnapshot = await rollbackToLastCheckpoint(client, sessionId, stuck, statuses);
      if (rolledBackSnapshot) {
        trace.record({
          event: 'rollback',
          reason: error.details.reason,
          checkpoint: stuck.latestCheckpoint.path,
          checkpointLabel: stuck.latestCheckpoint.label,
          mode: rolledBackSnapshot.mode,
          version: rolledBackSnapshot.version,
          summary: rolledBackSnapshot.summary
        });
        await trace.flush();
      }
    }
    throw error;
  } finally {
    if (sessionId) {
      await client.deleteSession(sessionId).catch(() => undefined);
    }
  }
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  if (options.validateRoute) await runRouteValidation(options);
  if (options.testStuckDetection) await runStuckDetectionTest(options);
  if (options.semanticGuard) await runSemanticGuard(options);
  if (options.smoke || options.untilCompletion) await runSmoke(options);
  if (!options.validateRoute && !options.testStuckDetection && !options.semanticGuard && !options.smoke && !options.untilCompletion) {
    await runSmoke({ ...options, maxSteps: Math.max(options.maxSteps, 1) });
  }
};

main().catch(async (error) => {
  const details = error instanceof HarnessError ? error.details : undefined;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`API harness failed: ${message}`);
  if (details && Object.keys(details).length > 0) console.error(JSON.stringify(details, null, 2));
  await delay(0);
  process.exit(1);
});
