import type { GameRuntimeState, GameSession } from '../core/gameSession';
import { hasUnfinishedScriptMovement } from '../game/decompScriptMovement';
import { getCollisionTilePosition } from '../world/tileMap';
import type { TextApiJsonValue, TextApiMode, TextApiSnapshot } from './textApiTypes';
import { DescriptionBuilder } from './descriptionBuilder';
import { ActionEnumerator } from './actionEnumerator';

export interface StateObserverOptions {
  readonly debug?: boolean;
}

type VersionedGameSession = GameSession & { readonly version?: number };

const PROGRESSION_FLAG_IDS = [
  'FLAG_BADGE01_GET',
  'FLAG_BADGE02_GET',
  'FLAG_BADGE03_GET',
  'FLAG_BADGE04_GET',
  'FLAG_BADGE05_GET',
  'FLAG_BADGE06_GET',
  'FLAG_BADGE07_GET',
  'FLAG_BADGE08_GET',
  'FLAG_SYS_POKEMON_GET',
  'FLAG_DEFEATED_LORELEI',
  'FLAG_DEFEATED_BRUNO',
  'FLAG_DEFEATED_AGATHA',
  'FLAG_DEFEATED_LANCE',
  'FLAG_DEFEATED_CHAMP',
  'FLAG_HIDE_SAFFRON_ROCKETS',
  'BILL_IN_TELEPORTER',
  'FLAG_HELPED_BILL_IN_SEA_COTTAGE',
  'FLAG_GOT_SS_TICKET',
  'FLAG_GOT_HM03',
  'FLAG_GOT_LAPRAS_FROM_SILPH',
  'FLAG_GOT_MASTER_BALL_FROM_SILPH',
  'FLAG_SILPH_3F_DOOR_1',
  'FLAG_SILPH_7F_DOOR_1',
  'FLAG_SILPH_11F_DOOR',
  'FLAG_POKEMON_MANSION_SWITCH_STATE',
  'FLAG_HIDE_POKEMON_MANSION_B1F_SECRET_KEY',
  'FLAG_SYS_GAME_CLEAR'
] as const;

const hasResolvedBattleResult = (state: GameRuntimeState): boolean =>
  !state.battle.active && state.battle.postResult.outcome !== 'none';

const hasTransitionState = (state: GameRuntimeState): boolean =>
  state.scriptRuntime.pendingScriptWarp !== null
  || state.scriptRuntime.doorAnimationTask.active
  || state.scriptRuntime.fieldPaletteFade.active;

const hasSaveLoadState = (state: GameRuntimeState): boolean =>
  state.startMenu.panel?.kind === 'save'
  || (state.scriptRuntime.lastScriptId?.startsWith('save.') ?? false)
  || (state.scriptRuntime.lastScriptId?.startsWith('menu.save.') ?? false);

const hasScriptLock = (state: GameRuntimeState): boolean =>
  state.dialogue.scriptSession !== null
  || state.scriptRuntime.eventObjectLock.task !== null
  || hasUnfinishedScriptMovement(state.scriptRuntime.scriptMovement)
  || state.scriptRuntime.fieldEffects.fishing !== null;

const buildDebugParty = (state: GameRuntimeState): TextApiJsonValue[] =>
  state.scriptRuntime.party.map((pokemon, index) => ({
    index,
    slotId: `party-${index}`,
    isLead: index === 0,
    isOriginalStarter: index === 0 && state.scriptRuntime.flags.has('FLAG_SYS_POKEMON_GET'),
    species: pokemon.species,
    nickname: pokemon.nickname ?? null,
    level: pokemon.level,
    hp: pokemon.hp,
    maxHp: pokemon.maxHp,
    status: pokemon.status,
    heldItemId: pokemon.heldItemId ?? null,
    moves: pokemon.moves ?? [],
    movePpRemaining: pokemon.movePpRemaining ?? []
  }));

const lastMajorEvent = (state: GameRuntimeState): TextApiJsonValue => {
  const lastScriptId = state.scriptRuntime.lastScriptId ?? '';
  if (/whiteout|blackout/iu.test(lastScriptId)) {
    return {
      type: 'whiteout',
      respawnReason: 'battle-loss',
      source: lastScriptId
    };
  }
  return null;
};

const oakLabRouteIntent = (state: GameRuntimeState): TextApiJsonValue => {
  if (state.map.id !== 'MAP_PALLET_TOWN_PROFESSOR_OAKS_LAB' || state.scriptRuntime.flags.has('FLAG_SYS_POKEMON_GET')) {
    return null;
  }

  const scene = state.scriptRuntime.vars.VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB ?? 0;
  if (scene === 2) {
    return 'choose-starter';
  }
  return 'exit-oaks-lab-trigger-oak';
};

const oakLabRouteNote = (state: GameRuntimeState): TextApiJsonValue => {
  const intent = oakLabRouteIntent(state);
  if (intent === 'choose-starter') {
    return 'Oak has started the choice scene; stand at a starter ball and use the direct choose-starter action.';
  }
  if (intent === 'exit-oaks-lab-trigger-oak') {
    return "Oak is not ready inside the lab yet; leave Oak's Lab and go outside to trigger Oak.";
  }
  return null;
};

export const determineTextApiMode = (state: GameRuntimeState): TextApiMode => {
  if (hasResolvedBattleResult(state)) {
    return 'resolvedBattle';
  }
  if (state.battle.active) {
    return 'battle';
  }
  if (state.activeTrainerSee) {
    return 'trainerSee';
  }
  if (state.activeFieldAction) {
    return 'fieldAction';
  }
  if (hasTransitionState(state)) {
    return 'transition';
  }
  if (hasSaveLoadState(state)) {
    return 'saveLoad';
  }
  if (state.startMenu.active || state.startMenu.panel) {
    return 'menu';
  }
  if ('active' in state.scriptRuntime.pcStorage && state.scriptRuntime.pcStorage.active === true) {
    return 'menu';
  }
  if (state.dialogue.active) {
    return 'dialogue';
  }
  if (hasScriptLock(state)) {
    return 'script';
  }
  return 'overworld';
};

const buildDebugMetadata = (state: GameRuntimeState, mode: TextApiMode): TextApiJsonValue => {
  const playerTile = getCollisionTilePosition(state.player.position, state.map.tileSize);
  const runtimeWithStats = state.scriptRuntime as typeof state.scriptRuntime & { readonly gameStats?: Record<string, number> };
  const items = state.scriptRuntime.bag.pockets.items
    .filter((slot) => slot.quantity > 0)
    .map((slot) => slot.itemId);
  const keyItems = state.scriptRuntime.bag.pockets.keyItems
    .filter((slot) => slot.quantity > 0)
    .map((slot) => slot.itemId);
  const tmCase = state.scriptRuntime.bag.pockets.tmCase
    .filter((slot) => slot.quantity > 0)
    .map((slot) => slot.itemId);
  return {
    mapId: state.map.id,
    player: {
      x: playerTile.x,
      y: playerTile.y,
      facing: state.player.facing
    },
    inventory: {
      items,
      keyItems,
      tmCase
    },
    party: buildDebugParty(state),
    progression: {
      flags: PROGRESSION_FLAG_IDS.filter((flag) => state.scriptRuntime.flags.has(flag)),
      starter: {
        hasPokemon: state.scriptRuntime.startMenu.hasPokemon,
        starterAcquired: state.scriptRuntime.flags.has('FLAG_SYS_POKEMON_GET'),
        starterSequenceComplete: state.scriptRuntime.flags.has('FLAG_SYS_POKEMON_GET'),
        oakLabScene: state.scriptRuntime.vars.VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB ?? null
      },
      gameStats: {
        GAME_STAT_ENTERED_HOF: runtimeWithStats.gameStats?.GAME_STAT_ENTERED_HOF ?? 0
      }
    },
    routeGuidance: {
      intent: keyItems.includes('ITEM_OAKS_PARCEL')
        ? 'return-oaks-parcel-to-professor-oak'
        : oakLabRouteIntent(state),
      note: keyItems.includes('ITEM_OAKS_PARCEL')
        ? 'Oak parcel is in the Bag; return south through Route 1 to Pallet Town and Professor Oak.'
        : oakLabRouteNote(state)
    },
    events: {
      lastMajorEvent: lastMajorEvent(state)
    },
    internal: {
      mode,
      dialogueActive: state.dialogue.active,
      dialogueSpeakerId: state.dialogue.speakerId,
      scriptSessionActive: state.dialogue.scriptSession !== null,
      startMenuActive: state.startMenu.active,
      startMenuPanel: state.startMenu.panel?.kind ?? null,
      battleActive: state.battle.active,
      battlePhase: state.battle.phase,
      battleMode: state.battle.mode,
      activeFieldAction: state.activeFieldAction?.kind ?? null,
      activeTrainerSee: state.activeTrainerSee?.phase ?? null,
      lastScriptId: state.scriptRuntime.lastScriptId,
      pendingScriptWarp: state.scriptRuntime.pendingScriptWarp?.kind ?? null,
      dynamicWarpMapId: state.scriptRuntime.dynamicWarp?.mapId ?? null,
      eventObjectLockTask: state.scriptRuntime.eventObjectLock.task?.kind ?? null,
      scriptMovementTaskCount: state.scriptRuntime.scriptMovement.tasks.filter((task) => !task.destroyed).length,
      unfinishedScriptMovement: hasUnfinishedScriptMovement(state.scriptRuntime.scriptMovement),
      fieldCameraActive: state.scriptRuntime.fieldCamera !== null,
      fishingActive: state.scriptRuntime.fieldEffects.fishing !== null
    }
  };
};

export class StateObserver {
  constructor(
    private readonly descriptionBuilder = new DescriptionBuilder(),
    private readonly actionEnumerator = new ActionEnumerator()
  ) {}

  observe(session: GameSession, options: StateObserverOptions = {}): TextApiSnapshot {
    const state = session.getRuntimeState();
    const mode = determineTextApiMode(state);
    const snapshot: TextApiSnapshot = {
      mode,
      version: (session as VersionedGameSession).version ?? 0,
      summary: this.descriptionBuilder.buildSummary(session),
      details: this.descriptionBuilder.buildDetails(session),
      options: this.actionEnumerator.enumerate(session)
    };

    if (options.debug === true) {
      return {
        ...snapshot,
        debug: buildDebugMetadata(state, mode)
      };
    }

    return snapshot;
  }
}
