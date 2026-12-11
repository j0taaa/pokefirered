import type { ScriptRuntimeState } from './scripts';
import type { TileMap } from '../world/tileMap';

const SWITCH_FLAG = 'FLAG_POKEMON_MANSION_SWITCH_STATE';

const SWITCH_OPEN_TILES: Record<string, Array<readonly [number, number]>> = {
  MAP_POKEMON_MANSION_1F: [
    [22, 10], [23, 10], [24, 10],
    [22, 11], [23, 11], [24, 11],
    [27, 25], [28, 25], [29, 25],
    [27, 26], [28, 26], [29, 26],
    [32, 25], [33, 25], [34, 25],
    [32, 26], [33, 26], [34, 26]
  ],
  MAP_POKEMON_MANSION_2F: [
    [24, 14], [25, 14], [26, 14],
    [24, 15], [25, 15], [26, 15],
    [10, 30], [10, 31], [10, 32]
  ],
  MAP_POKEMON_MANSION_3F: [
    [17, 11], [18, 11], [19, 11],
    [17, 12], [18, 12], [19, 12]
  ],
  MAP_POKEMON_MANSION_B1F: [
    [12, 10], [12, 11], [12, 12],
    [20, 22], [21, 22], [22, 22],
    [20, 23], [21, 23], [22, 23]
  ]
};

const SWITCH_CLOSED_TILES: Record<string, Array<readonly [number, number]>> = {
  MAP_POKEMON_MANSION_1F: [
    [31, 18], [32, 18], [33, 18],
    [31, 19], [32, 19], [33, 19]
  ],
  MAP_POKEMON_MANSION_2F: [
    [10, 28], [10, 29],
    [12, 4], [12, 5], [12, 6], [12, 7], [12, 8]
  ],
  MAP_POKEMON_MANSION_3F: [
    [21, 4], [21, 5], [21, 6], [21, 7], [21, 8]
  ],
  MAP_POKEMON_MANSION_B1F: [
    [33, 20], [34, 20], [35, 20],
    [33, 21], [34, 21], [35, 21],
    [16, 26], [16, 27], [16, 28], [16, 29], [16, 30]
  ]
};

const setCollisionTile = (
  map: TileMap,
  collisionValues: number[] | undefined,
  elevations: number[] | undefined,
  walkable: boolean[],
  x: number,
  y: number,
  collision: number
): void => {
  const index = y * map.width + x;
  if (index < 0 || index >= walkable.length) return;
  walkable[index] = collision === 0;
  if (collisionValues) collisionValues[index] = collision;
  if (elevations) elevations[index] = collision === 0 ? 3 : 0;
};

export const withPokemonMansionSwitchCollision = (map: TileMap, runtime: ScriptRuntimeState): TileMap => {
  if (!runtime.flags.has(SWITCH_FLAG)) return map;
  const openTiles = SWITCH_OPEN_TILES[map.id] ?? [];
  const closedTiles = SWITCH_CLOSED_TILES[map.id] ?? [];
  if (openTiles.length === 0 && closedTiles.length === 0) return map;

  const collisionValues = map.collisionValues ? [...map.collisionValues] : undefined;
  const elevations = map.elevations ? [...map.elevations] : undefined;
  const walkable = [...map.walkable];
  for (const [x, y] of openTiles) {
    setCollisionTile(map, collisionValues, elevations, walkable, x, y, 0);
  }
  for (const [x, y] of closedTiles) {
    setCollisionTile(map, collisionValues, elevations, walkable, x, y, 1);
  }
  return { ...map, collisionValues, elevations, walkable };
};
