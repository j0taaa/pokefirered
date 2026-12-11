import { describe, expect, it } from 'vitest';
import { ActionEnumerator } from '../src/api/actionEnumerator';
import { ActionExecutor } from '../src/api/actionExecutor';
import { SessionManager } from '../src/api/sessionManager';
import type { TextApiMode, TextApiOption } from '../src/api/textApiTypes';
import type { GameRuntimeState, GameSession } from '../src/core/gameSession';
import { createMapNpcs } from '../src/game/npc';
import { loadPalletTownProfessorOaksLabMap } from '../src/world/mapSource';

const RAW_CONTROL_PATTERN = /(^|[^a-z0-9])((?:press|tap|hold)\s+(?:a|b|start|select|up|down|left|right)|use\s+(?:the\s+)?(?:a|b|start|select|up|down|left|right)\s+(?:button|key)|(?:a|b|start|select|up|down|left|right)\s+(?:button|key)|button)(?=$|[^a-z0-9])/iu;

const createSession = () => {
  const manager = new SessionManager({ createId: () => `action-test-${Math.random().toString(16).slice(2)}` });
  const session = manager.createSession();
  (session.gameSession as typeof session.gameSession & { version: number }).version = session.version;
  return { manager, session };
};

const withState = (base: GameRuntimeState, override: Partial<GameRuntimeState>): GameRuntimeState => ({ ...base, ...override });

const fakeSessionForState = (state: GameRuntimeState, version = 7): GameSession => ({
  version,
  step: () => undefined,
  stepFrames: () => undefined,
  getRuntimeState: () => state,
  getRenderableState: () => { throw new Error('not needed'); },
  exportSaveBlob: () => { throw new Error('not needed'); },
  importSaveBlob: () => undefined,
  cleanup: () => undefined
} as unknown as GameSession);

const optionStrings = (option: TextApiOption): string[] => {
  const strings: string[] = [option.id, option.label, option.description, option.category, option.action.type];
  if (option.disabledReason) {
    strings.push(option.disabledReason);
  }
  if (option.action.target) {
    strings.push(option.action.target);
  }
  if (typeof option.action.value === 'string') {
    strings.push(option.action.value);
  }
  return strings;
};

describe('Text API semantic actions', () => {
  it('executes a valid semantic action and advances the version', () => {
    const { manager, session } = createSession();
    const enumerator = new ActionEnumerator();
    const executor = new ActionExecutor();
    const action = enumerator.enumerate(session.gameSession).find((option) => option.enabled);

    expect(action).toBeDefined();
    const result = executor.execute(session.gameSession, action!.id, session.version);

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.newVersion).toBe(session.version + 1);
    expect(result.body.snapshot.version).toBe(session.version + 1);

    manager.deleteSession(session.id);
  });

  it('rejects stale actions without advancing the version', () => {
    const { manager, session } = createSession();
    const action = new ActionEnumerator().enumerate(session.gameSession)[0];

    const result = new ActionExecutor().execute(session.gameSession, action.id, session.version - 1);

    expect(result.status).toBe(409);
    expect(result.body.success).toBe(false);
    expect(result.body.newVersion).toBe(session.version);
    expect(result.body.error).toEqual(expect.objectContaining({ code: 'stale_action' }));

    manager.deleteSession(session.id);
  });

  it('rejects action identifiers that are not in the current snapshot', () => {
    const { manager, session } = createSession();

    const result = new ActionExecutor().execute(session.gameSession, 'v1:overworld:missing', session.version);

    expect(result.status).toBe(400);
    expect(result.body.success).toBe(false);
    expect(result.body.error).toEqual(expect.objectContaining({ code: 'invalid_action' }));

    manager.deleteSession(session.id);
  });

  it('rejects disabled actions with a clear semantic reason', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const battleState = withState(base, {
      battle: {
        ...base.battle,
        active: true,
        phase: 'command',
        mode: 'trainer',
        battleTypeFlags: ['trainer'],
        commands: ['fight', 'bag', 'pokemon', 'run']
      }
    });
    const fakeSession = fakeSessionForState(battleState, 9);
    const flee = new ActionEnumerator().enumerate(fakeSession).find((option) => option.action.type === 'flee');

    expect(flee).toEqual(expect.objectContaining({ enabled: false, disabledReason: expect.stringContaining('trainer battle') }));
    const result = new ActionExecutor().execute(fakeSession, flee!.id, 9);

    expect(result.status).toBe(400);
    expect(result.body.error).toEqual(expect.objectContaining({ code: 'disabled_action', message: expect.stringContaining('trainer battle') }));

    manager.deleteSession(session.id);
  });

  it('advances wait actions by a semantic chunk of frames', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const scriptState = withState(base, {
      dialogue: {
        ...base.dialogue,
        scriptSession: { id: 'test-script' } as unknown as typeof base.dialogue.scriptSession
      }
    });
    let waitedFrames = 0;
    const fakeSession = {
      ...fakeSessionForState(scriptState, 12),
      stepFrames: (_inputs: unknown[], frameCount: number) => { waitedFrames += frameCount; }
    } as unknown as GameSession;
    const wait = new ActionEnumerator().enumerate(fakeSession).find((option) => option.action.type === 'wait');

    expect(wait).toBeDefined();
    const result = new ActionExecutor().execute(fakeSession, wait!.id, 12);

    expect(result.status).toBe(200);
    expect(waitedFrames).toBe(30);

    manager.deleteSession(session.id);
  });

  it('advances dialogue continuation by a semantic chunk of frames', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const dialogueState = withState(base, {
      dialogue: {
        ...base.dialogue,
        active: true,
        text: 'Long dialogue line.',
        queue: ['Long dialogue line.'],
        queueIndex: 0
      }
    });
    let continuedFrames = 0;
    const fakeSession = {
      ...fakeSessionForState(dialogueState, 13),
      stepFrames: (_inputs: unknown[], frameCount: number) => { continuedFrames += frameCount; }
    } as unknown as GameSession;
    const continueDialogue = new ActionEnumerator().enumerate(fakeSession).find((option) => option.action.type === 'dialogue-continue');

    expect(continueDialogue).toBeDefined();
    const result = new ActionExecutor().execute(fakeSession, continueDialogue!.id, 13);

    expect(result.status).toBe(200);
    expect(continuedFrames).toBe(30);

    manager.deleteSession(session.id);
  });

  it('only exposes dialogue continuation while a field script is showing active dialogue', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const dialogueState = withState(base, {
      dialogue: {
        ...base.dialogue,
        active: true,
        text: 'The ceremony continues.',
        queue: ['The ceremony continues.'],
        queueIndex: 0,
        scriptSession: { id: 'pokemon-league-hall-of-fame' } as unknown as typeof base.dialogue.scriptSession
      }
    });
    const options = new ActionEnumerator().enumerate(fakeSessionForState(dialogueState, 16));

    expect(options).toEqual([
      expect.objectContaining({
        id: 'v16:dialogue:continue',
        label: 'Continue dialogue',
        category: 'dialogue',
        action: expect.objectContaining({ type: 'dialogue-continue', target: 'dialogue' })
      })
    ]);

    manager.deleteSession(session.id);
  });

  it('adds prompt metadata and contextual labels to starter and nickname confirmations', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const starterState = withState(base, {
      dialogue: {
        ...base.dialogue,
        active: true,
        text: 'So! You want the grass POKéMON, BULBASAUR?',
        queue: ['So! You want the grass POKéMON, BULBASAUR?'],
        queueIndex: 0,
        choice: { kind: 'yesno', options: ['YES', 'NO'], selectedIndex: 0, columns: 1, tilemapLeft: 0, tilemapTop: 0, cancelValue: 0, ignoreCancel: false, wrapAround: false },
        scriptSession: { rootScriptId: 'PalletTown_ProfessorOaksLab_EventScript_BulbasaurBall', currentLabel: 'PalletTown_ProfessorOaksLab_EventScript_BulbasaurBall' } as unknown as typeof base.dialogue.scriptSession
      }
    });
    const starterOptions = new ActionEnumerator().enumerate(fakeSessionForState(starterState, 17));

    expect(starterOptions[0]).toEqual(expect.objectContaining({
      label: 'Yes, choose this starter',
      metadata: expect.objectContaining({ promptType: 'starter-confirmation', recommendedForRoute: 'yes-to-confirm-starter' })
    }));

    const nicknameState = withState(base, {
      dialogue: {
        ...base.dialogue,
        active: true,
        text: 'Would you like to give a nickname to this CHARMANDER?',
        queue: ['Would you like to give a nickname to this CHARMANDER?'],
        queueIndex: 0,
        choice: { kind: 'yesno', options: ['YES', 'NO'], selectedIndex: 0, columns: 1, tilemapLeft: 0, tilemapTop: 0, cancelValue: 0, ignoreCancel: false, wrapAround: false }
      }
    });
    const nicknameOptions = new ActionEnumerator().enumerate(fakeSessionForState(nicknameState, 18));

    expect(nicknameOptions[1]).toEqual(expect.objectContaining({
      label: 'No, keep the default name',
      metadata: expect.objectContaining({ promptType: 'nickname-confirmation', recommendedForRoute: 'no-to-skip-nickname' })
    }));

    manager.deleteSession(session.id);
  });

  it('prioritizes choosing a starter over navigating to the same starter ball', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const map = loadPalletTownProfessorOaksLabMap();
    const runtime = {
      ...base.scriptRuntime,
      vars: {
        ...base.scriptRuntime.vars,
        VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB: 2
      },
      flags: new Set([...base.scriptRuntime.flags].filter((flag) => flag !== 'FLAG_HIDE_BULBASAUR_BALL'))
    };
    const starterState = withState(base, {
      map,
      npcs: createMapNpcs(map),
      player: {
        ...base.player,
        position: { x: 8 * map.tileSize, y: 5 * map.tileSize },
        currentTile: { x: 8, y: 5 },
        previousTile: { x: 8, y: 5 },
        facing: 'up',
        moving: false
      },
      scriptRuntime: runtime
    });
    let interacted = false;
    const fakeSession = {
      ...fakeSessionForState(starterState, 14),
      step: () => { interacted = true; }
    } as unknown as GameSession;
    const options = new ActionEnumerator().enumerate(fakeSession);
    const bulbasaurOptions = options.filter((option) => /bulbasaur/iu.test(`${option.label}\n${option.description}\n${option.action.target ?? ''}`));

    expect(bulbasaurOptions[0]).toEqual(expect.objectContaining({
      label: 'Choose Bulbasaur',
      category: 'interaction',
      action: expect.objectContaining({ type: 'choose-starter', target: 'LOCALID_BULBASAUR_BALL' })
    }));
    const starterNavigation = options.filter((option) =>
      option.category === 'navigation' && /LOCALID_(BULBASAUR|SQUIRTLE|CHARMANDER)_BALL/u.test(`${option.action.target ?? ''}`)
    );
    expect(starterNavigation.some((option) => option.enabled)).toBe(false);

    const result = new ActionExecutor().execute(fakeSession, bulbasaurOptions[0]!.id, 14);
    expect(result.status).toBe(200);
    expect(interacted).toBe(true);

    const beforeStarterScene = withState(starterState, {
      scriptRuntime: {
        ...runtime,
        vars: {
          ...runtime.vars,
          VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB: 1
        }
      }
    });
    const beforeSceneOptions = new ActionEnumerator().enumerate(fakeSessionForState(beforeStarterScene, 15));
    expect(beforeSceneOptions.some((option) => option.action.type === 'choose-starter')).toBe(false);

    manager.deleteSession(session.id);
  });

  it('disables repeated non-progress Oak Lab starter ball and rival interactions', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const map = loadPalletTownProfessorOaksLabMap();
    const npcs = createMapNpcs(map);
    const genericStarterState = withState(base, {
      map,
      npcs,
      player: {
        ...base.player,
        position: { x: 8 * map.tileSize, y: 5 * map.tileSize },
        currentTile: { x: 8, y: 5 },
        previousTile: { x: 8, y: 5 },
        facing: 'up',
        moving: false
      },
      scriptRuntime: {
        ...base.scriptRuntime,
        lastScriptId: 'PalletTown_ProfessorOaksLab_EventScript_BulbasaurBall',
        vars: {
          ...base.scriptRuntime.vars,
          VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB: 0
        }
      }
    });
    const genericOptions = new ActionEnumerator().enumerate(fakeSessionForState(genericStarterState, 19));
    const inspectStarter = genericOptions.find((option) => option.action.target === 'LOCALID_BULBASAUR_BALL' && option.category === 'interaction');

    expect(inspectStarter).toEqual(expect.objectContaining({
      enabled: false,
      disabledReason: expect.stringContaining('Already saw')
    }));

    const rivalState = withState(base, {
      map,
      npcs,
      player: {
        ...base.player,
        position: { x: 5 * map.tileSize, y: 5 * map.tileSize },
        currentTile: { x: 5, y: 5 },
        previousTile: { x: 5, y: 5 },
        facing: 'up',
        moving: false
      },
      scriptRuntime: {
        ...base.scriptRuntime,
        lastScriptId: 'PalletTown_ProfessorOaksLab_EventScript_Rival',
        vars: {
          ...base.scriptRuntime.vars,
          VAR_MAP_SCENE_PALLET_TOWN_PROFESSOR_OAKS_LAB: 0
        }
      }
    });
    const rivalOptions = new ActionEnumerator().enumerate(fakeSessionForState(rivalState, 20));
    const talkRival = rivalOptions.find((option) => option.action.type === 'talk-to-LOCALID_OAKS_LAB_RIVAL');
    const exitLab = rivalOptions.find((option) => option.category === 'navigation' && option.action.target === 'MAP_PALLET_TOWN');

    expect(talkRival).toEqual(expect.objectContaining({
      enabled: false,
      disabledReason: expect.stringContaining('leave Oak')
    }));
    expect(exitLab).toEqual(expect.objectContaining({ enabled: true }));

    manager.deleteSession(session.id);
  });

  it('does not expose raw controls in semantic options', () => {
    const { manager, session } = createSession();
    const base = session.gameSession.getRuntimeState();
    const modes: Record<TextApiMode, GameRuntimeState> = {
      overworld: base,
      dialogue: withState(base, {
        dialogue: {
          ...base.dialogue,
          active: true,
          choice: {
            kind: 'multichoice',
            options: ['A', 'B', 'START'],
            selectedIndex: 0,
            columns: 1,
            tilemapLeft: 0,
            tilemapTop: 0,
            ignoreCancel: false,
            cancelValue: 127,
            wrapAround: false
          }
        }
      }),
      menu: withState(base, {
        startMenu: { ...base.startMenu, active: true, options: [{ id: 'BAG', label: 'BAG' }], selectedIndex: 0 }
      }),
      battle: withState(base, {
        battle: { ...base.battle, active: true, phase: 'command', commands: ['fight', 'bag', 'pokemon', 'run'] }
      }),
      transition: withState(base, {
        scriptRuntime: { ...base.scriptRuntime, pendingScriptWarp: { mapId: base.map.id, warpId: 0, x: 1, y: 1, kind: 'warp' } }
      }),
      fieldAction: withState(base, {
        activeFieldAction: {
          kind: 'ledgeJump',
          direction: 'down',
          collision: { result: 'ledgeJump' } as NonNullable<GameRuntimeState['activeFieldAction']>['collision'],
          elapsedSeconds: 0,
          durationSeconds: 1,
          playerStartPosition: { x: 0, y: 0 },
          playerEndPosition: { x: 0, y: 16 }
        }
      }),
      trainerSee: withState(base, {
        activeTrainerSee: { trainerId: 'trainer-1', phase: 'exclamation', direction: 'down', approachDistance: 2, remainingExclamationFrames: 8 }
      }),
      script: withState(base, {
        scriptRuntime: { ...base.scriptRuntime, eventObjectLock: { ...base.scriptRuntime.eventObjectLock, task: { kind: 'waitPlayer', playerFinished: false, selectedFinished: false } } }
      }),
      saveLoad: withState(base, {
        startMenu: {
          ...base.startMenu,
          panel: {
            kind: 'save',
            id: 'SAVE',
            title: 'SAVE',
            stage: 'ask',
            prompt: 'Would you like to save the game?',
            description: 'Would you like to save the game?',
            statsRows: [],
            selectedIndex: 0,
            returnToMenuOnClose: true
          }
        }
      }),
      resolvedBattle: withState(base, {
        battle: { ...base.battle, active: false, postResult: { ...base.battle.postResult, outcome: 'won' } }
      })
    };

    const enumerator = new ActionEnumerator();
    for (const state of Object.values(modes)) {
      const options = enumerator.enumerate(fakeSessionForState(state));
      expect(options.length).toBeGreaterThan(0);
      for (const text of options.flatMap(optionStrings)) {
        expect(text, `raw control leaked in ${text}`).not.toMatch(RAW_CONTROL_PATTERN);
      }
    }

    manager.deleteSession(session.id);
  });
});
