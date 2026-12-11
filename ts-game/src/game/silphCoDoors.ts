import type { ScriptRuntimeState } from './scripts';
import type { TileMap } from '../world/tileMap';

const SILPH_CO_DOOR_FLAGS_BY_INDEX: Record<number, string> = {
  1: 'FLAG_SILPH_2F_DOOR_1',
  2: 'FLAG_SILPH_2F_DOOR_2',
  3: 'FLAG_SILPH_3F_DOOR_1',
  4: 'FLAG_SILPH_3F_DOOR_2',
  5: 'FLAG_SILPH_4F_DOOR_1',
  6: 'FLAG_SILPH_4F_DOOR_2',
  7: 'FLAG_SILPH_5F_DOOR_1',
  8: 'FLAG_SILPH_5F_DOOR_2',
  9: 'FLAG_SILPH_5F_DOOR_3',
  10: 'FLAG_SILPH_6F_DOOR',
  11: 'FLAG_SILPH_7F_DOOR_1',
  12: 'FLAG_SILPH_7F_DOOR_2',
  13: 'FLAG_SILPH_7F_DOOR_3',
  14: 'FLAG_SILPH_8F_DOOR',
  15: 'FLAG_SILPH_9F_DOOR_1',
  16: 'FLAG_SILPH_9F_DOOR_2',
  17: 'FLAG_SILPH_9F_DOOR_3',
  18: 'FLAG_SILPH_9F_DOOR_4',
  19: 'FLAG_SILPH_10F_DOOR',
  20: 'FLAG_SILPH_11F_DOOR'
};

const SILPH_CO_OPEN_DOOR_TILES: Record<string, Record<string, Array<readonly [number, number]>>> = {
  MAP_SILPH_CO_3F: {
    FLAG_SILPH_3F_DOOR_1: [[9, 12], [10, 12], [9, 13], [10, 13]],
    FLAG_SILPH_3F_DOOR_2: [[20, 12], [21, 12], [20, 13], [21, 13]]
  },
  MAP_SILPH_CO_7F: {
    FLAG_SILPH_7F_DOOR_1: [[11, 8], [12, 8], [11, 9], [12, 9], [12, 10]],
    FLAG_SILPH_7F_DOOR_2: [[24, 7], [25, 7], [24, 8], [25, 8], [25, 9]],
    FLAG_SILPH_7F_DOOR_3: [[25, 13], [26, 13], [25, 14], [26, 14], [26, 15]]
  },
  MAP_SILPH_CO_11F: {
    FLAG_SILPH_11F_DOOR: [[5, 16], [6, 16], [5, 17], [6, 17], [6, 18]]
  }
};

export const getSilphCoDoorFlagByIndex = (doorIndex: number): string | null =>
  SILPH_CO_DOOR_FLAGS_BY_INDEX[doorIndex] ?? null;

const openCollisionTile = (map: TileMap, collisionValues: number[] | undefined, walkable: boolean[], x: number, y: number): void => {
  const index = y * map.width + x;
  if (index < 0 || index >= walkable.length) return;
  walkable[index] = true;
  if (collisionValues) collisionValues[index] = 0;
};

export const withSilphCoDoorCollision = (map: TileMap, runtime: ScriptRuntimeState): TileMap => {
  const doorTiles = SILPH_CO_OPEN_DOOR_TILES[map.id];
  if (!doorTiles) return map;

  const openTiles = Object.entries(doorTiles)
    .filter(([flag]) => runtime.flags.has(flag))
    .flatMap(([, tiles]) => tiles);
  if (openTiles.length === 0) return map;

  const collisionValues = map.collisionValues ? [...map.collisionValues] : undefined;
  const walkable = [...map.walkable];
  for (const [x, y] of openTiles) {
    openCollisionTile(map, collisionValues, walkable, x, y);
  }
  return { ...map, collisionValues, walkable };
};
