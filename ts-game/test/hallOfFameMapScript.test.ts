import { describe, expect, test } from 'vitest';

import { createDialogueState } from '../src/game/interaction';
import { createPlayer } from '../src/game/player';
import { getMatchingDecompMapScript2ScriptId, runDecompFieldScript, stepDecompFieldDialogue } from '../src/game/decompFieldDialogue';
import { createScriptRuntimeState } from '../src/game/scripts';

const neutralInput = {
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
  cancelPressed: false
};

const confirmInput = {
  ...neutralInput,
  interact: true,
  interactPressed: true
};

describe('Pokemon League Hall of Fame map script', () => {
  test('runs the decomp entry room script through the Hall of Fame save and postgame specials', () => {
    const runtime = createScriptRuntimeState();
    const dialogue = createDialogueState();
    const player = createPlayer();
    runtime.vars.VAR_TEMP_1 = 0;
    runtime.flags.add('FLAG_DEFEATED_CHAMP');
    runtime.flags.add('TRAINER_DEFEATED_TRAINER_CHAMPION_FIRST_CHARMANDER');

    const scriptId = getMatchingDecompMapScript2ScriptId(
      'MAP_POKEMON_LEAGUE_HALL_OF_FAME',
      'MAP_SCRIPT_ON_FRAME_TABLE',
      runtime,
      player
    );

    expect(scriptId).toBe('PokemonLeague_HallOfFame_EventScript_EnterRoom');
    expect(runDecompFieldScript(scriptId!, {
      runtime,
      player,
      dialogue,
      speakerId: 'system'
    })).toBe(true);

    for (let step = 0; step < 1024 && dialogue.scriptSession; step += 1) {
      stepDecompFieldDialogue(
        dialogue,
        dialogue.active || dialogue.choice ? confirmInput : neutralInput,
        runtime,
        player
      );
    }

    expect(dialogue.scriptSession).toBeNull();
    expect(runtime.vars.VAR_TEMP_1).toBe(1);
    expect(runtime.flags.has('FLAG_SYS_GAME_CLEAR')).toBe(true);
    expect(runtime.gameStats.GAME_STAT_ENTERED_HOF).toBe(1);
    expect(runtime.vars['gameStat.GAME_STAT_ENTERED_HOF']).toBe(1);
    expect(runtime.flags.has('FLAG_DEFEATED_CHAMP')).toBe(false);
    expect(runtime.flags.has('TRAINER_DEFEATED_TRAINER_CHAMPION_FIRST_CHARMANDER')).toBe(false);
  });
});
