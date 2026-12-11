import { describe, expect, test } from 'vitest';
import { chooseAutomaticBattleMoveReplacementIndex } from '../src/core/gameSession';
import type { BattleMove } from '../src/game/battle';

const battleMove = (id: string, power: number, effect = 'EFFECT_HIT'): BattleMove => ({
  id,
  name: id,
  power,
  type: 'TYPE_NORMAL',
  accuracy: 100,
  pp: 35,
  ppRemaining: 35,
  priority: 0,
  effect,
  effectScriptLabel: 'BattleScript_EffectHit',
  target: 'MOVE_TARGET_SELECTED',
  secondaryEffectChance: 0,
  flags: []
});

describe('game session battle move learning', () => {
  test('automatic level-up replacement forgets low-value status before attacks', () => {
    const moves = [
      battleMove('TACKLE', 40),
      battleMove('GROWL', 0, 'EFFECT_ATTACK_DOWN'),
      battleMove('LEECH_SEED', 0, 'EFFECT_LEECH_SEED'),
      battleMove('VINE_WHIP', 45)
    ];

    expect(chooseAutomaticBattleMoveReplacementIndex(moves)).toBe(1);
  });

  test('automatic level-up replacement preserves the only direct attack', () => {
    const moves = [
      battleMove('LEECH_SEED', 0, 'EFFECT_LEECH_SEED'),
      battleMove('VINE_WHIP', 45),
      battleMove('POISON_POWDER', 0, 'EFFECT_POISON'),
      battleMove('SLEEP_POWDER', 0, 'EFFECT_SLEEP')
    ];

    expect(chooseAutomaticBattleMoveReplacementIndex(moves)).toBe(0);
  });

  test('automatic level-up replacement falls back to the first move for all-damage sets', () => {
    const moves = [
      battleMove('TACKLE', 40),
      battleMove('VINE_WHIP', 45),
      battleMove('RAZOR_LEAF', 55),
      battleMove('TAKE_DOWN', 90)
    ];

    expect(chooseAutomaticBattleMoveReplacementIndex(moves)).toBe(0);
  });
});
