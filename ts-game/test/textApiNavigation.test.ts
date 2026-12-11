import { describe, expect, it } from 'vitest';
import { ActionEnumerator } from '../src/api/actionEnumerator';
import { ActionExecutor } from '../src/api/actionExecutor';
import { SessionManager } from '../src/api/sessionManager';
import type { TextApiOption } from '../src/api/textApiTypes';
import type { GameRuntimeState, GameSession } from '../src/core/gameSession';
import { vec2 } from '../src/core/vec2';
import { createSaveSnapshot } from '../src/game/saveData';
import { createSaveEnvelope } from '../src/game/saveValidation';
import { createMapNpcs, type NpcState } from '../src/game/npc';
import type { InputSnapshot } from '../src/input/inputState';
import { loadMapById, loadRoute4Map } from '../src/world/mapSource';
import type { TileMap } from '../src/world/tileMap';
import type { TextApiJsonValue } from '../src/api/textApiTypes';

const createBaseState = (): GameRuntimeState => {
  const manager = new SessionManager({ createId: () => `navigation-api-${Math.random().toString(16).slice(2)}` });
  const session = manager.createSession();
  const state = session.gameSession.getRuntimeState();
  manager.deleteSession(session.id);
  return state;
};

const withState = (base: GameRuntimeState, override: Partial<GameRuntimeState>): GameRuntimeState => ({
  ...base,
  ...override
});

const makeMap = (base: TileMap, override: Partial<TileMap> = {}): TileMap => ({
  ...base,
  id: 'TEST_CITY',
  width: 6,
  height: 5,
  mapType: 'city',
  walkable: Array.from({ length: 30 }, () => true),
  collisionValues: Array.from({ length: 30 }, () => 0),
  elevations: Array.from({ length: 30 }, () => 0),
  terrainTypes: Array.from({ length: 30 }, () => 0),
  tileBehaviors: Array.from({ length: 30 }, () => 0),
  connections: [],
  triggers: [],
  hiddenItems: [],
  npcs: [],
  warps: [],
  ...override
});

const setBehavior = (map: TileMap, x: number, y: number, behavior: number): TileMap => {
  const tileBehaviors = [...(map.tileBehaviors ?? Array.from({ length: map.width * map.height }, () => 0))];
  tileBehaviors[y * map.width + x] = behavior;
  return { ...map, tileBehaviors };
};

const setElevation = (map: TileMap, x: number, y: number, elevation: number): TileMap => {
  const elevations = [...(map.elevations ?? Array.from({ length: map.width * map.height }, () => 0))];
  elevations[y * map.width + x] = elevation;
  return { ...map, elevations };
};

const setTerrain = (map: TileMap, x: number, y: number, terrain: number): TileMap => {
  const terrainTypes = [...(map.terrainTypes ?? Array.from({ length: map.width * map.height }, () => 0))];
  terrainTypes[y * map.width + x] = terrain;
  return { ...map, terrainTypes };
};

const setCollision = (map: TileMap, x: number, y: number, value: number): TileMap => {
  const collisionValues = [...(map.collisionValues ?? Array.from({ length: map.width * map.height }, () => 0))];
  collisionValues[y * map.width + x] = value;
  return { ...map, collisionValues, walkable: collisionValues.map((entry) => entry === 0) };
};

const placePlayer = (
  state: GameRuntimeState,
  x: number,
  y: number,
  facing: GameRuntimeState['player']['facing'] = 'right'
): GameRuntimeState => withState(state, {
  player: {
    ...state.player,
    position: vec2(x * state.map.tileSize, y * state.map.tileSize),
    currentTile: vec2(x, y),
    previousTile: vec2(x, y),
    facing,
    currentElevation: 0,
    previousElevation: 0,
    moving: false
  }
});

const makeNpc = (override: Partial<NpcState>): NpcState => ({
  id: 'npc-guide',
  position: vec2(4 * 16, 2 * 16),
  path: [],
  pathIndex: 0,
  facing: 'down',
  moving: false,
  animationTime: 0,
  idleDurationSeconds: 0,
  idleTimeRemaining: 0,
  dialogueLines: ['Hello!'],
  dialogueIndex: 0,
  currentTile: vec2(4, 2),
  previousTile: vec2(4, 2),
  initialTile: vec2(4, 2),
  currentElevation: 0,
  previousElevation: 0,
  movementRangeX: 0,
  movementRangeY: 0,
  trainerType: 'TRAINER_TYPE_NONE',
  trainerSightOrBerryTreeId: 0,
  ...override
});

const fakeSessionForState = (
  state: GameRuntimeState,
  version = 4,
  onStep?: (input: InputSnapshot) => void,
  onStepFrames?: () => void
): GameSession => ({
  version,
  step: (input: InputSnapshot) => {
    if (onStep) {
      onStep(input);
      return;
    }
    const direction = input.up ? 'up' : input.down ? 'down' : input.left ? 'left' : input.right ? 'right' : null;
    if (!direction) {
      return;
    }
    if (state.player.facing !== direction) {
      state.player.facing = direction;
      return;
    }
    const dx = direction === 'left' ? -1 : direction === 'right' ? 1 : 0;
    const dy = direction === 'up' ? -1 : direction === 'down' ? 1 : 0;
    const tile = state.player.currentTile ?? vec2(0, 0);
    const next = vec2(tile.x + dx, tile.y + dy);
    state.player.previousTile = tile;
    state.player.currentTile = next;
    state.player.position = vec2(next.x * state.map.tileSize, next.y * state.map.tileSize);
    state.player.moving = false;
    delete state.player.stepTarget;
  },
  stepFrames: () => { onStepFrames?.(); },
  getRuntimeState: () => state,
  getRenderableState: () => { throw new Error('not needed'); },
  exportSaveBlob: () => { throw new Error('not needed'); },
  importSaveBlob: () => undefined,
  cleanup: () => undefined
} as unknown as GameSession);

const enumerate = (state: GameRuntimeState): TextApiOption[] => new ActionEnumerator().enumerate(fakeSessionForState(state));

describe('Text API semantic navigation', () => {
  it('lists city buildings, routes, NPCs, and signs', () => {
    const base = createBaseState();
    const map = setBehavior(makeMap(base.map, {
      connections: [{ direction: 'right', map: 'ROUTE_1', offset: 0 }],
      warps: [{ x: 3, y: 1, elevation: 0, destMap: 'VIRIDIAN_MART', destWarpId: 0 }],
      triggers: [{ id: 'city-sign', x: 1, y: 3, activation: 'interact', scriptId: 'CitySignScript', facing: 'any', once: false }]
    }), 3, 1, 0x69);
    const npc = makeNpc({ id: 'npc-guide', currentTile: vec2(4, 2), position: vec2(4 * 16, 2 * 16) });
    const state = placePlayer(withState(base, { map, npcs: [npc] }), 1, 2, 'right');

    const labels = enumerate(state).map((option) => option.label);

    expect(labels).toContain('Enter Viridian Mart');
    expect(labels).toContain('Exit east to Route 1');
    expect(labels).toContain('Go to Guide');
    expect(labels).toContain('Go to sign');
  });

  it('adds route-intent metadata to map connections when Oak parcel is in the Bag', () => {
    const base = createBaseState();
    const map = makeMap(base.map, {
      id: 'MAP_VIRIDIAN_CITY',
      connections: [{ direction: 'down', map: 'MAP_ROUTE1', offset: 0 }]
    });
    const state = placePlayer(withState(base, { map, npcs: [] }), 2, 4, 'down');
    state.scriptRuntime.bag.pockets.keyItems.push({ itemId: 'ITEM_OAKS_PARCEL', quantity: 1 });

    const option = enumerate(state).find((candidate) => candidate.action.target === 'MAP_ROUTE1');

    expect(option).toEqual(expect.objectContaining({
      label: 'Exit south to Route1',
      metadata: expect.objectContaining({
        navigationKind: 'map-connection',
        sourceMapId: 'MAP_VIRIDIAN_CITY',
        destinationMapId: 'MAP_ROUTE1',
        direction: 'south',
        playerAtMapEdge: true,
        routeHint: expect.stringContaining('return to Professor Oak')
      })
    }));
  });

  it('labels NPC interaction metadata as trainer battle or dialogue', () => {
    const base = createBaseState();
    const map = makeMap(base.map);
    const trainer = makeNpc({
      id: 'localid-youngster',
      trainerType: 'TRAINER_TYPE_NORMAL',
      interactScriptId: 'Route_Test_EventScript_YoungsterTrainer'
    });
    const flavor = makeNpc({
      id: 'localid-guide',
      currentTile: vec2(2, 2),
      previousTile: vec2(2, 2),
      initialTile: vec2(2, 2),
      position: vec2(2 * 16, 2 * 16),
      interactScriptId: 'Route_Test_EventScript_Guide'
    });
    const state = placePlayer(withState(base, { map, npcs: [trainer, flavor] }), 3, 2, 'right');

    const options = enumerate(state);
    const trainerTalk = options.find((candidate) => candidate.action.type === 'talk-to-localid-youngster');
    const trainerNavigate = options.find((candidate) => candidate.id.includes('navigate:npc:localid-youngster'));
    const flavorNavigate = options.find((candidate) => candidate.id.includes('navigate:npc:localid-guide'));

    expect(trainerTalk).toEqual(expect.objectContaining({
      metadata: expect.objectContaining({
        interactionKind: 'trainer-battle',
        trainerType: 'TRAINER_TYPE_NORMAL'
      })
    }));
    expect(trainerNavigate).toEqual(expect.objectContaining({
      metadata: expect.objectContaining({
        interactionKind: 'trainer-battle'
      })
    }));
    expect(flavorNavigate).toEqual(expect.objectContaining({
      metadata: expect.objectContaining({
        interactionKind: 'dialogue'
      })
    }));
  });

  it('uses bg-event coordinates to distinguish repeated decomp scripts', () => {
    const base = createBaseState();
    const map = makeMap(base.map, {
      triggers: [
        { id: 'SharedEventScript_Statue', x: 1, y: 1, activation: 'interact', scriptId: 'SharedEventScript_Statue', facing: 'up', once: false },
        { id: 'SharedEventScript_Statue', x: 4, y: 1, activation: 'interact', scriptId: 'SharedEventScript_Statue', facing: 'up', once: false }
      ]
    });
    const state = placePlayer(withState(base, { map, npcs: [] }), 2, 3, 'up');

    const statues = enumerate(state).filter((option) => option.label === 'Go to Statue');

    expect(statues).toHaveLength(2);
    expect(new Set(statues.map((option) => option.id)).size).toBe(2);
    expect(statues.map((option) => option.action.value)).toEqual(expect.arrayContaining([
      expect.objectContaining({ x: 1, y: 2, finalFacing: 'north' }),
      expect.objectContaining({ x: 4, y: 2, finalFacing: 'north' })
    ]));
  });

  it('uses Escape Rope from escapable maps with the recorded entrance warp', () => {
    const base = createBaseState();
    const dungeon = makeMap(base.map, { id: 'MAP_TEST_DUNGEON', mapType: 'indoor', allowEscaping: true });
    const outside = makeMap(base.map, { id: 'MAP_TEST_OUTSIDE', mapType: 'city', allowEscaping: false });
    const state = placePlayer(withState(base, { map: dungeon, npcs: [] }), 2, 2, 'right');
    state.scriptRuntime.bag.pockets.items.push({ itemId: 'ITEM_ESCAPE_ROPE', quantity: 1 });
    state.scriptRuntime.escapeWarp = { mapId: outside.id, warpId: -1, x: 4, y: 3 };
    const session = fakeSessionForState(state, 4, undefined, () => {
      const pending = state.scriptRuntime.pendingScriptWarp;
      if (!pending) return;
      state.scriptRuntime.pendingScriptWarp = null;
      (state as GameRuntimeState & { map: TileMap }).map = outside;
      state.player.currentTile = vec2(pending.x, pending.y);
      state.player.previousTile = vec2(pending.x, pending.y);
      state.player.position = vec2(pending.x * outside.tileSize, pending.y * outside.tileSize);
    });
    const option = new ActionEnumerator().enumerate(session).find((candidate) => candidate.label === 'Use ESCAPE ROPE');

    expect(option).toEqual(expect.objectContaining({ enabled: true }));
    const result = new ActionExecutor().execute(session, option!.id, 4);

    expect(result.status).toBe(200);
    expect(state.map.id).toBe(outside.id);
    expect(state.player.currentTile).toEqual(vec2(4, 3));
    expect(state.scriptRuntime.bag.pockets.items.some((slot) => slot.itemId === 'ITEM_ESCAPE_ROPE')).toBe(false);
  });

  it('lists route cardinal movement with blocked reasons', () => {
    const base = createBaseState();
    const map = setCollision(makeMap(base.map, { id: 'ROUTE_TEST', mapType: 'route' }), 2, 1, 1);
    const state = placePlayer(withState(base, { map, npcs: [] }), 1, 1, 'right');

    const east = enumerate(state).find((option) => option.action.type === 'move' && option.action.target === 'east');
    const west = enumerate(state).find((option) => option.action.type === 'move' && option.action.target === 'west');

    expect(east).toMatchObject({ enabled: false, disabledReason: expect.stringContaining('blocks') });
    expect(west).toMatchObject({ enabled: true });
  });

  it('autopilots to a reachable door using stepped movement', () => {
    const base = createBaseState();
    const map = setBehavior(makeMap(base.map, {
      warps: [{ x: 3, y: 1, elevation: 0, destMap: 'VIRIDIAN_MART', destWarpId: 0 }]
    }), 3, 1, 0x69);
    const state = placePlayer(withState(base, { map, npcs: [] }), 1, 2, 'right');
    const session = fakeSessionForState(state);
    const option = new ActionEnumerator().enumerate(session).find((candidate) => candidate.label === 'Enter Viridian Mart');

    expect(option).toBeDefined();
    const result = new ActionExecutor().execute(session, option!.id, 4);

    expect(result.status).toBe(200);
    expect(state.player.currentTile).toEqual(vec2(3, 1));
    expect(state.player.facing).toBe('up');
  });

  it('loads the late-game route, Victory Road, Indigo Plateau, Pokemon League, and Hall of Fame maps', () => {
    const requiredLateGameMaps = [
      'MAP_ROUTE22',
      'MAP_ROUTE23',
      'MAP_VICTORY_ROAD_1F',
      'MAP_VICTORY_ROAD_2F',
      'MAP_VICTORY_ROAD_3F',
      'MAP_INDIGO_PLATEAU_EXTERIOR',
      'MAP_INDIGO_PLATEAU_POKEMON_CENTER_1F',
      'MAP_POKEMON_LEAGUE_LORELEIS_ROOM',
      'MAP_POKEMON_LEAGUE_BRUNOS_ROOM',
      'MAP_POKEMON_LEAGUE_AGATHAS_ROOM',
      'MAP_POKEMON_LEAGUE_LANCES_ROOM',
      'MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM',
      'MAP_POKEMON_LEAGUE_HALL_OF_FAME'
    ];

    for (const mapId of requiredLateGameMaps) {
      const map = loadMapById(mapId);
      expect(map, mapId).not.toBeNull();
      expect(map!.warps.length, `${mapId} warp coverage`).toBeGreaterThan(0);
      expect(map!.width * map!.height, `${mapId} tile coverage`).toBe(map!.walkable.length);
    }
  });

  it('exposes enabled north progression after Elite Four defeat flags open room doors', () => {
    const cases = [
      {
        mapId: 'MAP_POKEMON_LEAGUE_LORELEIS_ROOM',
        defeatFlag: 'FLAG_DEFEATED_LORELEI',
        destinationMap: 'MAP_POKEMON_LEAGUE_BRUNOS_ROOM',
        player: vec2(6, 8)
      },
      {
        mapId: 'MAP_POKEMON_LEAGUE_BRUNOS_ROOM',
        defeatFlag: 'FLAG_DEFEATED_BRUNO',
        destinationMap: 'MAP_POKEMON_LEAGUE_AGATHAS_ROOM',
        player: vec2(6, 8)
      },
      {
        mapId: 'MAP_POKEMON_LEAGUE_AGATHAS_ROOM',
        defeatFlag: 'FLAG_DEFEATED_AGATHA',
        destinationMap: 'MAP_POKEMON_LEAGUE_LANCES_ROOM',
        player: vec2(6, 8)
      },
      {
        mapId: 'MAP_POKEMON_LEAGUE_LANCES_ROOM',
        defeatFlag: 'FLAG_DEFEATED_LANCE',
        destinationMap: 'MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM',
        player: vec2(6, 8)
      }
    ] as const;

    for (const { mapId, defeatFlag, destinationMap, player } of cases) {
      const base = createBaseState();
      const map = loadMapById(mapId);
      expect(map, mapId).not.toBeNull();
      const state = placePlayer(withState(base, { map: map!, npcs: createMapNpcs(map!) }), player.x, player.y, 'up');
      state.scriptRuntime.flags.add(defeatFlag);

      const option = enumerate(state).find((candidate) =>
        candidate.category === 'navigation'
        && candidate.action.target === destinationMap
        && candidate.enabled
      );

      expect(option, `${mapId} north progression`).toEqual(expect.objectContaining({
        enabled: true,
        action: expect.objectContaining({
          target: destinationMap,
          value: expect.objectContaining({
            mapId,
            kind: expect.stringMatching(/door|warp/u)
          })
        })
      }));
      expect(`${option!.id}\n${option!.label}\n${option!.description}`).toMatch(new RegExp(destinationMap.replace(/^MAP_/u, '').replace(/_/gu, '.*'), 'iu'));
    }
  });

  it('exposes Champion room Hall of Fame progression after the champion is defeated', () => {
    const base = createBaseState();
    const map = loadMapById('MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM');
    expect(map).not.toBeNull();
    const state = placePlayer(withState(base, { map: map!, npcs: createMapNpcs(map!) }), 6, 12, 'up');
    state.player.currentElevation = 3;
    state.player.previousElevation = 3;
    state.scriptRuntime.flags.add('FLAG_DEFEATED_CHAMP');

    const option = enumerate(state).find((candidate) =>
      candidate.category === 'navigation'
      && candidate.action.target === 'MAP_POKEMON_LEAGUE_HALL_OF_FAME'
      && candidate.enabled
    );

    expect(option).toEqual(expect.objectContaining({
      enabled: true,
      action: expect.objectContaining({
        target: 'MAP_POKEMON_LEAGUE_HALL_OF_FAME',
        value: expect.objectContaining({
          mapId: 'MAP_POKEMON_LEAGUE_CHAMPIONS_ROOM',
          kind: expect.stringMatching(/door|warp/u)
        })
      })
    }));
    expect(`${option!.id}\n${option!.label}\n${option!.description}`).toMatch(/hall.*of.*fame/iu);
  });

  it('exposes a semantic scripted north entry from Agatha south warp tile', () => {
    const base = createBaseState();
    const map = loadMapById('MAP_POKEMON_LEAGUE_AGATHAS_ROOM');
    expect(map).not.toBeNull();
    const state = placePlayer(withState(base, { map: map!, npcs: createMapNpcs(map!) }), 6, 12, 'up');
    const options = enumerate(state);
    const north = options.find((candidate) => candidate.action.type === 'move' && candidate.action.target === 'north');
    const scriptedEntry = options.find((candidate) => candidate.action.type === 'interact' && candidate.action.target === 'MAP_POKEMON_LEAGUE_AGATHAS_ROOM:scripted-entry-north');

    expect(north).toEqual(expect.objectContaining({
      enabled: false,
      disabledReason: expect.stringContaining('blocks')
    }));
    expect(scriptedEntry).toEqual(expect.objectContaining({
      enabled: true,
      label: "Proceed north into Agatha's room",
      category: 'navigation'
    }));
  });

  it('disables NPC navigation when already in position beside Lance', () => {
    const base = createBaseState();
    const map = loadMapById('MAP_POKEMON_LEAGUE_LANCES_ROOM');
    expect(map).not.toBeNull();
    const state = placePlayer(withState(base, { map: map!, npcs: createMapNpcs(map!) }), 6, 9, 'up');
    const options = enumerate(state);
    const talk = options.find((candidate) => candidate.action.type === 'talk-to-LOCALID_LANCE');
    const navigate = options.find((candidate) => candidate.id.includes('navigate:npc:localid-lance'));

    expect(talk).toEqual(expect.objectContaining({ enabled: true }));
    expect(navigate).toEqual(expect.objectContaining({
      enabled: false,
      disabledReason: expect.stringContaining('Already in position')
    }));
  });

  it('settles a fresh overworld snapshot before autopilot movement', () => {
    const base = createBaseState();
    const map = setBehavior(makeMap(base.map, {
      warps: [{ x: 3, y: 1, elevation: 0, destMap: 'VIRIDIAN_MART', destWarpId: 0 }]
    }), 3, 1, 0x69);
    const state = placePlayer(withState(base, { map, npcs: [] }), 1, 2, 'right');
    let settling = true;
    const session = fakeSessionForState(state, 4, (input) => {
      if (settling) return;
      fakeSessionForState(state).step(input);
    }, () => {
      settling = false;
    });
    const option = new ActionEnumerator().enumerate(session).find((candidate) => candidate.label === 'Enter Viridian Mart');

    const result = new ActionExecutor().execute(session, option!.id, 4);

    expect(result.status).toBe(200);
    expect(state.player.currentTile).toEqual(vec2(3, 1));
    expect(state.player.facing).toBe('up');
  });

  it('does not complete the Route 4 Cerulean connection as a successful no-op', () => {
    const manager = new SessionManager({ createId: () => 'navigation-api-route4-connection' });
    const session = manager.createSession();
    const base = session.gameSession.getRuntimeState();
    const route4 = loadRoute4Map();
    const route4Player = {
      ...base.player,
      position: vec2(15 * route4.tileSize, 19 * route4.tileSize),
      currentTile: vec2(15, 19),
      previousTile: vec2(15, 19),
      facing: 'right' as const,
      currentElevation: 0,
      previousElevation: 0,
      moving: false
    };
    const save = createSaveEnvelope(createSaveSnapshot(route4.id, route4Player, base.scriptRuntime, '2026-05-12T00:00:00.000Z'));
    session.gameSession.importSaveBlob({
      schemaVersion: 1,
      exportedAt: '2026-05-12T00:00:00.000Z',
      data: save as unknown as TextApiJsonValue,
      checksum: save.checksum
    });
    (session.gameSession as typeof session.gameSession & { version: number }).version = 2;

    const option = new ActionEnumerator().enumerate(session.gameSession)
      .find((candidate) => candidate.id === 'v2:overworld:navigate:connection:east:map-cerulean-city');

    expect(option).toEqual(expect.objectContaining({
      enabled: false,
      disabledReason: expect.stringContaining('No reachable path')
    }));
    const result = new ActionExecutor().execute(session.gameSession, option!.id, 2);
    const after = session.gameSession.getRuntimeState();

    expect(result.status).toBe(400);
    expect(result.body.success).toBe(false);
    expect(result.body.error).toEqual(expect.objectContaining({
      code: 'disabled_action',
      message: expect.stringContaining('No reachable path')
    }));
    expect(after.map.id).toBe('MAP_ROUTE4');
    expect(after.player.currentTile).toEqual(vec2(15, 19));
    expect(result.body.snapshot.summary).toContain('ROUTE 4');

    manager.deleteSession(session.id);
  });

  it('autopilot stops when trainer sight begins', () => {
    const base = createBaseState();
    const map = makeMap(base.map, { warps: [{ x: 4, y: 2, elevation: 0, destMap: 'ROUTE_1', destWarpId: 0 }] });
    const state = placePlayer(withState(base, { map, npcs: [] }), 1, 2, 'right');
    const session = fakeSessionForState(state, 4, (input) => {
      fakeSessionForState(state).step(input);
      if (state.player.currentTile?.x === 2) {
        (state as { activeTrainerSee: GameRuntimeState['activeTrainerSee'] }).activeTrainerSee = {
          trainerId: 'trainer-test',
          phase: 'exclamation',
          direction: 'left',
          approachDistance: 2,
          remainingExclamationFrames: 32
        };
      }
    });
    const option = new ActionEnumerator().enumerate(session).find((candidate) => candidate.label === 'Exit to Route 1');

    const result = new ActionExecutor().execute(session, option!.id, 4);

    expect(result.body.snapshot.mode).toBe('trainerSee');
    expect(state.player.currentTile).toEqual(vec2(2, 2));
  });

  it('autopilot stops when a wild encounter starts', () => {
    const base = createBaseState();
    const map = makeMap(base.map, { warps: [{ x: 4, y: 2, elevation: 0, destMap: 'ROUTE_1', destWarpId: 0 }] });
    const state = placePlayer(withState(base, { map, npcs: [] }), 1, 2, 'right');
    const session = fakeSessionForState(state, 4, (input) => {
      fakeSessionForState(state).step(input);
      if (state.player.currentTile?.x === 2) {
        state.battle.active = true;
        state.battle.mode = 'wild';
      }
    });
    const option = new ActionEnumerator().enumerate(session).find((candidate) => candidate.label === 'Exit to Route 1');

    const result = new ActionExecutor().execute(session, option!.id, 4);

    expect(result.body.snapshot.mode).toBe('battle');
    expect(state.player.currentTile).toEqual(vec2(2, 2));
  });

  it('reports obstacle disabled reasons with required moves, badges, and items', () => {
    const base = createBaseState();
    const tree = makeNpc({ id: 'tree', graphicsId: 'OBJ_EVENT_GFX_CUT_TREE', currentTile: vec2(2, 1), position: vec2(2 * 16, 16) });
    const boulder = makeNpc({ id: 'boulder', graphicsId: 'OBJ_EVENT_GFX_PUSHABLE_BOULDER', currentTile: vec2(2, 1), position: vec2(2 * 16, 16) });
    const rock = makeNpc({ id: 'rock', graphicsId: 'OBJ_EVENT_GFX_ROCK_SMASH_ROCK', currentTile: vec2(2, 1), position: vec2(2 * 16, 16) });
    const waterMap = setTerrain(
      setElevation(
        setElevation(
          setBehavior(makeMap(base.map), 2, 1, 0x10),
          1,
          1,
          3
        ),
        2,
        1,
        1
      ),
      2,
      1,
      2
    );

    const cut = enumerate(placePlayer(withState(base, { map: makeMap(base.map), npcs: [tree] }), 1, 1, 'right')).find((option) => option.action.type === 'use-cut');
    const strength = enumerate(placePlayer(withState(base, { map: makeMap(base.map), npcs: [boulder] }), 1, 1, 'right')).find((option) => option.action.type === 'use-strength');
    const rockSmash = enumerate(placePlayer(withState(base, { map: makeMap(base.map), npcs: [rock] }), 1, 1, 'right')).find((option) => option.action.type === 'use-rock-smash');
    const surfState = placePlayer(withState(base, { map: waterMap, npcs: [] }), 1, 1, 'right');
    surfState.player.currentElevation = 3;
    surfState.player.previousElevation = 3;
    const surf = enumerate(surfState).find((option) => option.action.type === 'use-surf');
    const fish = enumerate(placePlayer(withState(base, { map: waterMap, npcs: [] }), 1, 1, 'right')).find((option) => option.action.type === 'fish');

    expect(cut?.disabledReason).toContain('HM01 Cut');
    expect(strength?.disabledReason).toContain('HM04 Strength');
    expect(rockSmash?.disabledReason).toContain('HM06 Rock Smash');
    expect(surf?.disabledReason).toContain('HM03 Surf');
    expect(fish?.disabledReason).toContain('fishing rod item');
  });
});
