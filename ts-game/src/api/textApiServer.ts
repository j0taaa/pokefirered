import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionManager, type Session } from './sessionManager';
import { StateObserver } from './stateObserver';
import { ActionExecutor } from './actionExecutor';
import {
  isTextApiCasinoRedeemPrizeRequest,
  isTextApiSlotPlayRequest,
  TextApiCasinoSessionManager
} from './casinoSessionManager';
import { TextApiTeachyTvManager } from './teachyTvManager';
import {
  TextApiMinigameSessionManager,
  isTextApiBerryCrushPlayRequest,
  isTextApiDodrioBerryPickingPlayRequest,
  isTextApiPokemonJumpPlayRequest
} from './minigameSessionManager';
import {
  isTextApiEReaderRequest,
  isTextApiLinkBattleResultRequest,
  isTextApiLinkOpenRequest,
  isTextApiLinkReadyRequest,
  isTextApiLinkTradeRequest,
  isTextApiMysteryGiftRequest,
  isTextApiUnionRoomInteractionRequest,
  TextApiLinkSessionManager
} from './linkSessionManager';
import type {
  TextApiActionRequest,
  TextApiActionResult,
  TextApiBerryCrushPlayResult,
  TextApiCasinoPrizeListResponse,
  TextApiCasinoRedeemPrizeResult,
  TextApiDodrioBerryPickingPlayResult,
  TextApiEReaderResult,
  TextApiCreateSessionResponse,
  TextApiError,
  TextApiHealthResponse,
  TextApiJsonValue,
  TextApiLinkBattleResult,
  TextApiLinkTradeResult,
  TextApiLinkView,
  TextApiListSessionsResponse,
  TextApiMysteryGiftResult,
  TextApiPokemonJumpPlayResult,
  TextApiSaveBlob,
  TextApiSession,
  TextApiSlotPlayResult,
  TextApiSnapshot,
  TextApiTeachyTvLessonListResponse,
  TextApiTeachyTvPlayback
} from './textApiTypes';

const MAX_JSON_BODY_BYTES = 1024 * 1024;
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '600'
} as const;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3000;
const DEFAULT_ROUTE_POLICY_PATH = '../.sisyphus/notepads/api-elite-four-playthrough/route-policy.json';
const REQUIRED_ROUTE_MILESTONE_IDS = [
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
] as const;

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
] as const;

type HttpMethod = 'GET' | 'POST' | 'DELETE' | 'OPTIONS';

interface RouteMatch {
  readonly sessionId: string;
  readonly resource: 'state' | 'actions' | 'save' | 'load' | 'link' | 'casino' | 'teachy-tv' | 'minigames' | null;
  readonly linkSessionId?: string;
  readonly linkAction?: 'ready' | 'cancel' | 'mystery-gift' | 'e-reader' | 'trade' | 'battle-result' | 'union-room';
  readonly casinoGame?: 'slots' | 'prizes';
  readonly casinoAction?: 'play' | 'redeem' | 'list';
  readonly teachyTvLessonId?: string;
  readonly minigameId?: 'pokemon-jump' | 'dodrio-berry-picking' | 'berry-crush';
  readonly minigameAction?: 'play';
}

interface ParsedRequestUrl {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
}

export interface TextApiServerOptions {
  readonly sessionManager?: SessionManager;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}

class CliValidationError extends Error {
  constructor(message: string, readonly details?: unknown) {
    super(message);
  }
}

const textApiError = (code: string, message: string, details?: TextApiJsonValue): { error: TextApiError } => ({
  error: details === undefined ? { code, message } : { code, message, details }
});

const writeJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  res.writeHead(status, { ...CORS_HEADERS, 'Content-Type': JSON_CONTENT_TYPE, ...headers });
  res.end(JSON.stringify(body));
};

const writeNoContent = (res: ServerResponse, headers: Record<string, string> = {}): void => {
  res.writeHead(204, { ...CORS_HEADERS, ...headers });
  res.end();
};

const writeError = (res: ServerResponse, status: number, code: string, message: string, headers: Record<string, string> = {}): void => {
  writeJson(res, status, textApiError(code, message), headers);
};

const parseUrl = (req: IncomingMessage): ParsedRequestUrl => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  return { pathname: url.pathname, searchParams: url.searchParams };
};

const parseSessionRoute = (pathname: string): RouteMatch | null => {
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== 'sessions') {
    return null;
  }
  if (parts.length === 2) {
    return { sessionId: parts[1], resource: null };
  }
  if (parts.length === 3 && (parts[2] === 'state' || parts[2] === 'actions' || parts[2] === 'save' || parts[2] === 'load')) {
    return { sessionId: parts[1], resource: parts[2] };
  }
  if (parts.length === 3 && parts[2] === 'link') {
    return { sessionId: parts[1], resource: 'link' };
  }
  if (parts.length === 4 && parts[2] === 'link') {
    return { sessionId: parts[1], resource: 'link', linkSessionId: parts[3] };
  }
  if (
    parts.length === 5
    && parts[2] === 'link'
    && (
      parts[4] === 'ready'
      || parts[4] === 'cancel'
      || parts[4] === 'mystery-gift'
      || parts[4] === 'e-reader'
      || parts[4] === 'trade'
      || parts[4] === 'battle-result'
      || parts[4] === 'union-room'
    )
  ) {
    return { sessionId: parts[1], resource: 'link', linkSessionId: parts[3], linkAction: parts[4] };
  }
  if (parts.length === 5 && parts[2] === 'casino' && parts[3] === 'slots' && parts[4] === 'play') {
    return { sessionId: parts[1], resource: 'casino', casinoGame: 'slots', casinoAction: 'play' };
  }
  if (parts.length === 4 && parts[2] === 'casino' && parts[3] === 'prizes') {
    return { sessionId: parts[1], resource: 'casino', casinoGame: 'prizes', casinoAction: 'list' };
  }
  if (parts.length === 5 && parts[2] === 'casino' && parts[3] === 'prizes' && parts[4] === 'redeem') {
    return { sessionId: parts[1], resource: 'casino', casinoGame: 'prizes', casinoAction: 'redeem' };
  }
  if (parts.length === 3 && parts[2] === 'teachy-tv') {
    return { sessionId: parts[1], resource: 'teachy-tv' };
  }
  if (parts.length === 4 && parts[2] === 'teachy-tv') {
    return { sessionId: parts[1], resource: 'teachy-tv', teachyTvLessonId: parts[3] };
  }
  if (
    parts.length === 5
    && parts[2] === 'minigames'
    && (parts[3] === 'pokemon-jump' || parts[3] === 'dodrio-berry-picking' || parts[3] === 'berry-crush')
    && parts[4] === 'play'
  ) {
    return { sessionId: parts[1], resource: 'minigames', minigameId: parts[3], minigameAction: 'play' };
  }
  return null;
};

const parseAllowedMethods = (allow: string): readonly HttpMethod[] =>
  allow.split(',').map((method) => method.trim() as HttpMethod);

const readJsonBody = async (req: IncomingMessage): Promise<unknown> => {
  let received = 0;
  const chunks: Buffer[] = [];

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += buffer.byteLength;
    if (received > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, 'Request body exceeds the 1MB limit.', 'payload_too_large');
    }
    chunks.push(buffer);
  }

  const rawBody = Buffer.concat(chunks).toString('utf8');
  if (rawBody.trim().length === 0) {
    throw new HttpError(400, 'Expected a JSON request body.', 'bad_json');
  }

  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.', 'bad_json');
  }
};

const isActionRequest = (value: unknown): value is TextApiActionRequest => {
  const body = value as Partial<TextApiActionRequest>;
  return !!body && typeof body === 'object' && typeof body.version === 'number' && typeof body.actionId === 'string';
};

const isSaveBlob = (value: unknown): value is TextApiSaveBlob => {
  const body = value as Partial<TextApiSaveBlob>;
  return !!body && typeof body === 'object' && typeof body.schemaVersion === 'number' && typeof body.exportedAt === 'string' && 'data' in body;
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';

const asRecord = (value: unknown, context: string): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new CliValidationError(`${context} must be a JSON object.`);
  }
  return value;
};

const stringValuesFrom = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringValuesFrom);
  if (isRecord(value)) return Object.values(value).flatMap(stringValuesFrom);
  return [];
};

const validateSemanticOptions = (options: unknown, source: string): void => {
  if (!Array.isArray(options)) {
    throw new CliValidationError(`Snapshot options from ${source} must be an array.`);
  }

  for (const optionValue of options) {
    const option = asRecord(optionValue, `Option from ${source}`);
    if (typeof option.id !== 'string' || option.id.length === 0) {
      throw new CliValidationError(`Option from ${source} is missing a semantic id.`);
    }
    if (typeof option.label !== 'string' || typeof option.description !== 'string') {
      throw new CliValidationError(`Option ${option.id} from ${source} is missing text fields.`);
    }
    if (typeof option.enabled !== 'boolean') {
      throw new CliValidationError(`Option ${option.id} from ${source} is missing enabled boolean.`);
    }
    const action = asRecord(option.action, `Option ${option.id} action from ${source}`);
    if (typeof action.type !== 'string') {
      throw new CliValidationError(`Option ${option.id} from ${source} is missing semantic action payload.`);
    }
    const raw = stringValuesFrom(option).find((text) => RAW_CONTROL_PATTERN.test(text));
    if (raw) {
      throw new CliValidationError(`Raw control leaked from ${source}: ${raw}`, { optionId: option.id, raw });
    }
  }
};

const validateRoutePolicy = (policyValue: unknown): Record<string, unknown> => {
  const policy = asRecord(policyValue, 'Route policy');
  const starterTeamPolicy = asRecord(policy.starterTeamPolicy, 'Route policy starterTeamPolicy');
  const checkpointPolicy = asRecord(policy.checkpointPolicy, 'Route policy checkpointPolicy');
  const checkpointLabels = asRecord(checkpointPolicy.labels, 'Route policy checkpoint labels');
  const stuckDetection = asRecord(policy.stuckDetection, 'Route policy stuckDetection');

  if (!Array.isArray(policy.milestones)) throw new CliValidationError('Route policy must include a milestones array.');
  if (typeof starterTeamPolicy.starterChoice !== 'string' || typeof starterTeamPolicy.selectionPolicy !== 'string') {
    throw new CliValidationError('Route policy must include starter/team policy.');
  }
  if (!Array.isArray(policy.allowedStrategies) || policy.allowedStrategies.length === 0) {
    throw new CliValidationError('Route policy must include allowed API strategies.');
  }
  if (typeof checkpointLabels.beforeEliteFour !== 'string' || typeof checkpointLabels.beforeChampion !== 'string' || typeof checkpointLabels.afterHallOfFame !== 'string') {
    throw new CliValidationError('Route policy checkpoint labels must cover before Elite Four, before Champion, and after Hall of Fame.');
  }

  for (const field of ['identicalSnapshotSummaryOptionsLimit', 'actionsWithoutMilestoneLimit', 'repeatedFailedActionsLimit']) {
    const value = stuckDetection[field];
    if (!Number.isInteger(value) || Number(value) < 1) {
      throw new CliValidationError(`Route policy stuckDetection.${field} must be a positive integer.`);
    }
  }

  const milestones = policy.milestones.map((milestone) => asRecord(milestone, 'Route milestone'));
  const milestonesById = new Map(milestones.map((milestone) => [milestone.id, milestone]));
  const missing = REQUIRED_ROUTE_MILESTONE_IDS.filter((id) => !milestonesById.has(id));
  if (missing.length > 0) throw new CliValidationError('Route policy is missing required milestones.', { missing });

  for (const id of REQUIRED_ROUTE_MILESTONE_IDS) {
    const milestone = milestonesById.get(id) as Record<string, unknown>;
    const detector = asRecord(milestone.detector, `Milestone ${id} detector`);
    if (typeof milestone.name !== 'string' || milestone.name.length === 0) throw new CliValidationError(`Milestone ${id} is missing name.`);
    if (typeof milestone.checkpointLabel !== 'string' || milestone.checkpointLabel.length === 0) throw new CliValidationError(`Milestone ${id} is missing checkpointLabel.`);
    if (typeof milestone.nextGoalPolicy !== 'string' || milestone.nextGoalPolicy.length === 0) throw new CliValidationError(`Milestone ${id} is missing nextGoalPolicy.`);
    if (detector.signature !== policy.detectorFunctionSignature) throw new CliValidationError(`Milestone ${id} detector signature does not match policy signature.`);
    if (!Array.isArray(detector.summaryAny) || detector.summaryAny.length === 0) throw new CliValidationError(`Milestone ${id} detector needs summaryAny markers.`);
  }

  return policy;
};

const loadRoutePolicy = async (filePath: string): Promise<Record<string, unknown>> => {
  const raw = await readFile(resolve(process.cwd(), filePath), 'utf8');
  return validateRoutePolicy(JSON.parse(raw));
};

const runRouteValidation = async (): Promise<void> => {
  const policyPath = parseCliOption('--route-policy') ?? DEFAULT_ROUTE_POLICY_PATH;
  const policy = await loadRoutePolicy(policyPath);
  const milestones = policy.milestones as unknown[];
  const stuckDetection = policy.stuckDetection as Record<string, unknown>;
  console.log([
    'API Elite Four route policy: PASS',
    `Policy: ${policyPath}`,
    `Milestones: ${milestones.length}`,
    `Detector signature: ${policy.detectorFunctionSignature}`,
    `Stuck thresholds: identical=${stuckDetection.identicalSnapshotSummaryOptionsLimit}, noMilestone=${stuckDetection.actionsWithoutMilestoneLimit}, failedActions=${stuckDetection.repeatedFailedActionsLimit}`
  ].join('\n'));
};

const runSemanticGuard = (): void => {
  validateSemanticOptions(TEXT_API_CONTRACT_OPTION_EXAMPLES, 'TEXT_API_CONTRACT_OPTION_EXAMPLES');
  console.log([
    'Semantic guard: PASS',
    `Corpus: TEXT_API_CONTRACT_OPTION_EXAMPLES (${TEXT_API_CONTRACT_OPTION_EXAMPLES.length} options)`,
    `Raw-control pattern: ${RAW_CONTROL_PATTERN}`
  ].join('\n'));
};

const snapshotObserver = new StateObserver();
const actionExecutor = new ActionExecutor();

const createSnapshot = (session: Session, debug: boolean): TextApiSnapshot => {
  (session.gameSession as typeof session.gameSession & { version: number }).version = session.version;
  return snapshotObserver.observe(session.gameSession, { debug });
};

const describeSession = (session: Session): TextApiSession => ({
  sessionId: session.id,
  createdAt: session.createdAt.toISOString(),
  lastActivityAt: session.lastActivityAt.toISOString()
});

const getRequiredSession = (manager: SessionManager, sessionId: string): Session | null => manager.getSession(sessionId);

const allowedMethodsFor = (pathname: string): string | null => {
  if (pathname === '/health') {
    return 'GET';
  }
  if (pathname === '/sessions') {
    return 'GET, POST';
  }
  const route = parseSessionRoute(pathname);
  if (!route) {
    return null;
  }
  if (route.resource === null) {
    return 'DELETE';
  }
  if (route.resource === 'state' || route.resource === 'save') {
    return 'GET';
  }
  if (route.resource === 'link') {
    return route.linkSessionId && !route.linkAction ? 'GET' : 'POST';
  }
  if (route.resource === 'casino') {
    return route.casinoAction === 'list' ? 'GET' : 'POST';
  }
  if (route.resource === 'teachy-tv') {
    return 'GET';
  }
  if (route.resource === 'minigames') {
    return 'POST';
  }
  return 'POST';
};

export const createTextApiServer = (options: TextApiServerOptions = {}): Server => {
  const sessionManager = options.sessionManager ?? new SessionManager();
  const linkSessionManager = new TextApiLinkSessionManager();
  const casinoSessionManager = new TextApiCasinoSessionManager();
  const teachyTvManager = new TextApiTeachyTvManager();
  const minigameSessionManager = new TextApiMinigameSessionManager();

  return createServer(async (req, res) => {
    try {
      const method = req.method as HttpMethod | undefined;
      const { pathname, searchParams } = parseUrl(req);
      const allow = allowedMethodsFor(pathname);

      if (!allow) {
        writeError(res, 404, 'not_found', 'Endpoint not found.');
        return;
      }

      if (method === 'OPTIONS') {
        writeNoContent(res, { Allow: allow, 'Access-Control-Allow-Methods': `${allow}, OPTIONS` });
        return;
      }

      if (!method || !parseAllowedMethods(allow).includes(method)) {
        writeError(res, 405, 'method_not_allowed', 'HTTP method is not allowed for this endpoint.', { Allow: allow, 'Access-Control-Allow-Methods': `${allow}, OPTIONS` });
        return;
      }

      if (pathname === '/health') {
        writeJson(res, 200, { status: 'ok' } satisfies TextApiHealthResponse);
        return;
      }

      if (pathname === '/sessions') {
        if (method === 'GET') {
          writeJson(res, 200, {
            sessions: sessionManager.getAllSessions().map(describeSession)
          } satisfies TextApiListSessionsResponse);
          return;
        }

        const session = sessionManager.createSession();
        const response: TextApiCreateSessionResponse = {
          sessionId: session.id,
          snapshot: createSnapshot(session, false)
        };
        writeJson(res, 201, response);
        return;
      }

      const route = parseSessionRoute(pathname);
      if (!route) {
        writeError(res, 404, 'not_found', 'Endpoint not found.');
        return;
      }

      if (route.resource === null) {
        if (!sessionManager.deleteSession(route.sessionId)) {
          writeError(res, 404, 'session_not_found', 'Session not found.');
          return;
        }
        linkSessionManager.forgetSession(route.sessionId);
        writeNoContent(res);
        return;
      }

      const session = getRequiredSession(sessionManager, route.sessionId);
      if (!session) {
        writeError(res, 404, 'session_not_found', 'Session not found.');
        return;
      }

      if (route.resource === 'state') {
        sessionManager.touch(session);
        writeJson(res, 200, createSnapshot(session, searchParams.get('debug') === 'true'));
        return;
      }

      if (route.resource === 'save') {
        try {
          writeJson(res, 200, sessionManager.exportSaveBlob(session.id) satisfies TextApiSaveBlob);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to export save blob.';
          writeError(res, 400, 'save_export_failed', message);
        }
        return;
      }

      if (route.resource === 'actions') {
        const body = await readJsonBody(req);
        if (!isActionRequest(body)) {
          writeError(res, 400, 'invalid_action_request', 'Action request must include numeric version and string actionId.');
          return;
        }
        (session.gameSession as typeof session.gameSession & { version: number }).version = session.version;
        const result = actionExecutor.execute(session.gameSession, body.actionId, body.version);
        session.version = result.body.newVersion;
        sessionManager.recordAction(session.id, body.version, body.actionId, result.body.newVersion);
        if (result.body.success) {
          sessionManager.touch(session);
        }
        writeJson(res, result.status, result.body satisfies TextApiActionResult);
        return;
      }

      if (route.resource === 'link') {
        try {
          if (!route.linkSessionId) {
            const body = await readJsonBody(req);
            if (!isTextApiLinkOpenRequest(body)) {
              writeError(res, 400, 'invalid_link_request', 'Link request must include roomId, activity, transport, and optional player counts.');
              return;
            }
            sessionManager.touch(session);
            writeJson(res, 200, linkSessionManager.open(session, body) satisfies TextApiLinkView);
            return;
          }

          if (!route.linkAction) {
            sessionManager.touch(session);
            writeJson(res, 200, linkSessionManager.tick(session, route.linkSessionId) satisfies TextApiLinkView);
            return;
          }

          if (route.linkAction === 'ready') {
            const body = await readJsonBody(req);
            if (!isTextApiLinkReadyRequest(body)) {
              writeError(res, 400, 'invalid_link_ready_request', 'Link ready request must include a boolean ready value.');
              return;
            }
            sessionManager.touch(session);
            writeJson(res, 200, linkSessionManager.ready(session, route.linkSessionId, body.ready) satisfies TextApiLinkView);
            return;
          }

          if (route.linkAction === 'mystery-gift') {
            const body = await readJsonBody(req);
            if (!isTextApiMysteryGiftRequest(body)) {
              writeError(res, 400, 'invalid_mystery_gift_request', 'Mystery Gift request must be an object with an optional wonderCard or wonderNews payload.');
              return;
            }
            sessionManager.touch(session);
            writeJson(res, 200, linkSessionManager.mysteryGift(session, route.linkSessionId, body.payload) satisfies TextApiMysteryGiftResult);
            return;
          }

          if (route.linkAction === 'e-reader') {
            const body = await readJsonBody(req);
            if (!isTextApiEReaderRequest(body)) {
              writeError(res, 400, 'invalid_e_reader_request', 'e-Reader request must include mode send, recv, or cancel and an optional card payload.');
              return;
            }
            sessionManager.touch(session);
            writeJson(res, 200, linkSessionManager.eReader(session, route.linkSessionId, body) satisfies TextApiEReaderResult);
            return;
          }

          if (route.linkAction === 'trade') {
            const body = await readJsonBody(req);
            if (!isTextApiLinkTradeRequest(body)) {
              writeError(res, 400, 'invalid_link_trade_request', 'Trade request must include remoteSessionId and local/remote party indexes.');
              return;
            }
            const remoteSession = sessionManager.getSession(body.remoteSessionId);
            if (!remoteSession) {
              writeError(res, 404, 'remote_session_not_found', 'Remote session not found.');
              return;
            }
            const result = linkSessionManager.trade(session, remoteSession, route.linkSessionId, body);
            session.version += 1;
            remoteSession.version += 1;
            sessionManager.touch(session);
            sessionManager.touch(remoteSession);
            writeJson(res, 200, result satisfies TextApiLinkTradeResult);
            return;
          }

          if (route.linkAction === 'battle-result') {
            const body = await readJsonBody(req);
            if (!isTextApiLinkBattleResultRequest(body)) {
              writeError(res, 400, 'invalid_link_battle_result_request', 'Battle result request must include outcome win, loss, or draw.');
              return;
            }
            const result = linkSessionManager.recordBattleResult(session, route.linkSessionId, body);
            session.version += 1;
            sessionManager.touch(session);
            if (body.remoteSessionId) {
              const remoteSession = sessionManager.getSession(body.remoteSessionId);
              if (!remoteSession) {
                writeError(res, 404, 'remote_session_not_found', 'Remote session not found.');
                return;
              }
              const remoteOutcome = body.outcome === 'win' ? 'loss' : body.outcome === 'loss' ? 'win' : 'draw';
              linkSessionManager.recordBattleResult(remoteSession, route.linkSessionId, { outcome: remoteOutcome });
              remoteSession.version += 1;
              sessionManager.touch(remoteSession);
            }
            writeJson(res, 200, result satisfies TextApiLinkBattleResult);
            return;
          }

          if (route.linkAction === 'union-room') {
            const body = await readJsonBody(req);
            if (!isTextApiUnionRoomInteractionRequest(body)) {
              writeError(res, 400, 'invalid_union_room_request', 'Union Room request must include an optional supported interaction.');
              return;
            }
            const result = linkSessionManager.recordUnionRoomInteraction(session, route.linkSessionId, body);
            session.version += 1;
            sessionManager.touch(session);
            writeJson(res, 200, result);
            return;
          }

          sessionManager.touch(session);
          writeJson(res, 200, linkSessionManager.cancel(session, route.linkSessionId) satisfies TextApiLinkView);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to process link session.';
          writeError(res, message.includes('not active') ? 404 : 400, 'link_session_error', message);
        }
        return;
      }

      if (route.resource === 'casino') {
        if (route.casinoGame === 'prizes' && route.casinoAction === 'list') {
          sessionManager.touch(session);
          writeJson(res, 200, casinoSessionManager.listPrizes() satisfies TextApiCasinoPrizeListResponse);
          return;
        }

        const body = await readJsonBody(req);
        try {
          sessionManager.touch(session);
          if (route.casinoGame === 'slots' && route.casinoAction === 'play') {
            if (!isTextApiSlotPlayRequest(body)) {
              writeError(res, 400, 'invalid_casino_request', 'Slot play request must include bet 1-3 and optional three reel positions.');
              return;
            }
            writeJson(res, 200, casinoSessionManager.playSlots(session, body) satisfies TextApiSlotPlayResult);
            return;
          }
          if (route.casinoGame === 'prizes' && route.casinoAction === 'redeem') {
            if (!isTextApiCasinoRedeemPrizeRequest(body)) {
              writeError(res, 400, 'invalid_casino_prize_request', 'Prize redemption request must include prizeId.');
              return;
            }
            writeJson(res, 200, casinoSessionManager.redeemPrize(session, body) satisfies TextApiCasinoRedeemPrizeResult);
            return;
          }
          writeError(res, 400, 'invalid_casino_request', 'Unsupported casino action.');
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to process casino action.';
          writeError(res, 400, 'casino_action_failed', message);
        }
        return;
      }

      if (route.resource === 'teachy-tv') {
        sessionManager.touch(session);
        const hasTmCase = session.gameSession.getRuntimeState().scriptRuntime.bag.pockets.keyItems
          .some((slot) => slot.itemId === 'ITEM_TM_CASE' && slot.quantity > 0);
        try {
          if (!route.teachyTvLessonId) {
            writeJson(res, 200, teachyTvManager.listLessons(hasTmCase) satisfies TextApiTeachyTvLessonListResponse);
            return;
          }
          writeJson(res, 200, teachyTvManager.playLesson(route.teachyTvLessonId, hasTmCase) satisfies TextApiTeachyTvPlayback);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to play Teachy TV lesson.';
          writeError(res, 404, 'teachy_tv_lesson_not_found', message);
        }
        return;
      }

      if (route.resource === 'minigames') {
        const body = await readJsonBody(req);
        try {
          sessionManager.touch(session);
          if (route.minigameId === 'pokemon-jump' && isTextApiPokemonJumpPlayRequest(body)) {
            writeJson(res, 200, minigameSessionManager.playPokemonJump(session, body) satisfies TextApiPokemonJumpPlayResult);
            return;
          }
          if (route.minigameId === 'dodrio-berry-picking' && isTextApiDodrioBerryPickingPlayRequest(body)) {
            writeJson(res, 200, minigameSessionManager.playDodrioBerryPicking(session, body) satisfies TextApiDodrioBerryPickingPlayResult);
            return;
          }
          if (route.minigameId === 'berry-crush' && isTextApiBerryCrushPlayRequest(body)) {
            writeJson(res, 200, minigameSessionManager.playBerryCrush(session, body) satisfies TextApiBerryCrushPlayResult);
            return;
          }
          writeError(res, 400, 'invalid_minigame_request', 'Minigame request is invalid for this endpoint.');
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to process minigame action.';
          writeError(res, 400, 'minigame_action_failed', message);
        }
        return;
      }

      const body = await readJsonBody(req);
      if (!isSaveBlob(body)) {
        writeError(res, 400, 'invalid_save_blob', 'Load request must contain a text API save blob.');
        return;
      }

      try {
        sessionManager.importSaveBlob(session.id, body);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Invalid save blob.';
        writeError(res, 400, 'invalid_save_blob', message);
        return;
      }
      writeJson(res, 200, createSnapshot(session, false));
    } catch (error) {
      if (error instanceof HttpError) {
        writeError(res, error.status, error.code, error.message);
        return;
      }
      writeError(res, 500, 'internal_error', 'Internal server error.');
    }
  });
};

export const startTextApiServer = (server: Server, host = DEFAULT_HOST, port = DEFAULT_PORT): Promise<void> => new Promise((resolve, reject) => {
  const onError = (error: Error): void => {
    server.off('listening', onListening);
    reject(error);
  };
  const onListening = (): void => {
    server.off('error', onError);
    resolve();
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, host);
});

const parseCliOption = (name: string): string | null => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? null : null;
};

const isDirectRun = (): boolean => process.argv[1] === fileURLToPath(import.meta.url);

if (isDirectRun()) {
  if (process.argv.includes('--validate-route')) {
    runRouteValidation().catch((error: unknown) => {
      console.error(`Route validation failed: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof CliValidationError && error.details) console.error(JSON.stringify(error.details, null, 2));
      process.exit(1);
    });
  } else if (process.argv.includes('--semantic-guard')) {
    try {
      runSemanticGuard();
    } catch (error) {
      console.error(`Semantic guard failed: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof CliValidationError && error.details) console.error(JSON.stringify(error.details, null, 2));
      process.exit(1);
    }
  } else {
  const host = parseCliOption('--host') ?? process.env.TEXT_API_HOST ?? DEFAULT_HOST;
  const port = Number.parseInt(parseCliOption('--port') ?? process.env.TEXT_API_PORT ?? `${DEFAULT_PORT}`, 10);
  const server = createTextApiServer();

  const shutdown = (): void => {
    server.close(() => process.exit(0));
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  startTextApiServer(server, host, Number.isFinite(port) ? port : DEFAULT_PORT)
    .then(() => {
      const address = server.address();
      const boundPort = typeof address === 'object' && address ? address.port : port;
      console.log(`Text API server listening on http://${host}:${boundPort}`);
    })
    .catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
  }
}
