import { describe, expect, it } from 'vitest';
import type { AudioAdapter, InputAdapter, RenderAdapter, StorageAdapter } from '../src/api/adapters';
import { GameSession, type RenderFrameState } from '../src/core/gameSession';
import { createBattlePokemonFromSpecies } from '../src/game/battle';
import type { InputSnapshot } from '../src/input/inputState';

const neutralInput = (): InputSnapshot => ({
  up: false,
  down: false,
  left: false,
  right: false,
  upPressed: false,
  downPressed: false,
  leftPressed: false,
  rightPressed: false,
  run: false,
  interact: false,
  interactPressed: false,
  start: false,
  startPressed: false,
  cancel: false,
  cancelPressed: false,
  select: false,
  selectPressed: false
});

class MemoryStorageAdapter implements StorageAdapter {
  private readonly values = new Map<string, string>();

  load(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  save(key: string, value: string): void {
    this.values.set(key, value);
  }

  remove(key: string): void {
    this.values.delete(key);
  }
}

class NoopAudioAdapter implements AudioAdapter {
  consume(_events: readonly unknown[]): void {
    return;
  }

  reset(): void {
    return;
  }
}

class NoopInputAdapter implements InputAdapter {
  readSnapshot(): InputSnapshot {
    return neutralInput();
  }
}

class NoopRenderAdapter implements RenderAdapter<RenderFrameState> {
  resize(_width: number, _height: number): void {
    return;
  }

  render(_frameState: RenderFrameState): void {
    return;
  }
}

const createHeadlessSession = (): GameSession => new GameSession({
  storage: new MemoryStorageAdapter(),
  audio: new NoopAudioAdapter(),
  input: new NoopInputAdapter(),
  render: new NoopRenderAdapter()
});

describe('GameSession', () => {
  it('constructs without DOM or canvas adapters', () => {
    const session = createHeadlessSession();
    const state = session.getRuntimeState();

    expect(state.map.id).toBeTruthy();
    expect(state.player.position.x).toEqual(expect.any(Number));
    expect(state.dialogue.active).toBe(false);

    session.cleanup();
  });

  it('steps with neutral input', () => {
    const session = createHeadlessSession();
    const before = session.getRuntimeState();

    session.step(neutralInput());

    const after = session.getRuntimeState();
    expect(after.map.id).toBe(before.map.id);
    expect(after.player.position).toEqual(before.player.position);
    expect(after.scriptRuntime.playTime.vblanks).toBeGreaterThanOrEqual(before.scriptRuntime.playTime.vblanks);

    session.cleanup();
  });

  it('syncs finished battle party rewards before resetting idle battle state', () => {
    const session = createHeadlessSession();
    const state = session.getRuntimeState();
    const rewarded = createBattlePokemonFromSpecies('BULBASAUR', 5);
    rewarded.expProgress = 0.42;
    rewarded.hp = rewarded.maxHp;

    state.battle.active = false;
    state.battle.phase = 'resolved';
    state.battle.playerSide.party = [rewarded];
    state.battle.playerSide.activePartyIndexes = [0];
    state.battle.postResult.outcome = 'won';

    session.step(neutralInput());

    expect(state.scriptRuntime.party[0]?.species).toBe('BULBASAUR');
    expect(state.scriptRuntime.party[0]?.expProgress).toBeCloseTo(0.42);

    session.cleanup();
  });

  it('returns stable runtime and renderable state views', () => {
    const session = createHeadlessSession();
    session.stepFrames([neutralInput()], 2);

    const runtime = session.getRuntimeState();
    const renderable = session.getRenderableState();

    expect(renderable.map).toBe(runtime.map);
    expect(renderable.player).toBe(runtime.player);
    expect(renderable.overlays.runtime).toBe(runtime.scriptRuntime);
    expect(renderable.overlays.startMenu).toBe(runtime.startMenu);
    expect(renderable.visibleNpcs.length).toBeLessThanOrEqual(runtime.npcs.length);

    session.cleanup();
  });

  it('runs destination transition scripts after text API warp replacement', () => {
    const session = createHeadlessSession();
    const exported = session.exportSaveBlob();
    const snapshot = structuredClone((exported.data as { payload: unknown }).payload) as {
      mapId: string;
      player: { x: number; y: number; facing: 'up' | 'down' | 'left' | 'right' };
      runtime: { flags: string[]; vars: Record<string, number> };
    };
    snapshot.mapId = 'MAP_POKEMON_MANSION_1F';
    snapshot.player.x = 7 * 16;
    snapshot.player.y = 33 * 16;
    snapshot.player.facing = 'left';
    snapshot.runtime.flags = [
      ...new Set([...snapshot.runtime.flags, 'FLAG_HIDE_POKEMON_MANSION_B1F_SECRET_KEY'])
    ];
    delete snapshot.runtime.vars.VAR_TEMP_1;

    session.importSaveBlob({
      ...exported,
      data: snapshot as never,
      checksum: ''
    });

    expect(session.applyTextApiWarpTransitionAt(7, 33)).toBe(true);

    const state = session.getRuntimeState();
    expect(state.map.id).toBe('MAP_CINNABAR_ISLAND');
    expect(state.scriptRuntime.vars.VAR_TEMP_1).toBe(1);
    expect(state.scriptRuntime.flags.has('FLAG_WORLD_MAP_CINNABAR_ISLAND')).toBe(true);

    session.cleanup();
  });

  it('runs destination transition scripts after text API connection replacement', () => {
    const session = createHeadlessSession();
    const exported = session.exportSaveBlob();
    const snapshot = structuredClone((exported.data as { payload: unknown }).payload) as {
      mapId: string;
      player: { x: number; y: number; facing: 'up' | 'down' | 'left' | 'right' };
      runtime: { flags: string[]; vars: Record<string, number> };
    };
    snapshot.mapId = 'MAP_ROUTE1';
    snapshot.player.x = 12 * 16;
    snapshot.player.y = 0;
    snapshot.player.facing = 'up';
    snapshot.runtime.flags = [
      ...new Set([
        ...snapshot.runtime.flags,
        'FLAG_BADGE02_GET',
        'FLAG_BADGE03_GET',
        'FLAG_BADGE04_GET',
        'FLAG_BADGE05_GET',
        'FLAG_BADGE06_GET',
        'FLAG_BADGE07_GET'
      ])
    ];
    delete snapshot.runtime.vars.VAR_MAP_SCENE_VIRIDIAN_CITY_GYM_DOOR;

    session.importSaveBlob({
      ...exported,
      data: snapshot as never,
      checksum: ''
    });

    expect(session.applyTextApiConnectionTransition('up')).toBe(true);

    const state = session.getRuntimeState();
    expect(state.map.id).toBe('MAP_VIRIDIAN_CITY');
    expect(state.scriptRuntime.vars.VAR_MAP_SCENE_VIRIDIAN_CITY_GYM_DOOR).toBe(1);
    expect(state.scriptRuntime.flags.has('FLAG_WORLD_MAP_VIRIDIAN_CITY')).toBe(true);

    session.cleanup();
  });
});
