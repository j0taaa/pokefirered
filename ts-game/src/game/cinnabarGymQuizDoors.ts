import type { ScriptRuntimeState } from './scripts';
import type { TileMap } from '../world/tileMap';

const QUIZ_DOOR_OPEN_TILES: Record<string, Array<readonly [number, number]>> = {
  FLAG_CINNABAR_GYM_QUIZ_1: [[26, 8], [27, 8], [26, 9], [27, 9], [26, 10], [27, 10], [28, 10]],
  FLAG_CINNABAR_GYM_QUIZ_2: [[17, 8], [18, 8], [17, 9], [18, 9], [17, 10], [18, 10], [19, 10]],
  FLAG_CINNABAR_GYM_QUIZ_3: [[17, 15], [18, 15], [17, 16], [18, 16], [17, 17], [18, 17], [19, 17]],
  FLAG_CINNABAR_GYM_QUIZ_4: [[11, 22], [11, 23]],
  FLAG_CINNABAR_GYM_QUIZ_5: [[5, 16], [6, 16], [5, 17], [6, 17], [5, 18], [6, 18], [7, 18]],
  FLAG_CINNABAR_GYM_QUIZ_6: [[5, 8], [6, 8], [5, 9], [6, 9], [5, 10], [6, 10], [7, 10]]
};

const openCollisionTile = (
  map: TileMap,
  collisionValues: number[] | undefined,
  elevations: number[] | undefined,
  walkable: boolean[],
  x: number,
  y: number
): void => {
  const index = y * map.width + x;
  if (index < 0 || index >= walkable.length) return;
  walkable[index] = true;
  if (collisionValues) collisionValues[index] = 0;
  if (elevations) elevations[index] = Math.max(elevations[index] ?? 0, 3);
};

export const withCinnabarGymQuizDoorCollision = (map: TileMap, runtime: ScriptRuntimeState): TileMap => {
  if (map.id !== 'MAP_CINNABAR_ISLAND_GYM') {
    return map;
  }

  const openTiles = Object.entries(QUIZ_DOOR_OPEN_TILES)
    .filter(([flag]) => runtime.flags.has(flag) || runtime.flags.has('FLAG_DEFEATED_BLAINE'))
    .flatMap(([, tiles]) => tiles);
  if (openTiles.length === 0) {
    return map;
  }

  const collisionValues = map.collisionValues ? [...map.collisionValues] : undefined;
  const elevations = map.elevations ? [...map.elevations] : undefined;
  const walkable = [...map.walkable];
  for (const [x, y] of openTiles) {
    openCollisionTile(map, collisionValues, elevations, walkable, x, y);
  }
  return { ...map, collisionValues, elevations, walkable };
};
