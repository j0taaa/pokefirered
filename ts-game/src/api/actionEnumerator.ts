import type { GameRuntimeState, GameSession } from '../core/gameSession';
import { evaluateFieldCollision, getDirectionVector, resolveStepTarget, type FieldCollisionEvaluation } from '../game/fieldCollision';
import { calculateDamagePreview, calculateTypeEffectiveness, getBattleBagChoices, type BattleBagChoice, type BattleCommand, type BattleMove, type BattlePokemonSnapshot } from '../game/battle';
import {
  getBagListEntries,
  getBagPocketLabel,
  getBagVisibleRows,
  getItemDefinition,
  type BagContextActionId,
  type BagPocketId
} from '../game/bag';
import { getMoney } from '../game/decompMoney';
import { OBJ_EVENT_GFX_CUT_TREE } from '../game/decompFldEffCut';
import { OBJ_EVENT_GFX_ROCK_SMASH_ROCK } from '../game/decompFldEffRockSmash';
import { canFish } from '../game/decompFishing';
import { checkPartyMove, getPartySizeConstant, OBJ_EVENT_GFX_PUSHABLE_BOULDER } from '../game/decompFldEffStrength';
import { MetatileAtCoordsIsWaterTile, MetatileBehavior_IsWaterfall } from '../game/fieldCollision';
import { withEliteFourDoorCollision } from '../game/eliteFourDoors';
import { getNpcRuntimeObject, isNpcVisible, type NpcState } from '../game/npc';
import { getPlayerRuntimeObject } from '../game/player';
import { withPokemonMansionSwitchCollision } from '../game/pokemonMansionSwitches';
import { withSilphCoDoorCollision } from '../game/silphCoDoors';
import { withVermilionGymLockCollision } from '../game/vermilionGymLocks';
import { withCinnabarGymQuizDoorCollision } from '../game/cinnabarGymQuizDoors';
import { findWarpAtTile, MetatileBehavior_IsWarpDoor } from '../game/warps';
import type { PlayerState } from '../game/player';
import type { ScriptRuntimeState } from '../game/scripts';
import { getPcActionLabel, PC_ACTION_ORDER } from '../game/pcStorage';
import { getSpeciesDisplayName, type FieldPokemon } from '../game/pokemonStorage';
import type { TriggerZone } from '../world/mapSource';
import { loadMapById } from '../world/mapSource';
import { getCollisionTilePosition, getTileIndex, MapGridGetElevationAt, MapGridGetMetatileBehaviorAt, type TileDirection, type TileMap } from '../world/tileMap';
import { determineTextApiMode } from './stateObserver';
import { HM_TEACHING_DESCRIPTORS, pokemonCanLearnHm, runtimeHasHm, partyHasMove } from './tmhmTeaching';
import type { TextApiAction, TextApiJsonValue, TextApiMode, TextApiOption } from './textApiTypes';

type Direction = 'north' | 'south' | 'west' | 'east';
type Facing = PlayerState['facing'];
const MB_FAST_WATER = 0x11;
type NavigationTargetKind = 'tile' | 'connection' | 'door' | 'warp' | 'npc' | 'sign';

type VersionedGameSession = GameSession & { readonly version?: number };

const RAW_CONTROL_PATTERN = /(^|[^a-z0-9])((?:press|tap|hold)\s+(?:a|b|start|select|up|down|left|right)|use\s+(?:the\s+)?(?:a|b|start|select|up|down|left|right)\s+(?:button|key)|(?:a|b|start|select|up|down|left|right)\s+(?:button|key)|button)(?=$|[^a-z0-9])/iu;

const DIRECTION_LABELS: Record<Direction, string> = {
  north: 'north',
  south: 'south',
  west: 'west',
  east: 'east'
};

const API_TO_TILE_DIRECTION: Record<Direction, TileDirection> = {
  north: 'up',
  south: 'down',
  west: 'left',
  east: 'right'
};

const TILE_TO_API_DIRECTION: Record<TileDirection, Direction> = {
  up: 'north',
  down: 'south',
  left: 'west',
  right: 'east'
};

const CITY_MAP_TYPES = new Set(['town', 'city', 'MAP_TYPE_TOWN', 'MAP_TYPE_CITY']);
const ROUTE_MAP_TYPES = new Set(['route', 'MAP_TYPE_ROUTE']);

const MB_COUNTER = 0x80;
const SIGN_BEHAVIORS = new Set([0x84, 0x87, 0x88, 0x91, 0x92]);
const OBJECT_BEHAVIORS = new Set([
  0x81, 0x82, 0x83, 0x85, 0x86, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x8e, 0x8f,
  0x90, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9e, 0x9f,
  0xa0, 0xa1, 0xa2, 0xa3
]);
const ROD_ITEMS = ['ITEM_OLD_ROD', 'ITEM_GOOD_ROD', 'ITEM_SUPER_ROD'] as const;
const BAG_POCKET_ORDER: readonly BagPocketId[] = ['items', 'keyItems', 'pokeBalls', 'tmCase', 'berryPouch'];
const OPTION_SETTING_LABELS: Record<string, string> = {
  textSpeed: 'Text Speed',
  battleScene: 'Battle Scene',
  battleStyle: 'Battle Style',
  sound: 'Sound',
  buttonMode: 'Button Mode',
  frameType: 'Frame Type',
  cancel: 'Cancel'
};
const WATER_BEHAVIORS = new Set([0x10, 0x11, 0x12, 0x13, 0x15, 0x1a, 0x1b, 0x50, 0x51, 0x52, 0x53]);
const SPECIAL_MOVE_TYPES = new Set(['fire', 'water', 'grass', 'electric', 'ice', 'psychic', 'dragon', 'dark']);
const ELITE_FOUR_ENTRY_ROOMS: Record<string, { readonly trainer: string; readonly defeatedFlag: string }> = {
  MAP_POKEMON_LEAGUE_LORELEIS_ROOM: { trainer: 'Lorelei', defeatedFlag: 'FLAG_DEFEATED_LORELEI' },
  MAP_POKEMON_LEAGUE_BRUNOS_ROOM: { trainer: 'Bruno', defeatedFlag: 'FLAG_DEFEATED_BRUNO' },
  MAP_POKEMON_LEAGUE_AGATHAS_ROOM: { trainer: 'Agatha', defeatedFlag: 'FLAG_DEFEATED_AGATHA' }
};

const safePublicText = (value: string, fallback: string): string => {
  const normalized = value.replace(/\s+/gu, ' ').trim();
  if (!normalized || RAW_CONTROL_PATTERN.test(normalized)) {
    return fallback;
  }
  return normalized;
};

const lowerStable = (value: string): string =>
  value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '') || 'option';

const versionOf = (session: GameSession): number => (session as VersionedGameSession).version ?? 0;

const commandLabel = (command: BattleCommand): string => {
  switch (command) {
    case 'fight':
      return 'Fight';
    case 'bag':
      return 'Open Bag';
    case 'pokemon':
      return 'Open Pokémon party';
    case 'run':
      return 'Try to flee';
    case 'safariBall':
      return 'Throw Safari Ball';
    case 'safariBait':
      return 'Throw bait';
    case 'safariRock':
      return 'Throw rock';
  }
};

const commandDescription = (command: BattleCommand): string => {
  switch (command) {
    case 'fight':
      return 'Choose one of your Pokémon moves.';
    case 'bag':
      return 'Choose battle-usable inventory from the Bag.';
    case 'pokemon':
      return 'Review the party and choose Pokémon.';
    case 'run':
      return 'Attempt to leave this battle.';
    case 'safariBall':
      return 'Use one Safari Ball to try catching the wild Pokémon.';
    case 'safariBait':
      return 'Offer bait to affect the wild Pokémon.';
    case 'safariRock':
      return 'Throw one rock to affect the wild Pokémon.';
  }
};

const battleCommandActionType = (command: BattleCommand): string => {
  switch (command) {
    case 'run':
      return 'flee';
    case 'safariBall':
      return 'safariBall';
    case 'safariBait':
      return 'safariBait';
    case 'safariRock':
      return 'safariRock';
    default:
      return command;
  }
};


const isTrainerBattle = (battle: GameRuntimeState['battle']): boolean =>
  battle.mode === 'trainer' || battle.battleTypeFlags.includes('trainer');

const isSafariBattle = (battle: GameRuntimeState['battle']): boolean =>
  battle.mode === 'safari' || battle.battleTypeFlags.includes('safari');

const formatPokemonType = (type: string): string =>
  type
    .replace(/^TYPE_/u, '')
    .toLowerCase()
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());

const activePartyIndexes = (battle: GameRuntimeState['battle']): ReadonlySet<number> =>
  new Set(battle.playerSide.activePartyIndexes.length > 0 ? battle.playerSide.activePartyIndexes : [battle.party.indexOf(battle.playerMon)]);

const moveDisabledReason = (
  battle: GameRuntimeState['battle'],
  move: BattleMove
): string | undefined => {
  if (move.ppRemaining <= 0) {
    return 'No PP remaining.';
  }
  if (battle.playerMon.volatile.disableTurns > 0 && battle.playerMon.volatile.disabledMoveId === move.id) {
    return `${move.name} is disabled by a move effect.`;
  }
  if (battle.playerMon.volatile.tormented && battle.playerMon.volatile.lastMoveUsedId === move.id) {
    return `${battle.playerMon.species} cannot use the same move twice because of Torment.`;
  }
  if (battle.playerMon.volatile.tauntTurns > 0 && move.power === 0) {
    return `${move.name} is blocked by Taunt.`;
  }
  if (battle.wildMon.volatile.imprisoning && battle.wildMon.moves.some((opponentMove) => opponentMove.id === move.id)) {
    return `${move.name} is sealed by Imprison.`;
  }
  const heldItemId = battle.playerMon.heldItemId;
  const choicedMoveId = battle.playerMon.volatile.choicedMoveId;
  if (heldItemId && getItemDefinition(heldItemId).holdEffect === 'HOLD_EFFECT_CHOICE_BAND' && choicedMoveId && choicedMoveId !== move.id) {
    return `${battle.playerMon.species} can only use its chosen move.`;
  }
  return undefined;
};

const partyDisabledReason = (
  battle: GameRuntimeState['battle'],
  pokemon: BattlePokemonSnapshot,
  partyIndex: number
): string | undefined => {
  if (pokemon.hp <= 0) {
    return 'Fainted Pokémon cannot switch in.';
  }
  if (activePartyIndexes(battle).has(partyIndex)) {
    return 'This Pokémon is already active; choose it only to review the active battler.';
  }
  return undefined;
};

const itemTargetDisabledReason = (
  battle: GameRuntimeState['battle'],
  pokemon: BattlePokemonSnapshot
): string | undefined => {
  if (battle.pendingBattleItemId === 'ITEM_REVIVE' || battle.pendingBattleItemId === 'ITEM_MAX_REVIVE') {
    return pokemon.hp <= 0 ? undefined : 'Revive can only target a fainted Pokémon.';
  }
  return undefined;
};

const isBattleBallChoice = (choice: BattleBagChoice): boolean =>
  choice.itemId !== null && /_BALL$/u.test(choice.itemId);

const isBattleLegalChoice = (battle: GameRuntimeState['battle'], choice: BattleBagChoice): boolean => {
  if (choice.isExit || !choice.itemId) {
    return false;
  }
  if (isBattleBallChoice(choice)) {
    return !isTrainerBattle(battle) && !isSafariBattle(battle);
  }
  return true;
};

const battleItemDescription = (choice: BattleBagChoice): string => {
  const quantity = typeof choice.quantity === 'number' ? ` You have ${choice.quantity}.` : '';
  const definition = choice.itemId ? getItemDefinition(choice.itemId) : null;
  return `${definition?.description.replace(/\s+/gu, ' ').trim() || 'Use this battle item.'}${quantity}`;
};

const optionId = (version: number, mode: TextApiMode, parts: readonly string[]): string =>
  [`v${version}`, mode, ...parts.map(lowerStable)].join(':');

const makeOption = ({
  version,
  mode,
  idParts,
  label,
  description,
  category,
  enabled = true,
  disabledReason,
  action,
  metadata
}: {
  readonly version: number;
  readonly mode: TextApiMode;
  readonly idParts: readonly string[];
  readonly label: string;
  readonly description: string;
  readonly category: string;
  readonly enabled?: boolean;
  readonly disabledReason?: string;
  readonly action: TextApiAction;
  readonly metadata?: TextApiJsonValue;
}): TextApiOption => ({
  id: optionId(version, mode, idParts),
  label,
  description,
  category,
  enabled,
  ...(enabled ? {} : { disabledReason: disabledReason ?? 'This option is not available right now.' }),
  action,
  ...(metadata === undefined ? {} : { metadata })
});

const scriptContinueOption = (version: number, mode: TextApiMode): TextApiOption =>
  makeOption({
    version,
    mode,
    idParts: ['script', 'continue'],
    label: 'Continue script',
    description: 'Advance a running field script that is waiting on text or cleanup.',
    category: 'system',
    action: { type: 'continue', target: 'script' }
  });

const indexedRows = (rows: readonly string[] | undefined): readonly string[] => rows ?? [];

const facingVector = (facing: Facing): { readonly x: number; readonly y: number } => {
  switch (facing) {
    case 'up':
      return { x: 0, y: -1 };
    case 'down':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
  }
};

const tileAheadOfPlayerInDirection = (
  player: PlayerState,
  map: TileMap,
  facing: Facing
): { readonly x: number; readonly y: number } => {
  const playerTile = player.currentTile ?? getCollisionTilePosition(player.position, map.tileSize);
  const direction = facingVector(facing);
  return { x: playerTile.x + direction.x, y: playerTile.y + direction.y };
};

const tileAheadOfPlayer = (player: PlayerState, map: TileMap): { readonly x: number; readonly y: number } =>
  tileAheadOfPlayerInDirection(player, map, player.facing);

const playerTile = (player: PlayerState, map: TileMap): { readonly x: number; readonly y: number } =>
  player.currentTile ?? getCollisionTilePosition(player.position, map.tileSize);

const tileElevation = (map: TileMap, x: number, y: number): number | null => {
  const index = getTileIndex(map, x, y);
  if (!map.elevations || index === null) {
    return null;
  }
  return map.elevations[index] ?? null;
};

const interactionElevation = (state: GameRuntimeState): number => {
  const tile = playerTile(state.player, state.map);
  const currentTileElevation = tileElevation(state.map, tile.x, tile.y);
  if (currentTileElevation === null) {
    return state.player.currentElevation ?? 0;
  }
  return currentTileElevation !== 0 ? (state.player.currentElevation ?? 0) : 0;
};

const elevationMatches = (candidateElevation: number | undefined, elevation: number): boolean => {
  const normalized = candidateElevation ?? 0;
  return normalized === 0 || normalized === elevation;
};

const optionLabelFromId = (value: string): string =>
  value
    .replace(/^npc-/u, '')
    .replace(/^ITEM_/u, '')
    .replace(/[_-]+/gu, ' ')
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());

const pokemonLabel = (pokemon: { species: string; nickname?: string }): string =>
  pokemon.nickname ?? getSpeciesDisplayName(pokemon.species);

const bagActionLabel = (action: BagContextActionId): string => {
  switch (action) {
    case 'USE': return 'Use';
    case 'GIVE': return 'Give';
    case 'TOSS': return 'Toss';
    case 'REGISTER': return 'Register';
    case 'DESELECT': return 'Deselect';
    case 'OPEN': return 'Open';
    case 'CANCEL': return 'Cancel';
  }
};

const blockedUseReason = (itemId: string): string | undefined => {
  const definition = getItemDefinition(itemId);
  if (itemId === 'ITEM_TM_CASE' || itemId === 'ITEM_BERRY_POUCH') {
    return undefined;
  }
  switch (definition.fieldUseFunc) {
    case 'FieldUseFunc_Bike':
    case 'FieldUseFunc_TownMap':
    case 'FieldUseFunc_FameChecker':
    case 'FieldUseFunc_TeachyTv':
    case 'FieldUseFunc_PokeFlute':
    case 'FieldUseFunc_CoinCase':
    case 'FieldUseFunc_PowderJar':
    case 'FieldUseFunc_Repel':
    case 'FieldUseFunc_Mail':
    case 'FieldUseFunc_Medicine':
    case 'FieldUseFunc_Ether':
    case 'FieldUseFunc_PpUp':
    case 'FieldUseFunc_RareCandy':
    case 'FieldUseFunc_EvoItem':
    case 'FieldUseFunc_SacredAsh':
      return undefined;
    default:
      return 'Cannot use here.';
  }
};

const formatPartyMember = (member: { species: string; nickname?: string; level: number; hp: number; maxHp: number; status: string }): string =>
  `${pokemonLabel(member)} Lv.${member.level} HP ${member.hp}/${member.maxHp} Status ${member.status}`;

const formatFieldPokemon = (member: FieldPokemon): string =>
  `${pokemonLabel(member)} Lv.${member.level} HP ${member.hp}/${member.maxHp} Status ${member.status}`;

const getMenuEntryDescription = (entryId: string, label: string): string => {
  switch (entryId) {
    case 'POKEDEX': return 'Open the Pokédex.';
    case 'POKEMON': return 'Open the party list.';
    case 'BAG': return 'Open the Bag pockets and items.';
    case 'PLAYER': return 'Open the Trainer Card with badge info, money, and play time.';
    case 'SAVE': return 'Open the save confirmation flow.';
    case 'OPTION': return 'Open text speed, battle scene, and battle style choices.';
    case 'EXIT': return 'Close the START menu.';
    case 'RETIRE': return 'Open the Safari Zone retire confirmation.';
    default: return `Open or activate ${label}.`;
  }
};

const mapName = (mapId: string): string => optionLabelFromId(mapId.replace(/^MAP_/u, '').toLowerCase());

const navigationActionType = (targetId: string): string => `navigate-to-${lowerStable(targetId)}`;

const starterSpeciesFromNpc = (npc: NpcState): string | null => {
  const source = `${npc.id}\n${npc.interactScriptId ?? ''}`;
  if (/bulbasaur/iu.test(source)) return 'Bulbasaur';
  if (/squirtle/iu.test(source)) return 'Squirtle';
  if (/charmander/iu.test(source)) return 'Charmander';
  return null;
};

const isItemBallNpc = (npc: NpcState): boolean => npc.graphicsId === 'OBJ_EVENT_GFX_ITEM_BALL';

const isOakLabMap = (state: GameRuntimeState): boolean =>
  state.map.id === 'MAP_PALLET_TOWN_PROFESSOR_OAKS_LAB';

const oakLabScene = (state: GameRuntimeState): number =>
  state.scriptRuntime.vars.VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB ?? 0;

const isStarterBallNpc = (npc: NpcState): boolean =>
  starterSpeciesFromNpc(npc) !== null;

const isOakLabStarterSelectionScene = (state: GameRuntimeState): boolean =>
  isOakLabMap(state) && oakLabScene(state) === 2;

const hasFacingStarterChoice = (state: GameRuntimeState): boolean => {
  const npc = npcInFront(state);
  return npc !== null && isStarterBallNpc(npc) && isOakLabStarterSelectionScene(state);
};

const hasSeenGenericStarterBallText = (state: GameRuntimeState): boolean =>
  isOakLabMap(state)
  && oakLabScene(state) !== 2
  && /PalletTown_ProfessorOaksLab_EventScript_(Bulbasaur|Squirtle|Charmander)Ball/u.test(state.scriptRuntime.lastScriptId ?? '');

const hasSeenOakAbsentRivalText = (state: GameRuntimeState): boolean =>
  isOakLabMap(state)
  && oakLabScene(state) < 2
  && state.scriptRuntime.lastScriptId === 'PalletTown_ProfessorOaksLab_EventScript_Rival';

const promptTypeForDialogue = (state: GameRuntimeState): string | null => {
  const text = `${state.dialogue.text}\n${state.dialogue.queue.join('\n')}`;
  const scriptId = `${state.dialogue.scriptSession?.rootScriptId ?? ''}\n${state.dialogue.scriptSession?.currentLabel ?? ''}`;
  if (state.dialogue.choice?.kind === 'yesno' && /starter|bulbasaur|charmander|squirtle|ball/iu.test(scriptId)) {
    return 'starter-confirmation';
  }
  if (state.dialogue.choice?.kind === 'yesno' && /nickname|give.*name|nickname.*\?/iu.test(text)) {
    return 'nickname-confirmation';
  }
  return state.dialogue.choice ? `${state.dialogue.choice.kind}-choice` : null;
};

const dialogueChoiceLabel = (state: GameRuntimeState, rawLabel: string, index: number): string => {
  const safeLabel = safePublicText(rawLabel, `choice ${index + 1}`);
  const promptType = promptTypeForDialogue(state);
  if (promptType === 'starter-confirmation') {
    return index === 0 ? 'Yes, choose this starter' : 'No, choose a different starter';
  }
  if (promptType === 'nickname-confirmation') {
    return index === 0 ? 'Yes, enter a nickname' : 'No, keep the default name';
  }
  return `Choose ${safeLabel}`;
};

const dialogueChoiceMetadata = (state: GameRuntimeState, index: number): TextApiJsonValue => {
  const promptType = promptTypeForDialogue(state);
  return {
    promptType,
    choiceIndex: index,
    recommendedForRoute: promptType === 'starter-confirmation' && index === 0
      ? 'yes-to-confirm-starter'
      : promptType === 'nickname-confirmation' && index === 1
        ? 'no-to-skip-nickname'
        : null
  };
};

const interactionKindForNpc = (npc: NpcState, state: GameRuntimeState): string => {
  if (npc.itemId || isItemBallNpc(npc)) return 'item';
  if (starterSpeciesFromNpc(npc) && isOakLabStarterSelectionScene(state)) return 'starter-choice';
  if (npc.trainerType && npc.trainerType !== 'TRAINER_TYPE_NONE') return 'trainer-battle';
  if (/TrainerBattle|_Trainer|RivalBattle|EventScript_Rival/iu.test(npc.interactScriptId ?? '')) return 'trainer-battle';
  return 'dialogue';
};

const battleMoveCategory = (move: BattleMove): string =>
  SPECIAL_MOVE_TYPES.has(move.type) ? 'special' : 'physical';

const battleMoveMetadata = (battle: GameRuntimeState['battle'], move: BattleMove, index: number): TextApiJsonValue => {
  const opponent = battle.opponentSide.party[battle.opponentSide.activePartyIndexes[0] ?? 0] ?? battle.wildMon;
  const damage = calculateDamagePreview(battle.playerMon, opponent, move);
  const effectiveness = move.power > 0 ? calculateTypeEffectiveness(move.type, opponent.types) : 1;
  return {
    moveId: move.id,
    moveIndex: index,
    type: move.type,
    power: move.power,
    category: battleMoveCategory(move),
    accuracy: move.accuracy,
    ppRemaining: move.ppRemaining,
    pp: move.pp,
    target: move.target,
    effect: move.effect,
    opponentSpecies: opponent.species,
    opponentTypes: opponent.types,
    effectiveness,
    damagePreview: damage
  };
};

const navigationValue = (
  mapId: string,
  x: number,
  y: number,
  kind: NavigationTargetKind,
  finalFacing?: Direction
): TextApiJsonValue => ({
  mapId,
  x,
  y,
  kind,
  ...(finalFacing ? { finalFacing } : {})
});

const hasPartyMove = (runtime: ScriptRuntimeState, moveToken: string): boolean =>
  checkPartyMove(runtime, moveToken) !== getPartySizeConstant();

const bagHasItem = (runtime: ScriptRuntimeState, itemId: string): boolean =>
  Object.values(runtime.bag.pockets).some((slots) => slots.some((slot) => slot.itemId === itemId && slot.quantity > 0));

const bestRodItem = (runtime: ScriptRuntimeState): string | null => {
  for (const itemId of [...ROD_ITEMS].reverse()) {
    if (bagHasItem(runtime, itemId)) {
      return itemId;
    }
  }
  return null;
};

const conditionsMatch = (trigger: TriggerZone, runtime: ScriptRuntimeState): boolean => {
  if (trigger.conditionVar && (runtime.vars[trigger.conditionVar] ?? 0) !== trigger.conditionEquals) {
    return false;
  }
  if (trigger.once && runtime.consumedTriggerIds.has(trigger.id)) {
    return false;
  }
  return (trigger.conditions ?? []).every((condition) => {
    const varMatches = !condition.var || (() => {
      const current = runtime.vars[condition.var] ?? 0;
      const expected = condition.value ?? 0;
      switch (condition.op ?? 'eq') {
        case 'eq': return current === expected;
        case 'ne': return current !== expected;
        case 'gt': return current > expected;
        case 'gte': return current >= expected;
        case 'lt': return current < expected;
        case 'lte': return current <= expected;
      }
    })();
    const flagMatches = !condition.flag
      || runtime.flags.has(condition.flag) === (condition.flagState ?? true);
    return varMatches && flagMatches;
  });
};

const facingTrigger = (state: GameRuntimeState): TriggerZone | null => {
  const target = tileAheadOfPlayer(state.player, state.map);
  const elevation = interactionElevation(state);
  return state.map.triggers.find((trigger) =>
    trigger.activation === 'interact'
    && trigger.x === target.x
    && trigger.y === target.y
    && elevationMatches(trigger.elevation, elevation)
    && (trigger.facing === 'any' || trigger.facing === state.player.facing)
    && conditionsMatch(trigger, state.scriptRuntime)
  ) ?? null;
};

const npcTile = (npc: NpcState, map: TileMap): { readonly x: number; readonly y: number } =>
  npc.currentTile ?? getCollisionTilePosition(npc.position, map.tileSize);

const visibleNpcAtTile = (state: GameRuntimeState, x: number, y: number): NpcState | null =>
  state.npcs.find((npc) => {
    const tile = npcTile(npc, state.map);
    return tile.x === x && tile.y === y && isNpcVisible(npc, state.scriptRuntime.flags);
  }) ?? null;

const visibleNpcs = (state: GameRuntimeState): readonly NpcState[] =>
  state.npcs.filter((npc) => isNpcVisible(npc, state.scriptRuntime.flags));

const collisionObjects = (state: GameRuntimeState) => [
  ...visibleNpcs(state).map((npc) => ({
    id: npc.id,
    currentTile: npcTile(npc, state.map),
    previousTile: npc.previousTile ?? npcTile(npc, state.map),
    facing: npc.facing,
    initialTile: npc.initialTile ?? npcTile(npc, state.map),
    movementRangeX: npc.movementRangeX ?? 0,
    movementRangeY: npc.movementRangeY ?? 0,
    currentElevation: npc.currentElevation ?? 0,
    previousElevation: npc.previousElevation ?? 0,
    trackedByCamera: false,
    avatarMode: 'normal' as const,
    graphicsId: npc.graphicsId
  })),
  getPlayerRuntimeObject(state.player, state.map)
];

const movementBlockReason = (state: GameRuntimeState, direction: TileDirection): string | null => {
  const playerObject = getPlayerRuntimeObject(state.player, state.map);
  const collision = evaluateFieldCollision({
    map: state.map,
    object: playerObject,
    direction,
    objects: collisionObjects(state).filter((object) => object.id !== playerObject.id),
    loadMapById
  });
  switch (collision.result) {
    case 'none':
    case 'ledgeJump':
    case 'stopSurfing':
    case 'directionalStairWarp':
      return null;
    case 'objectEvent':
      return collision.blockingObject?.graphicsId === OBJ_EVENT_GFX_PUSHABLE_BOULDER
        ? 'A boulder blocks the way; Strength is required to push it.'
        : 'A person or object is blocking the way.';
    case 'outsideRange':
      return 'That direction is outside this object’s movement range.';
    case 'elevationMismatch':
      return 'The ledge or elevation ahead cannot be crossed from here.';
    case 'impassable':
      return 'Terrain or collision data blocks that tile.';
    default:
      return 'A field movement rule blocks that tile.';
  }
};

const canSetUpFieldMoveSurfInDirection = (
  state: GameRuntimeState,
  direction: TileDirection,
  targetBehavior: number | null
): boolean => {
  // Mirrors SetUpFieldMove_Surf plus IsPlayerFacingSurfableFishableWater in the decomp.
  if (state.player.avatarMode === 'surfing') {
    return false;
  }

  const playerObject = getPlayerRuntimeObject(state.player, state.map);
  const target = resolveStepTarget(state.map, playerTile(state.player, state.map), direction, loadMapById);
  const resolvedTargetBehavior = target
    ? MapGridGetMetatileBehaviorAt(target.map, target.tile.x, target.tile.y)
    : targetBehavior;
  if (resolvedTargetBehavior === MB_FAST_WATER) {
    return false;
  }

  const collision = evaluateFieldCollision({
    map: state.map,
    object: playerObject,
    direction,
    objects: collisionObjects(state).filter((object) => object.id !== playerObject.id),
    loadMapById
  });
  if (collision.result === 'none' || collision.result === 'ledgeJump') {
    return false;
  }

  const waterTarget = collision.target ?? target;
  return waterTarget !== null
    && interactionElevation(state) === 3
    && MetatileAtCoordsIsWaterTile(waterTarget.map, waterTarget.tile.x, waterTarget.tile.y);
};

const canSetUpFieldMoveSurf = (state: GameRuntimeState, targetBehavior: number | null): boolean =>
  canSetUpFieldMoveSurfInDirection(state, state.player.facing, targetBehavior);

const isNavigablePathCollision = (collision: FieldCollisionEvaluation): boolean =>
  collision.result === 'none' || collision.result === 'ledgeJump';

const canReachConnection = (state: GameRuntimeState, direction: TileDirection, destinationMapId: string): boolean => {
  const start = playerTile(state.player, state.map);
  const startElevation = state.player.currentElevation ?? 0;
  const queue: { readonly x: number; readonly y: number; readonly elevation: number }[] = [{ ...start, elevation: startElevation }];
  const seen = new Set<string>([`${start.x},${start.y},${startElevation}`]);
  const maxVisited = Math.max(1, state.map.width * state.map.height);
  const objects = visibleNpcs(state).map((npc) => getNpcRuntimeObject(npc, state.map));
  const playerObjectAt = (x: number, y: number, elevation: number) => ({
    ...getPlayerRuntimeObject(state.player, state.map),
    currentTile: { x, y },
    previousTile: { x, y },
    initialTile: { x, y },
    currentElevation: elevation,
    previousElevation: elevation
  });
  const evaluate = (x: number, y: number, elevation: number, stepDirection: TileDirection): FieldCollisionEvaluation | null => {
    try {
      return evaluateFieldCollision({
        map: state.map,
        object: playerObjectAt(x, y, elevation),
        direction: stepDirection,
        objects,
        loadMapById
      });
    } catch {
      return null;
    }
  };

  for (let index = 0; index < queue.length && seen.size <= maxVisited; index += 1) {
    const current = queue[index];
    const connectionCollision = evaluate(current.x, current.y, current.elevation, direction);
    if (connectionCollision?.result === 'none'
      && connectionCollision.target?.viaConnection === true
      && connectionCollision.target.map.id === destinationMapId) {
      return true;
    }

    for (const nextDirection of ['up', 'down', 'left', 'right'] as const) {
      const collision = evaluate(current.x, current.y, current.elevation, nextDirection);
      if (!collision || !isNavigablePathCollision(collision) || !collision.movementTarget || collision.movementTarget.map.id !== state.map.id) {
        continue;
      }

      const next = collision.movementTarget.tile;
      const nextElevation = MapGridGetElevationAt(collision.movementTarget.map, next.x, next.y);
      const key = `${next.x},${next.y},${nextElevation}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      queue.push({ x: next.x, y: next.y, elevation: nextElevation });
    }
  }

  return false;
};

const canReachNavigationTile = (state: GameRuntimeState, targetX: number, targetY: number): boolean => {
  const start = playerTile(state.player, state.map);
  if (start.x === targetX && start.y === targetY) {
    return true;
  }

  const startElevation = state.player.currentElevation ?? 0;
  const queue: { readonly x: number; readonly y: number; readonly elevation: number }[] = [{ ...start, elevation: startElevation }];
  const seen = new Set<string>([`${start.x},${start.y},${startElevation}`]);
  const maxVisited = Math.max(1, state.map.width * state.map.height);
  const objects = visibleNpcs(state).map((npc) => getNpcRuntimeObject(npc, state.map));
  const playerObjectAt = (x: number, y: number, elevation: number) => ({
    ...getPlayerRuntimeObject(state.player, state.map),
    currentTile: { x, y },
    previousTile: { x, y },
    initialTile: { x, y },
    currentElevation: elevation,
    previousElevation: elevation
  });
  const evaluate = (x: number, y: number, elevation: number, stepDirection: TileDirection): FieldCollisionEvaluation | null => {
    try {
      return evaluateFieldCollision({
        map: state.map,
        object: playerObjectAt(x, y, elevation),
        direction: stepDirection,
        objects,
        loadMapById
      });
    } catch {
      return null;
    }
  };

  for (let index = 0; index < queue.length && seen.size <= maxVisited; index += 1) {
    const current = queue[index];
    for (const direction of ['up', 'down', 'left', 'right'] as const) {
      const collision = evaluate(current.x, current.y, current.elevation, direction);
      if (!collision || !isNavigablePathCollision(collision) || !collision.movementTarget || collision.movementTarget.map.id !== state.map.id) {
        continue;
      }

      const next = collision.movementTarget.tile;
      const nextElevation = MapGridGetElevationAt(collision.movementTarget.map, next.x, next.y);
      const isTargetTile = next.x === targetX && next.y === targetY;
      if (!isTargetTile && findWarpAtTile(state.map, next.x, next.y, nextElevation) !== null) {
        continue;
      }
      if (isTargetTile) {
        return true;
      }

      const key = `${next.x},${next.y},${nextElevation}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      queue.push({ x: next.x, y: next.y, elevation: nextElevation });
    }
  }

  return false;
};

const connectionDisabledReason = (state: GameRuntimeState, direction: TileDirection, destinationMapId: string): string | null =>
  canReachConnection(state, direction, destinationMapId)
    ? null
    : `No reachable path to the ${DIRECTION_LABELS[TILE_TO_API_DIRECTION[direction]]} map connection from here.`;

const navigationTileDisabledReason = (state: GameRuntimeState, targetX: number, targetY: number, targetLabel: string): string | null =>
  canReachNavigationTile(state, targetX, targetY)
    ? null
    : `No reachable path to ${targetLabel} from here.`;

const alreadyAtNavigationTarget = (state: GameRuntimeState, targetX: number, targetY: number): boolean => {
  const current = playerTile(state.player, state.map);
  return current.x === targetX && current.y === targetY;
};

const adjacentStandTile = (
  state: GameRuntimeState,
  targetX: number,
  targetY: number
): { readonly x: number; readonly y: number; readonly finalFacing: Direction } | null => {
  const occupied = new Set(visibleNpcs(state).map((npc) => {
    const tile = npcTile(npc, state.map);
    return `${tile.x},${tile.y}`;
  }));
  const candidates: { readonly x: number; readonly y: number; readonly finalFacing: Direction }[] = [];
  for (const direction of ['up', 'down', 'left', 'right'] as const) {
    const vector = getDirectionVector(direction);
    const standX = targetX - vector.x;
    const standY = targetY - vector.y;
    if (getTileIndex(state.map, standX, standY) === null) {
      continue;
    }
    if (MapGridGetMetatileBehaviorAt(state.map, standX, standY) === MB_COUNTER) {
      const counterStandX = standX - vector.x;
      const counterStandY = standY - vector.y;
      if (getTileIndex(state.map, counterStandX, counterStandY) !== null
        && (state.map.collisionValues?.[counterStandY * state.map.width + counterStandX] ?? 0) === 0
        && !occupied.has(`${counterStandX},${counterStandY}`)) {
        candidates.push({ x: counterStandX, y: counterStandY, finalFacing: TILE_TO_API_DIRECTION[direction] });
      }
    }
    if ((state.map.collisionValues?.[standY * state.map.width + standX] ?? 0) === 0 && !occupied.has(`${standX},${standY}`)) {
      candidates.push({ x: standX, y: standY, finalFacing: TILE_TO_API_DIRECTION[direction] });
    }
  }
  return candidates.find((candidate) => canReachNavigationTile(state, candidate.x, candidate.y)) ?? candidates[0] ?? null;
};

const npcInFront = (state: GameRuntimeState): NpcState | null => {
  const target = tileAheadOfPlayer(state.player, state.map);
  const direct = visibleNpcAtTile(state, target.x, target.y);
  if (direct) {
    return direct;
  }
  if (MapGridGetMetatileBehaviorAt(state.map, target.x, target.y) !== MB_COUNTER) {
    return null;
  }
  const direction = facingVector(state.player.facing);
  return visibleNpcAtTile(state, target.x + direction.x, target.y + direction.y);
};

export class ActionEnumerator {
  enumerate(session: GameSession): TextApiOption[] {
    const rawState = session.getRuntimeState();
    const state = {
      ...rawState,
      map: withPokemonMansionSwitchCollision(
        withEliteFourDoorCollision(
          withSilphCoDoorCollision(
            withVermilionGymLockCollision(
              withCinnabarGymQuizDoorCollision(rawState.map, rawState.scriptRuntime),
              rawState.scriptRuntime
            ),
            rawState.scriptRuntime
          ),
          rawState.scriptRuntime
        ),
        rawState.scriptRuntime
      )
    };
    const mode = determineTextApiMode(state);
    const version = versionOf(session);

    switch (mode) {
      case 'overworld':
        return this.enumerateOverworld(state, version, mode);
      case 'dialogue':
        return this.enumerateDialogue(state, version, mode);
      case 'menu':
        return this.enumerateMenu(state, version, mode);
      case 'battle':
        return this.enumerateBattle(state, version, mode);
      case 'transition':
        return [this.waitOption(version, mode, 'Transition animation is in progress.')];
      case 'fieldAction':
        return [
          this.waitOption(version, mode, 'Let the field action continue.'),
          makeOption({
            version,
            mode,
            idParts: ['cancel'],
            label: 'Cancel field action',
            description: 'Try to stop the current field action.',
            category: 'fieldAction',
            action: { type: 'cancel' }
          })
        ];
      case 'trainerSee':
        return [this.waitOption(version, mode, 'Trainer encounter is starting.')];
      case 'script':
        return [
          this.waitOption(version, mode, 'Game input is locked by running script logic.'),
          scriptContinueOption(version, mode)
        ];
      case 'saveLoad':
        return this.enumerateSaveLoad(state, version, mode);
      case 'resolvedBattle':
        return [
          makeOption({
            version,
            mode,
            idParts: ['continue'],
            label: 'Continue',
            description: 'Leave the completed battle result and return to the game.',
            category: 'battle',
            action: { type: 'continue' }
          })
        ];
    }
  }

  private enumerateOverworld(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const movement = this.enumerateCardinalMovement(state, version, mode);

    return [
      ...movement,
      ...this.enumerateFieldInteractions(state, version, mode),
      ...this.enumerateTmhmTeaching(state, version, mode),
      ...this.enumerateScriptedRoomEntry(state, version, mode),
      ...this.enumerateSemanticNavigation(state, version, mode),
      makeOption({
        version,
        mode,
        idParts: ['interact'],
        label: 'Interact with what is ahead',
        description: 'Talk with someone or inspect the object in front of you.',
        category: 'interaction',
        action: { type: 'interact' }
      }),
      makeOption({
        version,
        mode,
        idParts: ['menu', 'open'],
        label: 'Open main menu',
        description: 'Open the game menu for party, Bag, save, and options.',
        category: 'menu',
        action: { type: 'openMenu' }
      })
    ];
  }

  private enumerateTmhmTeaching(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const runtime = state.scriptRuntime;
    return HM_TEACHING_DESCRIPTORS.flatMap((hm) => {
      if (!runtimeHasHm(runtime, hm) || partyHasMove(runtime, hm.moveId)) {
        return [];
      }

      return runtime.party
        .map((pokemon, index) => ({ pokemon, index }))
        .filter(({ pokemon }) => pokemonCanLearnHm(pokemon, hm))
        .map(({ pokemon, index }) => makeOption({
          version,
          mode,
          idParts: ['teach', hm.itemId.toLowerCase().replace(/^item_/u, ''), hm.label.toLowerCase(), `${index}`, pokemon.species],
          label: `Teach ${hm.label} to ${getSpeciesDisplayName(pokemon.species)}`,
          description: `Use ${hm.itemId} from the TM Case to teach ${hm.label} using TM/HM compatibility.`,
          category: 'fieldMove',
          action: { type: hm.actionType, target: 'party', value: index }
        }));
    });
  }

  private enumerateScriptedRoomEntry(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const room = ELITE_FOUR_ENTRY_ROOMS[state.map.id];
    const current = playerTile(state.player, state.map);
    if (!room || state.scriptRuntime.flags.has(room.defeatedFlag) || current.x !== 6 || current.y !== 12) {
      return [];
    }

    const northBlocked = movementBlockReason(state, 'up') !== null;
    if (!northBlocked) {
      return [];
    }

    return [makeOption({
      version,
      mode,
      idParts: ['navigate', 'scripted-entry', state.map.id, 'north'],
      label: `Proceed north into ${room.trainer}'s room`,
      description: `Start the scripted walk-in sequence for ${room.trainer}'s Elite Four room.`,
      category: 'navigation',
      action: { type: 'interact', target: `${state.map.id}:scripted-entry-north` }
    })];
  }

  private enumerateCardinalMovement(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    return (['north', 'south', 'west', 'east'] as const).map((direction) => {
      const tileDirection = API_TO_TILE_DIRECTION[direction];
      const blockedReason = movementBlockReason(state, tileDirection);
      const targetTile = tileAheadOfPlayerInDirection(state.player, state.map, tileDirection);
      const targetBehavior = MapGridGetMetatileBehaviorAt(state.map, targetTile.x, targetTile.y);
      const canFaceSurfableWater = blockedReason !== null
        && state.player.facing !== tileDirection
        && canSetUpFieldMoveSurfInDirection(state, tileDirection, targetBehavior);
      return makeOption({
        version,
        mode,
        idParts: ['move', direction],
        label: `Walk ${DIRECTION_LABELS[direction]}`,
        description: blockedReason && !canFaceSurfableWater
          ? `Cannot walk ${DIRECTION_LABELS[direction]}: ${blockedReason}`
          : `Face ${DIRECTION_LABELS[direction]} and try to move one step.`,
        category: 'movement',
        enabled: blockedReason === null || canFaceSurfableWater,
        disabledReason: blockedReason && !canFaceSurfableWater ? blockedReason : undefined,
        action: { type: 'move', target: direction }
      });
    });
  }

  private enumerateSemanticNavigation(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const options: TextApiOption[] = [];
    const mapType = state.map.mapType ?? '';
    const semanticScope = CITY_MAP_TYPES.has(mapType)
      ? 'city'
      : ROUTE_MAP_TYPES.has(mapType) || /^ROUTE/iu.test(state.map.id)
        ? 'route'
        : 'area';

    for (const connection of state.map.connections) {
      const targetDirection = TILE_TO_API_DIRECTION[connection.direction];
      const player = playerTile(state.player, state.map);
      const destinationX = connection.direction === 'left'
        ? 0
        : connection.direction === 'right'
          ? state.map.width - 1
          : Math.max(0, Math.min(state.map.width - 1, player.x));
      const destinationY = connection.direction === 'up'
        ? 0
        : connection.direction === 'down'
          ? state.map.height - 1
          : Math.max(0, Math.min(state.map.height - 1, player.y));
      const label = semanticScope === 'route'
        ? `Go ${DIRECTION_LABELS[targetDirection]} to ${mapName(connection.map)}`
        : `Exit ${DIRECTION_LABELS[targetDirection]} to ${mapName(connection.map)}`;
      const disabledReason = connectionDisabledReason(state, connection.direction, connection.map);
      options.push(makeOption({
        version,
        mode,
        idParts: ['navigate', 'connection', targetDirection, connection.map],
        label,
        description: disabledReason ?? `Navigate to the ${DIRECTION_LABELS[targetDirection]} map connection for ${mapName(connection.map)}.`,
        category: 'navigation',
        enabled: disabledReason === null,
        disabledReason: disabledReason ?? undefined,
        action: {
          type: navigationActionType(`connection-${targetDirection}-${connection.map}`),
          target: connection.map,
          value: navigationValue(state.map.id, destinationX, destinationY, 'connection', targetDirection)
        },
        metadata: {
          navigationKind: 'map-connection',
          sourceMapId: state.map.id,
          destinationMapId: connection.map,
          direction: targetDirection,
          playerAtMapEdge: player.x === destinationX || player.y === destinationY,
          routeHint: state.scriptRuntime.bag.pockets.keyItems.some((slot) => slot.itemId === 'ITEM_OAKS_PARCEL' && slot.quantity > 0)
            ? 'Oak parcel is in the Bag; route intent is to return to Professor Oak in Pallet Town.'
            : null
        }
      }));
    }

    for (const warp of state.map.warps) {
      const behavior = MapGridGetMetatileBehaviorAt(state.map, warp.x, warp.y);
      const destination = mapName(warp.destMap);
      const isDoor = (behavior !== null && (behavior === 0x69 || MetatileBehavior_IsWarpDoor(behavior)))
        || (warp.destMap !== state.map.id && /MART|HOUSE|CENTER|GYM|LAB|BUILDING|CAVE|FOREST|TOWER/iu.test(warp.destMap));
      if (isDoor) {
        const stand = adjacentStandTile(state, warp.x, warp.y) ?? { x: warp.x, y: warp.y + 1, finalFacing: 'north' as const };
        const disabledReason = navigationTileDisabledReason(state, stand.x, stand.y, 'the doorway');
        options.push(makeOption({
          version,
          mode,
          idParts: ['navigate', 'door', warp.destMap, `${warp.x}`, `${warp.y}`],
          label: `Enter ${destination}`,
          description: disabledReason ?? `Navigate to the doorway for ${destination} and enter it using normal movement.`,
          category: 'navigation',
          enabled: disabledReason === null,
          disabledReason: disabledReason ?? undefined,
          action: {
            type: navigationActionType(`door-${warp.destMap}-${warp.x}-${warp.y}`),
            target: warp.destMap,
            value: navigationValue(state.map.id, stand.x, stand.y, 'door', stand.finalFacing)
          }
        }));
      } else {
        const disabledReason = navigationTileDisabledReason(state, warp.x, warp.y, 'the warp point');
        options.push(makeOption({
          version,
          mode,
          idParts: ['navigate', 'warp', warp.destMap, `${warp.x}`, `${warp.y}`],
          label: `Exit to ${destination}`,
          description: disabledReason ?? `Navigate to the warp point for ${destination}.`,
          category: 'navigation',
          enabled: disabledReason === null,
          disabledReason: disabledReason ?? undefined,
          action: {
            type: navigationActionType(`warp-${warp.destMap}-${warp.x}-${warp.y}`),
            target: warp.destMap,
            value: navigationValue(state.map.id, warp.x, warp.y, 'warp')
          }
        }));
      }
    }

    for (const npc of visibleNpcs(state)) {
      const tile = npcTile(npc, state.map);
      const stand = adjacentStandTile(state, tile.x, tile.y);
      if (!stand) {
        continue;
      }
      const itemName = npc.itemId ? getItemDefinition(npc.itemId).name : null;
      const label = itemName ?? safePublicText(optionLabelFromId(npc.id), 'person');
      const alreadyThere = alreadyAtNavigationTarget(state, stand.x, stand.y);
      const starterSpecies = starterSpeciesFromNpc(npc);
      const starterNavigationDisabledReason = starterSpecies && hasFacingStarterChoice(state)
        ? 'Already facing a starter ball; choose the starter directly instead of navigating between balls.'
        : starterSpecies && hasSeenGenericStarterBallText(state)
          ? 'Starter balls only give generic text until Oak starts the choice scene; leave the lab to trigger Oak.'
          : null;
      const rivalNavigationDisabledReason = npc.id === 'LOCALID_OAKS_LAB_RIVAL' && hasSeenOakAbsentRivalText(state)
        ? "The rival already said Oak is not around; leave Oak's Lab to trigger Oak outside."
        : null;
      const disabledReason = starterNavigationDisabledReason
        ?? rivalNavigationDisabledReason
        ?? (alreadyThere
          ? `Already in position beside ${label}.`
          : navigationTileDisabledReason(state, stand.x, stand.y, label));
      const interactionKind = interactionKindForNpc(npc, state);
      options.push(makeOption({
        version,
        mode,
        idParts: ['navigate', 'npc', npc.id],
        label: `Go to ${label}`,
        description: disabledReason ?? `Navigate to reachable ground beside ${label}.`,
        category: 'navigation',
        enabled: disabledReason === null,
        disabledReason: disabledReason ?? undefined,
        action: {
          type: navigationActionType(`npc-${npc.id}`),
          target: npc.id,
          value: navigationValue(state.map.id, stand.x, stand.y, 'npc', stand.finalFacing)
        },
        metadata: {
          navigationKind: 'npc',
          interactionKind,
          scriptId: npc.interactScriptId ?? null,
          trainerType: npc.trainerType ?? null,
          alreadyInPosition: alreadyThere,
          routeHint: starterNavigationDisabledReason || rivalNavigationDisabledReason
            ? 'exit-oaks-lab-trigger-oak'
            : null
        }
      }));
    }

    for (const trigger of state.map.triggers) {
      if (trigger.activation !== 'interact' || !conditionsMatch(trigger, state.scriptRuntime)) {
        continue;
      }
      const stand = adjacentStandTile(state, trigger.x, trigger.y);
      if (!stand) {
        continue;
      }
      const isSign = /sign/iu.test(trigger.scriptId);
      const label = isSign
        ? 'sign'
        : safePublicText(optionLabelFromId(trigger.id.replace(/^.*EventScript[_-]?/iu, '')), 'interaction target');
      const alreadyThere = alreadyAtNavigationTarget(state, stand.x, stand.y);
      const disabledReason = alreadyThere
        ? `Already in position beside this ${label}.`
        : navigationTileDisabledReason(state, stand.x, stand.y, `this ${label}`);
      options.push(makeOption({
        version,
        mode,
        idParts: ['navigate', isSign ? 'sign' : 'trigger', trigger.id, `${trigger.x}`, `${trigger.y}`],
        label: `Go to ${label}`,
          description: disabledReason ?? `Navigate to reachable ground beside this ${label}.`,
        category: 'navigation',
        enabled: disabledReason === null,
        disabledReason: disabledReason ?? undefined,
        action: {
          type: navigationActionType(`sign-${trigger.id}-${trigger.x}-${trigger.y}`),
          target: trigger.id,
          value: navigationValue(state.map.id, stand.x, stand.y, 'sign', stand.finalFacing)
        }
      }));
    }

    const facingWarp = findWarpAtTile(state.map, tileAheadOfPlayer(state.player, state.map).x, tileAheadOfPlayer(state.player, state.map).y, state.player.currentElevation ?? 0);
    if (facingWarp) {
      options.push(makeOption({
        version,
        mode,
        idParts: ['navigate', 'facing-door', facingWarp.destMap],
        label: `Enter ${mapName(facingWarp.destMap)}`,
        description: `Enter the doorway ahead to ${mapName(facingWarp.destMap)}.`,
        category: 'navigation',
        action: {
          type: navigationActionType(`facing-door-${facingWarp.destMap}`),
          target: facingWarp.destMap,
          value: navigationValue(state.map.id, playerTile(state.player, state.map).x, playerTile(state.player, state.map).y, 'door', TILE_TO_API_DIRECTION[state.player.facing])
        }
      }));
    }

    return options;
  }

  private enumerateFieldInteractions(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const options: TextApiOption[] = [];
    const targetTile = tileAheadOfPlayer(state.player, state.map);
    const targetBehavior = MapGridGetMetatileBehaviorAt(state.map, targetTile.x, targetTile.y);
    const trigger = facingTrigger(state);
    const npc = npcInFront(state);

    if (npc) {
      const itemName = npc.itemId ? getItemDefinition(npc.itemId).name : null;
      const starterSpecies = starterSpeciesFromNpc(npc);
      if (starterSpecies && isOakLabStarterSelectionScene(state)) {
        options.push(makeOption({
          version,
          mode,
          idParts: ['choose-starter', npc.id, starterSpecies],
          label: `Choose ${starterSpecies}`,
          description: `Inspect the ${starterSpecies} starter ball in front of you.`,
          category: 'interaction',
          action: { type: 'choose-starter', target: npc.id, value: starterSpecies },
          metadata: {
            interactionKind: 'starter-choice',
            starterSpecies,
            promptTypeAfterAction: 'starter-confirmation',
            starterSequenceComplete: state.scriptRuntime.flags.has('FLAG_SYS_POKEMON_GET')
          }
        }));
      } else if (starterSpecies && isItemBallNpc(npc)) {
        const disabledReason = hasSeenGenericStarterBallText(state)
          ? 'Already saw that the starter balls only contain generic text before Oak starts the choice scene; leave the lab to trigger Oak.'
          : undefined;
        options.push(makeOption({
          version,
          mode,
          idParts: ['inspect-starter-ball', npc.id],
          label: `Inspect ${starterSpecies} ball`,
          description: disabledReason ?? 'Inspect this starter ball. It will not start starter selection until Oak begins the choice scene.',
          category: 'interaction',
          enabled: disabledReason === undefined,
          disabledReason,
          action: { type: 'inspect-object', target: npc.id },
          metadata: {
            interactionKind: 'dialogue',
            starterSpecies,
            promptTypeAfterAction: null,
            routeHint: disabledReason ? 'exit-oaks-lab-trigger-oak' : null
          }
        }));
      } else if (npc.itemId) {
        options.push(makeOption({
          version,
          mode,
          idParts: ['pickup-item', npc.id, npc.itemId],
          label: `Pick up ${itemName ?? 'item'}`,
          description: `Collect the item ball in front of you${itemName ? ` containing ${itemName}` : ''}.`,
          category: 'interaction',
          action: { type: 'pick-up-item', target: npc.id, value: npc.itemId },
          metadata: { interactionKind: 'item', itemId: npc.itemId }
        }));
      } else if (isItemBallNpc(npc)) {
        options.push(makeOption({
          version,
          mode,
          idParts: ['inspect-item-ball', npc.id],
          label: 'Inspect item ball',
          description: 'Inspect the item ball in front of you.',
          category: 'interaction',
          action: { type: 'inspect-object', target: npc.id },
          metadata: { interactionKind: 'item' }
        }));
      } else {
        const interactionKind = interactionKindForNpc(npc, state);
        const disabledReason = npc.id === 'LOCALID_OAKS_LAB_RIVAL' && hasSeenOakAbsentRivalText(state)
          ? "The rival already said Oak is not around; leave Oak's Lab to trigger Oak outside."
          : undefined;
        options.push(makeOption({
          version,
          mode,
          idParts: ['talk-to', npc.id],
          label: `Talk to ${safePublicText(optionLabelFromId(npc.id), 'person')}`,
          description: disabledReason ?? 'Face this nearby person and start their interaction.',
          category: 'interaction',
          enabled: disabledReason === undefined,
          disabledReason,
          action: { type: `talk-to-${npc.id}`, target: npc.id },
          metadata: {
            interactionKind,
            scriptId: npc.interactScriptId ?? null,
            trainerType: npc.trainerType ?? null,
            routeHint: disabledReason ? 'exit-oaks-lab-trigger-oak' : null
          }
        }));
      }
    }

    const isSign = SIGN_BEHAVIORS.has(targetBehavior ?? -1)
      || (trigger !== null && /sign|indigo/iu.test(trigger.scriptId));
    if (isSign) {
      options.push(makeOption({
        version,
        mode,
        idParts: ['read-sign'],
        label: 'Read sign',
        description: 'Read the signpost or sign in front of you.',
        category: 'interaction',
        action: { type: 'read-sign' },
        metadata: { interactionKind: 'sign' }
      }));
    }

    const isInspectableObject = !isSign && (OBJECT_BEHAVIORS.has(targetBehavior ?? -1) || trigger !== null);
    if (isInspectableObject) {
      options.push(makeOption({
        version,
        mode,
        idParts: ['inspect-object'],
        label: 'Inspect object',
        description: 'Inspect the object or fixture in front of you.',
        category: 'interaction',
        action: { type: 'inspect-object' },
        metadata: { interactionKind: 'object' }
      }));
    }

    const currentTile = playerTile(state.player, state.map);
    const hiddenItem = (state.map.hiddenItems ?? []).find((item) =>
      item.x === currentTile.x
      && item.y === currentTile.y
      && elevationMatches(item.elevation, state.player.currentElevation ?? 0)
      && !state.scriptRuntime.flags.has(item.flag)
    );
    if (hiddenItem) {
      options.push(makeOption({
        version,
        mode,
        idParts: ['hidden-item', hiddenItem.flag],
        label: 'Inspect hidden spot',
        description: 'Search this exact tile for a hidden item that has not been collected.',
        category: 'interaction',
        action: { type: 'inspect-object', target: 'hiddenItem', value: hiddenItem.flag }
      }));
    }

    options.push(...this.enumerateFieldMoves(state, version, mode, targetBehavior, npc));
    return options;
  }

  private enumerateFieldMoves(
    state: GameRuntimeState,
    version: number,
    mode: TextApiMode,
    targetBehavior: number | null,
    npc: NpcState | null
  ): TextApiOption[] {
    const options: TextApiOption[] = [];
    const runtime = state.scriptRuntime;
    const facingCutTree = npc?.graphicsId === OBJ_EVENT_GFX_CUT_TREE;
    if (facingCutTree) {
      const hasCut = hasPartyMove(runtime, 'MOVE_CUT');
      const hasBadge = runtime.flags.has('FLAG_BADGE02_GET');
      options.push(makeOption({
        version,
        mode,
        idParts: ['use-cut'],
        label: 'Use Cut',
        description: 'Cut down the tree in front of you.',
        category: 'fieldMove',
        enabled: hasCut && hasBadge,
        disabledReason: !hasCut
          ? 'HM01 Cut is required: no Pokémon in your party knows Cut.'
          : !hasBadge
            ? 'HM01 Cut also requires the Cascade Badge.'
            : undefined,
        action: { type: 'use-cut' }
      }));
    }

    const facingBoulder = npc?.graphicsId === OBJ_EVENT_GFX_PUSHABLE_BOULDER;
    if (facingBoulder) {
      const hasStrength = hasPartyMove(runtime, 'MOVE_STRENGTH');
      const hasBadge = runtime.flags.has('FLAG_BADGE04_GET');
      options.push(makeOption({
        version,
        mode,
        idParts: ['use-strength'],
        label: 'Use Strength',
        description: 'Prepare to push the boulder in front of you.',
        category: 'fieldMove',
        enabled: hasStrength && hasBadge,
        disabledReason: !hasStrength
          ? 'HM04 Strength is required: no Pokémon in your party knows Strength.'
          : !hasBadge
            ? 'HM04 Strength also requires the Rainbow Badge.'
            : undefined,
        action: { type: 'use-strength' }
      }));
    }

    const facingBreakableRock = npc?.graphicsId === OBJ_EVENT_GFX_ROCK_SMASH_ROCK;
    if (facingBreakableRock) {
      const hasRockSmash = hasPartyMove(runtime, 'MOVE_ROCK_SMASH');
      const hasBadge = runtime.flags.has('FLAG_BADGE06_GET');
      options.push(makeOption({
        version,
        mode,
        idParts: ['use-rock-smash'],
        label: 'Use Rock Smash',
        description: 'Break the cracked rock in front of you.',
        category: 'fieldMove',
        enabled: hasRockSmash && hasBadge,
        disabledReason: !hasRockSmash
          ? 'HM06 Rock Smash is required: no Pokémon in your party knows Rock Smash.'
          : !hasBadge
            ? 'HM06 Rock Smash also requires the Marsh Badge.'
            : undefined,
        action: { type: 'use-rock-smash' }
      }));
    }

    const currentTile = playerTile(state.player, state.map);
    const strandedOnSurfableWater = state.player.avatarMode !== 'surfing'
      && MetatileAtCoordsIsWaterTile(state.map, currentTile.x, currentTile.y);
    if (canSetUpFieldMoveSurf(state, targetBehavior) || strandedOnSurfableWater) {
      const hasSurf = hasPartyMove(runtime, 'MOVE_SURF');
      const hasBadge = runtime.flags.has('FLAG_BADGE05_GET');
      options.push(makeOption({
        version,
        mode,
        idParts: ['use-surf'],
        label: 'Use Surf',
        description: strandedOnSurfableWater
          ? 'Resume surfing while standing on surfable water.'
          : 'Ask a Pokémon to carry you over the water ahead.',
        category: 'fieldMove',
        enabled: hasSurf && hasBadge,
        disabledReason: !hasSurf
          ? 'HM03 Surf is required: no Pokémon in your party knows Surf.'
          : !hasBadge
            ? 'HM03 Surf also requires the Soul Badge.'
            : undefined,
        action: { type: 'use-surf' }
      }));
    }

    if (MetatileBehavior_IsWaterfall(targetBehavior)) {
      const hasWaterfall = hasPartyMove(runtime, 'MOVE_WATERFALL');
      const hasBadge = runtime.flags.has('FLAG_BADGE07_GET');
      const positioned = state.player.avatarMode === 'surfing' && state.player.facing === 'up';
      options.push(makeOption({
        version,
        mode,
        idParts: ['use-waterfall'],
        label: 'Use Waterfall',
        description: 'Ask a Pokémon to climb the waterfall ahead.',
        category: 'fieldMove',
        enabled: hasWaterfall && hasBadge && positioned,
        disabledReason: !hasWaterfall
          ? 'HM07 Waterfall is required: no Pokémon in your party knows Waterfall.'
          : !hasBadge
            ? 'HM07 Waterfall also requires the Volcano Badge.'
            : !positioned
              ? 'Waterfall can only be used while surfing north into a waterfall.'
              : undefined,
        action: { type: 'use-waterfall' }
      }));
    }

    if (bagHasItem(runtime, 'ITEM_ESCAPE_ROPE') || state.map.allowEscaping === true) {
      const hasEscapeRope = bagHasItem(runtime, 'ITEM_ESCAPE_ROPE');
      const canEscape = state.map.allowEscaping === true;
      const hasEscapeWarp = runtime.escapeWarp !== null;
      options.push(makeOption({
        version,
        mode,
        idParts: ['use-escape-rope'],
        label: 'Use ESCAPE ROPE',
        description: 'Use an ESCAPE ROPE to return to the saved dungeon entrance.',
        category: 'fieldMove',
        enabled: hasEscapeRope && canEscape && hasEscapeWarp,
        disabledReason: !hasEscapeRope
          ? 'An ESCAPE ROPE item is required.'
          : !canEscape
            ? "OAK: There's a time and place for everything! But not now."
            : !hasEscapeWarp
              ? 'No escape warp has been recorded for this dungeon.'
              : undefined,
        action: { type: 'use-escape-rope' }
      }));
    }

    if (canFish(state.player, state.map) || WATER_BEHAVIORS.has(targetBehavior ?? -1)) {
      const rodItem = bestRodItem(runtime);
      const rodName = rodItem ? getItemDefinition(rodItem).name : 'Fishing rod';
      options.push(makeOption({
        version,
        mode,
        idParts: ['fish', rodItem ?? 'no-rod'],
        label: rodItem ? `Fish with ${rodName}` : 'Fish',
        description: 'Use a fishing rod on the water ahead.',
        category: 'fieldMove',
        enabled: rodItem !== null,
        disabledReason: rodItem === null ? 'A fishing rod item is required: no Old Rod, Good Rod, or Super Rod is in the Bag.' : undefined,
        action: { type: 'fish', value: rodItem ?? null }
      }));
    }

    return options;
  }

  private enumerateDialogue(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    if (state.dialogue.shop) {
      return this.enumerateShop(state, version, mode);
    }

    const choice = state.dialogue.choice;
    if (choice && choice.options.length > 0) {
      const options = choice.options.map((rawLabel, index) => {
        const safeLabel = safePublicText(rawLabel, `choice ${index + 1}`);
        return makeOption({
          version,
          mode,
          idParts: ['dialogue-choice', `${index}`, safeLabel],
          label: dialogueChoiceLabel(state, rawLabel, index),
          description: `Choose ${choice.kind} option ${index + 1}.`,
          category: 'dialogue',
          action: { type: `dialogue-choice-${index}`, target: 'dialogue', value: index },
          metadata: dialogueChoiceMetadata(state, index)
        });
      });

      if (!choice.ignoreCancel) {
        options.push(makeOption({
          version,
          mode,
            idParts: ['dialogue-cancel'],
            label: 'Cancel dialogue choice',
            description: 'Leave this choice without choosing one listed answer.',
            category: 'dialogue',
            action: { type: 'dialogue-cancel', target: 'dialogue' },
            metadata: { promptType: promptTypeForDialogue(state), choiceIndex: choice.cancelValue }
          }));
      }

      return options;
    }

    const options = [
      makeOption({
        version,
        mode,
        idParts: ['continue'],
        label: 'Continue dialogue',
        description: 'Advance to the next line or close this message.',
        category: 'dialogue',
        action: { type: 'dialogue-continue', target: 'dialogue' }
      })
    ];
    return options;
  }

  private enumerateMenu(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const panel = state.startMenu.panel;
    if (!panel) {
      return [
        ...state.startMenu.options.map((entry, index) => {
          const safeLabel = safePublicText(entry.label, `menu item ${index + 1}`);
          return makeOption({
            version,
            mode,
            idParts: ['main-menu', entry.id],
            label: safeLabel,
            description: getMenuEntryDescription(entry.id, safeLabel),
            category: 'menu',
            action: { type: 'choose', target: 'menu', value: index }
          });
        }),
        makeOption({
          version,
          mode,
          idParts: ['menu', 'back'],
          label: 'Close menu',
          description: 'Return to the field.',
          category: 'menu',
          action: { type: 'back', target: 'menu' }
        })
      ];
    }

    if (panel.kind === 'save') {
      return this.enumerateSaveLoad(state, version, 'saveLoad');
    }

    if (panel.kind === 'bag') {
      return this.enumerateBag(state, version, mode);
    }

    if (panel.kind === 'party') {
      return this.enumerateParty(panel, version, mode);
    }

    if (panel.kind === 'options') {
      return this.enumerateOptions(panel, version, mode);
    }

    if (panel.kind === 'summary') {
      return [
        ...panel.rows.map((rawRow, index) => makeOption({
          version,
          mode,
          idParts: ['trainer-card', `${index}`],
          label: safePublicText(rawRow, `trainer card row ${index + 1}`),
          description: panel.pageIndex === 0
            ? 'Trainer Card front with money, badge count, play time, and save data.'
            : 'Trainer Card profile page.',
          category: 'trainerCard',
          action: { type: 'wait' }
        })),
        makeOption({
          version,
          mode,
          idParts: ['trainer-card', 'flip'],
          label: panel.pageIndex === 0 ? 'View Trainer Card back' : 'View Trainer Card front',
          description: 'Switch between Trainer Card badge/money/play-time information and the profile side.',
          category: 'trainerCard',
          action: { type: 'choose', target: 'panel', value: 0 }
        }),
        makeOption({
          version,
          mode,
          idParts: ['panel', panel.kind, 'back'],
          label: 'Go back',
          description: 'Return to the START menu.',
          category: 'menu',
          action: { type: 'back', target: 'panel' }
        })
      ];
    }

    if ('active' in state.scriptRuntime.pcStorage && state.scriptRuntime.pcStorage.active === true) {
      return this.enumeratePcStorage(state, version, mode);
    }

    const rows = 'rows' in panel ? indexedRows(panel.rows) : [];
    const rowOptions = rows.map((rawRow, index) => {
      const safeLabel = safePublicText(rawRow, `menu row ${index + 1}`);
      return makeOption({
        version,
        mode,
        idParts: ['panel', panel.kind, `${index}`],
        label: `Choose ${safeLabel}`,
        description: `Choose row ${index + 1} in ${safePublicText(panel.title, 'this panel')}.`,
        category: 'menu',
        action: { type: 'choose', target: 'panel', value: index }
      });
    });

    return [
      ...rowOptions,
      makeOption({
        version,
        mode,
        idParts: ['panel', panel.kind, 'back'],
        label: 'Go back',
        description: 'Return to the previous menu.',
        category: 'menu',
        action: { type: 'back', target: 'panel' }
      })
    ];
  }

  private enumerateBag(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const bag = state.scriptRuntime.bag;
    const panel = state.startMenu.panel?.kind === 'bag' ? state.startMenu.panel : null;
    if (!panel) return [];

    if (panel.message) {
      return [makeOption({
        version,
        mode,
        idParts: ['bag', 'message', 'continue'],
        label: 'Continue bag message',
        description: panel.message.text,
        category: 'bagMessage',
        action: { type: 'continue', target: 'bagMessage' }
      })];
    }

    if (panel.confirmationPrompt) {
      const item = getItemDefinition(panel.confirmationPrompt.itemId).name;
      return ['Yes', 'No'].map((label, index) => makeOption({
        version,
        mode,
        idParts: ['bag', 'toss', 'confirm', label],
        label: `${label}, ${index === 0 ? 'toss' : 'keep'} ${item}`,
        description: `Confirm whether to toss ${panel.confirmationPrompt?.quantity ?? 1} ${item}.`,
        category: 'bagConfirm',
        action: { type: 'choose', target: 'bagConfirm', value: index }
      }));
    }

    if (panel.quantityPrompt) {
      const item = getItemDefinition(panel.quantityPrompt.itemId).name;
      return [makeOption({
        version,
        mode,
        idParts: ['bag', 'toss', 'quantity', item],
        label: `Toss ${panel.quantityPrompt.quantity} ${item}`,
        description: `Confirm the selected toss quantity. Maximum available: ${panel.quantityPrompt.maxQuantity}.`,
        category: 'bagQuantity',
        action: { type: 'confirm', target: 'bagQuantity' }
      })];
    }

    if (panel.contextMenu) {
      return panel.contextMenu.actions.map((action, index) => {
        const item = getItemDefinition(panel.contextMenu?.itemId ?? '').name;
        const disabledReason = action === 'USE' ? blockedUseReason(panel.contextMenu?.itemId ?? '') : undefined;
        return makeOption({
          version,
          mode,
          idParts: ['bag', 'action', action, panel.contextMenu?.itemId ?? `${index}`],
          label: `${bagActionLabel(action)} ${item}`,
          description: `${bagActionLabel(action)} ${item} from the ${getBagPocketLabel(bag.selectedPocket)} pocket.`,
          category: 'bagAction',
          enabled: disabledReason === undefined,
          disabledReason,
          action: { type: 'choose', target: 'bagContext', value: index }
        });
      });
    }

    const pockets = BAG_POCKET_ORDER.map((pocket, index) => makeOption({
      version,
      mode,
      idParts: ['bag', 'pocket', pocket],
      label: `${getBagPocketLabel(pocket)} pocket`,
      description: `${getBagPocketLabel(pocket)} contains ${Math.max(0, getBagListEntries(bag, pocket).length - 1)} entries.${pocket === bag.selectedPocket ? ' This is the current pocket.' : ''}`,
      category: 'bagPocket',
      action: { type: 'bagPocket', target: 'bagPocket', value: index }
    }));

    const items = getBagVisibleRows(bag).map((entry) => makeOption({
      version,
      mode,
      idParts: ['bag', 'item', `${entry.absoluteIndex}`, entry.itemId ?? 'close'],
      label: entry.isExit ? 'Close Bag' : `${entry.label}${entry.quantity === null ? '' : ` x${entry.quantity}`}${entry.isRegistered ? ' (registered)' : ''}`,
      description: entry.isExit
        ? 'Close the Bag and return to the START menu.'
        : `${entry.label} in ${getBagPocketLabel(bag.selectedPocket)}. Quantity: ${entry.quantity ?? 1}. ${getItemDefinition(entry.itemId ?? '').description}`,
      category: entry.isExit ? 'menu' : 'bagItem',
      action: { type: 'choose', target: 'bagItem', value: entry.absoluteIndex }
    }));

    return [
      ...pockets,
      ...items,
      makeOption({
        version,
        mode,
        idParts: ['panel', 'bag', 'back'],
        label: 'Go back',
        description: 'Return to the START menu.',
        category: 'menu',
        action: { type: 'back', target: 'panel' }
      })
    ];
  }

  private enumerateParty(panel: Extract<GameRuntimeState['startMenu']['panel'], { kind: 'party' }>, version: number, mode: TextApiMode): TextApiOption[] {
    if (panel.mode === 'actions') {
      const member = panel.members[panel.selectedIndex];
      return panel.actionRows.map((action, index) => makeOption({
        version,
        mode,
        idParts: ['party', 'action', `${index}`, action],
        label: `${optionLabelFromId(action)}${member ? ` ${pokemonLabel(member)}` : ''}`,
        description: `${optionLabelFromId(action)} for ${member ? formatPartyMember(member) : 'the selected party slot'}.`,
        category: 'partyAction',
        action: { type: 'choose', target: 'partyAction', value: index }
      }));
    }

    if (panel.mode === 'summary') {
      return [
        ...panel.summaryLines.map((line, index) => makeOption({
          version,
          mode,
          idParts: ['party', 'summary', `${index}`],
          label: safePublicText(line, `summary line ${index + 1}`),
          description: `Party summary page ${panel.summaryPage + 1}.`,
          category: 'partySummary',
          action: { type: 'wait' }
        })),
        makeOption({
          version,
          mode,
          idParts: ['party', 'summary', 'back'],
          label: 'Close Pokémon summary',
          description: 'Return to party actions.',
          category: 'partySummary',
          action: { type: 'back', target: 'panel' }
        })
      ];
    }

    const category = panel.mode === 'switch' ? 'partySwitch' : 'party';
    return [
      ...panel.rows.map((row, index) => {
        const member = panel.members[index];
        return makeOption({
          version,
          mode,
          idParts: ['party', panel.mode, `${index}`, member?.species ?? 'empty'],
          label: member ? formatPartyMember(member) : safePublicText(row, `party slot ${index + 1}`),
          description: member
            ? `${formatPartyMember(member)}. Actions include Summary, Switch, Item, and Move when available.`
            : 'Empty party slot.',
          category,
          enabled: member !== undefined,
          disabledReason: member === undefined ? 'There is no Pokémon in this party slot.' : undefined,
          action: { type: 'choose', target: 'panel', value: index }
        });
      }),
      makeOption({
        version,
        mode,
        idParts: ['panel', 'party', 'back'],
        label: 'Go back',
        description: 'Return to the START menu.',
        category: 'menu',
        action: { type: 'back', target: 'panel' }
      })
    ];
  }

  private enumerateOptions(panel: Extract<GameRuntimeState['startMenu']['panel'], { kind: 'options' }>, version: number, mode: TextApiMode): TextApiOption[] {
    return [
      ...panel.rows.map((row, index) => {
        const setting = panel.settingOrder[index] ?? `${index}`;
        const label = OPTION_SETTING_LABELS[setting] ?? safePublicText(row, `option ${index + 1}`);
        return makeOption({
          version,
          mode,
          idParts: ['options', setting],
          label: `${label}: ${safePublicText(row, label)}`,
          description: `Adjust ${label}. Current value: ${safePublicText(row, label)}.`,
          category: 'options',
          action: { type: 'optionAdjust', target: 'panel', value: index }
        });
      }),
      makeOption({
        version,
        mode,
        idParts: ['options', 'back'],
        label: 'Close options',
        description: 'Save options and return to the START menu.',
        category: 'menu',
        action: { type: 'back', target: 'panel' }
      })
    ];
  }

  private enumeratePcStorage(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const pc = state.scriptRuntime.pcStorage;
    const currentBoxName = pc.boxNames[pc.currentBox] ?? `BOX ${pc.currentBox + 1}`;
    return [
      ...pc.boxNames.map((boxName, index) => makeOption({
        version,
        mode,
        idParts: ['pc', 'box', `${index}`],
        label: `${boxName}${index === pc.currentBox ? ' (current)' : ''}`,
        description: `${boxName} has ${pc.boxes[index]?.length ?? 0} stored Pokémon.`,
        category: 'pcBox',
        action: { type: 'choose', target: 'pcBox', value: index }
      })),
      ...(pc.boxes[pc.currentBox] ?? []).map((pokemon, index) => makeOption({
        version,
        mode,
        idParts: ['pc', 'pokemon', `${index}`, pokemon.species],
        label: formatFieldPokemon(pokemon),
        description: `${formatFieldPokemon(pokemon)} stored in ${currentBoxName}.`,
        category: 'pcPokemon',
        action: { type: 'choose', target: 'pcPokemon', value: index }
      })),
      ...PC_ACTION_ORDER.map((action, index) => makeOption({
        version,
        mode,
        idParts: ['pc', 'action', action],
        label: getPcActionLabel(action),
        description: `${getPcActionLabel(action)} using ${currentBoxName}.`,
        category: 'pcAction',
        action: { type: 'choose', target: 'pcAction', value: index }
      }))
    ];
  }

  private enumerateShop(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const shop = state.dialogue.shop;
    if (!shop) return [];
    const money = getMoney(state.scriptRuntime);
    if (shop.mode === 'mainMenu') {
      return ['BUY', 'SELL', 'SEE YA!'].map((label, index) => makeOption({
        version,
        mode,
        idParts: ['shop', 'main', label],
        label: label === 'SEE YA!' ? 'Leave shop' : `${label} items`,
        description: `${shop.prompt} Player money: ¥${money}.`,
        category: 'shop',
        action: { type: 'choose', target: 'shop', value: index }
      }));
    }
    if (shop.mode === 'buyList') {
      return [
        ...shop.items.map((itemId, index) => {
          const definition = getItemDefinition(itemId);
          const enabled = money >= definition.price;
          return makeOption({
            version,
            mode,
            idParts: ['shop', 'buy', `${index}`, itemId],
            label: `Buy ${definition.name} - ¥${definition.price}`,
            description: `${definition.description} Player money: ¥${money}.`,
            category: 'shopItem',
            enabled,
            disabledReason: enabled ? undefined : 'Not enough money.',
            action: { type: 'choose', target: 'shop', value: index }
          });
        }),
        makeOption({
          version,
          mode,
          idParts: ['shop', 'buy', 'cancel'],
          label: 'Stop buying',
          description: 'Return to the shop main menu.',
          category: 'shop',
          action: { type: 'cancel', target: 'shop' }
        })
      ];
    }
    if (shop.mode === 'buyQuantity') {
      const item = shop.currentItemId ? getItemDefinition(shop.currentItemId).name : 'item';
      return [makeOption({
        version,
        mode,
        idParts: ['shop', 'quantity', item],
        label: `Buy ${shop.quantity} ${item}`,
        description: `Confirm quantity ${shop.quantity} of maximum ${shop.maxQuantity}. Player money: ¥${money}.`,
        category: 'shopQuantity',
        action: { type: 'confirm', target: 'shop' }
      })];
    }
    if (shop.mode === 'sellList') {
      return getBagVisibleRows(state.scriptRuntime.bag).map((entry, index) => {
          if (!entry.itemId) {
            return makeOption({
              version,
              mode,
              idParts: ['shop', 'sell', 'cancel'],
              label: 'Stop selling',
              description: 'Return to the shop main menu.',
              category: 'shop',
              action: { type: 'cancel', target: 'shop' }
            });
          }
          const definition = getItemDefinition(entry.itemId);
          const salePrice = Math.floor(definition.price / 2);
          const enabled = definition.price > 0;
          return makeOption({
            version,
            mode,
            idParts: ['shop', 'sell', `${index}`, entry.itemId],
            label: `Sell ${entry.label} - ¥${salePrice}`,
            description: `${entry.label} in ${getBagPocketLabel(state.scriptRuntime.bag.selectedPocket)}. Quantity: ${entry.quantity ?? 1}.`,
            category: 'shopItem',
            enabled,
            disabledReason: enabled ? undefined : 'The shop will not buy this item.',
            action: { type: 'choose', target: 'bagItem', value: index }
          });
        });
    }
    if (shop.mode === 'sellQuantity') {
      const item = shop.currentItemId ? getItemDefinition(shop.currentItemId).name : 'item';
      return [makeOption({
        version,
        mode,
        idParts: ['shop', 'sell-quantity', item],
        label: `Sell ${shop.quantity} ${item}`,
        description: `Confirm quantity ${shop.quantity} of maximum ${shop.maxQuantity}. Player money: ¥${money}.`,
        category: 'shopQuantity',
        action: { type: 'confirm', target: 'shop' }
      })];
    }
    if (shop.mode === 'buyConfirm' || shop.mode === 'sellConfirm') {
      return ['Yes', 'No'].map((label, index) => makeOption({
        version,
        mode,
        idParts: ['shop', 'confirm', label],
        label: `${label}, ${index === 0 ? 'confirm' : 'cancel'} transaction`,
        description: shop.prompt,
        category: 'shopConfirm',
        action: { type: 'choose', target: 'shop', value: index }
      }));
    }
    return [makeOption({
      version,
      mode,
      idParts: ['shop', 'message', 'continue'],
      label: 'Continue shop message',
      description: shop.prompt || 'Continue the shop flow.',
      category: 'shopMessage',
      action: { type: 'continue', target: 'shop' }
    })];
  }

  private enumerateBattle(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const battle = state.battle;

    if (battle.phase === 'intro') {
      return [makeOption({
        version,
        mode,
        idParts: ['intro', 'continue'],
        label: 'Continue battle intro',
        description: 'Advance the battle intro until the next battle decision is available.',
        category: 'battleMessage',
        action: { type: 'battleContinue', target: 'battleIntro' }
      })];
    }

    if (battle.phase === 'script') {
      const pending = battle.queuedMessages.length + battle.vm.pendingMessages.length;
      return [makeOption({
        version,
        mode,
        idParts: ['message', 'continue'],
        label: pending > 0 ? 'Continue battle message' : 'Continue battle script',
        description: pending > 0
          ? 'Acknowledge the pending battle message and continue battle flow.'
          : 'Let the pending battle script advance to the next decision.',
        category: 'battleMessage',
        action: { type: 'battleContinue', target: 'battleMessage' }
      })];
    }

    if (battle.phase === 'resolved') {
      const result = battle.postResult;
      const resultParts = [
        result.outcome !== 'none' ? `Outcome: ${result.outcome}.` : 'Battle has ended.',
        result.levelUps.length > 0 ? `Level ups: ${result.levelUps.map((entry) => `${entry.species} to ${entry.level}`).join(', ')}.` : '',
        result.pendingMoveLearns.length > 0 ? `Moves to learn: ${result.pendingMoveLearns.map((entry) => `${entry.species} can learn ${entry.moveName}`).join(', ')}.` : '',
        result.caughtPokemon ? `Caught ${result.caughtPokemon.species}.` : '',
        result.payDayTotal > 0 ? `Pay Day total: ¥${result.payDayTotal}.` : ''
      ].filter(Boolean).join(' ');
      return [makeOption({
        version,
        mode,
        idParts: ['aftermath', 'continue'],
        label: 'Continue after battle',
        description: resultParts,
        category: 'battleAftermath',
        action: { type: 'battleContinue', target: 'battleAftermath' }
      })];
    }

    if (battle.phase === 'shiftPrompt') {
      const opponent = battle.pendingOpponentPartyIndex !== null
        ? battle.opponentSide.party[battle.pendingOpponentPartyIndex]
        : null;
      return [
        makeOption({
          version,
          mode,
          idParts: ['shift', 'yes'],
          label: 'Switch Pokémon before opponent sends out',
          description: opponent
            ? `Choose a replacement before the opponent sends out ${opponent.species}.`
            : 'Choose a replacement before the opponent sends out the next Pokémon.',
          category: 'battleShiftPrompt',
          action: { type: 'battleShift', target: 'shiftPrompt', value: 0 }
        }),
        makeOption({
          version,
          mode,
          idParts: ['shift', 'no'],
          label: 'Keep current Pokémon in battle',
          description: opponent
            ? `Do not switch before the opponent sends out ${opponent.species}.`
            : 'Do not switch before the opponent sends out the next Pokémon.',
          category: 'battleShiftPrompt',
          action: { type: 'battleShift', target: 'shiftPrompt', value: 1 }
        })
      ];
    }

    if (battle.phase === 'moveSelect') {
      const moveOptions = battle.moves.map((move, index) => {
        const disabledReason = moveDisabledReason(battle, move);
        return makeOption({
          version,
          mode,
          idParts: ['move', `${index}`, move.id],
          label: `Use ${move.name}`,
          description: `${move.name}. Type: ${formatPokemonType(move.type)}. Power: ${move.power}. Category: ${battleMoveCategory(move)}. Effectiveness: ${move.power > 0 ? calculateTypeEffectiveness(move.type, (battle.opponentSide.party[battle.opponentSide.activePartyIndexes[0] ?? 0] ?? battle.wildMon).types) : 1}x. PP: ${move.ppRemaining}/${move.pp}.`,
          category: 'battleMove',
          enabled: disabledReason === undefined,
          disabledReason,
          action: { type: 'battleMove', target: 'battleMove', value: index },
          metadata: battleMoveMetadata(battle, move, index)
        });
      });
      if (moveOptions.length > 0 && moveOptions.every((option) => !option.enabled)) {
        return [makeOption({
          version,
          mode,
          idParts: ['move', 'struggle'],
          label: 'Use Struggle',
          description: 'No selectable moves remain; use Struggle.',
          category: 'battleMove',
          action: { type: 'battleMove', target: 'battleMove', value: battle.selectedMoveIndex }
        })];
      }
      return moveOptions;
    }

    if (battle.phase === 'bagSelect') {
      return [
        ...getBattleBagChoices(battle, state.scriptRuntime.bag)
          .filter((choice) => isBattleLegalChoice(battle, choice))
          .map((choice, index) => makeOption({
            version,
            mode,
            idParts: ['bag', `${index}`, choice.itemId ?? choice.label],
            label: `Use ${choice.label}`,
            description: battleItemDescription(choice),
            category: 'battleBag',
            action: { type: 'battleBagItem', target: 'battleBag', value: choice.itemId ?? index }
          })),
        makeOption({
          version,
          mode,
          idParts: ['bag', 'cancel'],
          label: 'Close battle Bag',
          description: 'Return to the battle command choices without using an item.',
          category: 'battleBag',
          action: { type: 'battleCancel', target: 'battleBag' }
        })
      ];
    }

    if (battle.phase === 'itemTargetSelect') {
      return [
        ...battle.party.map((pokemon, index) => {
          const disabledReason = itemTargetDisabledReason(battle, pokemon);
          return makeOption({
            version,
            mode,
            idParts: ['item-target', `${index}`, pokemon.species],
            label: `Use on ${pokemon.species}`,
            description: `${pokemon.species}, level ${pokemon.level}, HP ${pokemon.hp}/${pokemon.maxHp}.`,
            category: 'battleItemTarget',
            enabled: disabledReason === undefined,
            disabledReason,
            action: { type: 'battleItemTarget', target: 'battleItemTarget', value: index }
          });
        }),
        makeOption({
          version,
          mode,
          idParts: ['item-target', 'cancel'],
          label: 'Cancel item target',
          description: 'Return to the battle Bag without using the item.',
          category: 'battleItemTarget',
          action: { type: 'battleCancel', target: 'battleItemTarget' }
        })
      ];
    }

    if (battle.phase === 'partySelect') {
      const forcedReplacement = battle.playerMon.hp <= 0;
      const partyOptions = battle.party.map((pokemon, index) => {
        const disabledReason = partyDisabledReason(battle, pokemon, index);
        const active = activePartyIndexes(battle).has(index);
        return makeOption({
          version,
          mode,
          idParts: ['party', `${index}`, pokemon.species],
          label: active ? `Review active ${pokemon.species}` : `Switch to ${pokemon.species}`,
          description: `${pokemon.species}, level ${pokemon.level}, HP ${pokemon.hp}/${pokemon.maxHp}.${forcedReplacement ? ' A replacement is required because the active Pokémon fainted.' : ''}`,
          category: forcedReplacement ? 'battleReplacement' : 'battleParty',
          enabled: disabledReason === undefined || active,
          disabledReason: active ? undefined : disabledReason,
          action: { type: active ? 'battleViewParty' : 'battlePartySwitch', target: 'battleParty', value: index }
        });
      });
      if (!forcedReplacement) {
        partyOptions.push(makeOption({
          version,
          mode,
          idParts: ['party', 'cancel'],
          label: 'Cancel party selection',
          description: 'Return to battle commands.',
          category: 'battleParty',
          action: { type: 'battleCancel', target: 'battleParty' }
        }));
      }
      return partyOptions;
    }

    const inCommandPhase = battle.phase === 'command';
    const commands = battle.commands.length > 0 ? battle.commands : (['fight', 'bag', 'pokemon', 'run'] as BattleCommand[]);
    return commands.map((command, index) => {
      let enabled = inCommandPhase;
      let disabledReason = inCommandPhase ? undefined : 'Battle commands are unavailable while the battle is resolving.';
      if (enabled && command === 'bag' && !getBattleBagChoices(battle, state.scriptRuntime.bag).some((choice) => isBattleLegalChoice(battle, choice))) {
        enabled = false;
        disabledReason = 'No battle-usable items are available.';
      }
      const party = battle.party ?? battle.playerSide.party ?? [];
      if (enabled && command === 'pokemon' && party.filter((pokemon) => pokemon.hp > 0).length <= 1) {
        enabled = false;
        disabledReason = 'No other able Pokémon can switch in.';
      }
      if (enabled && command === 'run' && isTrainerBattle(battle)) {
        enabled = false;
        disabledReason = 'Cannot run from trainer battles.';
      }
      if (enabled && command === 'safariBall' && battle.safariBalls <= 0) {
        enabled = false;
        disabledReason = 'No Safari Balls remain.';
      }

      return makeOption({
        version,
        mode,
        idParts: [`${index}`, battleCommandActionType(command)],
        label: commandLabel(command),
        description: commandDescription(command),
        category: isSafariBattle(battle) ? 'battleSafariCommand' : 'battleCommand',
        enabled,
        disabledReason,
        action: { type: battleCommandActionType(command), target: 'battleCommand', value: index }
      });
    });
  }

  private enumerateSaveLoad(state: GameRuntimeState, version: number, mode: TextApiMode): TextApiOption[] {
    const panel = state.startMenu.panel?.kind === 'save' ? state.startMenu.panel : null;
    const resultStage = panel?.stage === 'result';
    if (resultStage) {
      return [
        makeOption({
          version,
          mode,
          idParts: ['save', 'continue'],
          label: 'Continue',
          description: 'Close the save result message.',
          category: 'saveLoad',
          action: { type: 'continue', target: 'saveLoad' }
        })
      ];
    }

    return [
      makeOption({
        version,
        mode,
        idParts: ['save', 'confirm'],
        label: 'Confirm save',
        description: 'Confirm the current save prompt.',
        category: 'saveLoad',
        action: { type: 'confirm', target: 'saveLoad' }
      }),
      makeOption({
        version,
        mode,
        idParts: ['save', 'cancel'],
        label: 'Cancel save',
        description: 'Leave the save prompt without saving.',
        category: 'saveLoad',
        action: { type: 'cancel', target: 'saveLoad' }
      })
    ];
  }

  private waitOption(version: number, mode: TextApiMode, description: string): TextApiOption {
    return makeOption({
      version,
      mode,
      idParts: ['wait'],
      label: 'Wait',
      description,
      category: 'system',
      action: { type: 'wait' }
    });
  }
}
